import {
  createAutomationDelivery, createAutomationLinks, createAutomationSeries, createAutomationTotals,
  createBotBreakdowns, createLinkBotBreakdowns, createLinkSummaries,
  createTrafficDimensions, createTrafficSeries, createTrafficTotals,
  type AnalyticsEventRecord, type AnalyticsLinkRecord,
} from "@nami/analytics-domain/aggregation"
import type { CanonicalAnalyticsEvent } from "@nami/analytics-domain/events"
import { resolveQueryRange } from "@nami/analytics-domain/range"
import { resolveAnalyticsEntryDomainCutoff, type AnalyticsDomainStoreShape, type AnalyticsStoreQueryInput } from "@nami/analytics-domain/store"
import {
  cosmosBatch, cosmosBody, cosmosId, cosmosStatus, createCosmosSchemaMigrationProvider, queryCosmos, readCosmosItem,
  type Container, type CosmosQueryBudget, type OperationInput, type SqlQuerySpec,
} from "@nami/database-cosmos"
import type { AnalyticsStore } from "@nami/plugin-api"

import type { CosmosAnalyticsStoreConfig } from "./config"

interface EventDocument extends AnalyticsEventRecord {
  id: string
  pk: string
  kind: "event"
  ttl: number
}

interface LinkDocument extends AnalyticsLinkRecord {
  id: string
  pk: string
  kind: "link"
  lastSeenAt: string
}

interface DomainDocument {
  id: string
  pk: string
  kind: "domain"
  entryDomain: string
  lastSeenAt: string
  ttl: number
}

interface EventFilter {
  entryDomain?: string
  eventKind?: "link" | "runtime"
  analyticsId?: string
}

const DAY_MS = 86_400_000

export function createCosmosAnalyticsStore(config: CosmosAnalyticsStoreConfig, container: Container): AnalyticsStore<AnalyticsDomainStoreShape> & { configured: true } {
  const schemaMigrations = createCosmosSchemaMigrationProvider(container, "analytics")
  let ready: Promise<void> | undefined
  function ensureReady(): Promise<void> {
    ready ??= Promise.resolve(schemaMigrations.schemaMigrationStatus()).then((status) => {
      if (status.pending) throw new Error("Run pnpm database:init to initialize the Cosmos DB analytics container")
    }).catch((error: unknown) => { ready = undefined; throw error })
    return ready
  }
  function budget(): CosmosQueryBudget {
    return { remainingRows: config.maxQueryEvents, remainingRU: config.maxQueryRU, deadline: Date.now() + 25_000 }
  }
  function pk(sourceId: string): string {
    if (!sourceId.trim()) throw new TypeError("Analytics sourceId must not be empty")
    return cosmosId("source", sourceId)
  }
  async function links(sourceId: string, queryBudget: CosmosQueryBudget): Promise<LinkDocument[]> {
    return queryCosmos(container, pk(sourceId), {
      query: "SELECT * FROM c WHERE c.pk = @pk AND c.kind = 'link'",
      parameters: [{ name: "@pk", value: pk(sourceId) }],
    }, queryBudget)
  }
  async function domains(sourceId: string, queryBudget: CosmosQueryBudget) {
    const rows = await queryCosmos<{ entryDomain: string }>(container, pk(sourceId), {
      query: "SELECT c.entryDomain FROM c WHERE c.pk = @pk AND c.kind = 'domain' AND c.lastSeenAt >= @cutoff",
      parameters: [{ name: "@pk", value: pk(sourceId) }, { name: "@cutoff", value: resolveAnalyticsEntryDomainCutoff(new Date()) }],
    }, queryBudget)
    return rows.map((row) => ({ value: row.entryDomain })).sort((a, b) => a.value.localeCompare(b.value))
  }
  async function events(sourceId: string, start: Date, end: Date, filter: EventFilter, queryBudget: CosmosQueryBudget) {
    const conditions = ["c.pk = @pk", "c.kind = 'event'", "c.occurredAt >= @start", "c.occurredAt < @end"]
    const parameters: NonNullable<SqlQuerySpec["parameters"]> = [
      { name: "@pk", value: pk(sourceId) }, { name: "@start", value: start.toISOString() }, { name: "@end", value: end.toISOString() },
    ]
    for (const key of ["entryDomain", "eventKind", "analyticsId"] as const) {
      const value = filter[key]
      if (value && !(key === "entryDomain" && value === "all")) {
        conditions.push(`c.${key} = @${key}`)
        parameters.push({ name: `@${key}`, value })
      }
    }
    return queryCosmos<EventDocument>(container, pk(sourceId), { query: `SELECT * FROM c WHERE ${conditions.join(" AND ")}`, parameters }, queryBudget)
  }
  async function context(input: AnalyticsStoreQueryInput, queryBudget: CosmosQueryBudget) {
    await ensureReady()
    const availableEntryDomains = await domains(input.sourceId, queryBudget)
    const requested = input.query.entryDomain.trim().toLowerCase() || "all"
    const entryDomain = requested === "all" || availableEntryDomains.some((domain) => domain.value === requested) ? requested : "all"
    return { range: resolveQueryRange(input.query.range, new Date(), input.query.timeZone), scope: { entryDomain, availableEntryDomains } }
  }

  return {
    configured: true,
    schemaMigrations,
    async ingest(event) {
      await ensureReady()
      const partition = pk(event.sourceId)
      const id = cosmosId("event", event.eventId)
      const occurredAt = new Date(event.occurredAt)
      if (!Number.isFinite(occurredAt.getTime())) throw new TypeError("Invalid analytics event timestamp")
      event = { ...event, occurredAt: occurredAt.toISOString() }
      const expiresAt = occurredAt.getTime() + config.retentionDays * DAY_MS
      // Expired deliveries remain outside the retained reporting window.
      if (expiresAt <= Date.now()) return { isDuplicate: false }
      const claimId = event.eventKind === "link" && event.upstreamEventId && event.upstreamAnalyticsId
        && event.upstreamEntryDomain && event.upstreamProvider ? cosmosId("claim", event.upstreamEventId) : undefined
      for (let attempt = 0; attempt < 6; attempt += 1) {
        if (await readCosmosItem(container, id, partition)) return { isDuplicate: true }
        const claim = claimId ? await readCosmosItem<{ downstreamEventId: string }>(container, claimId, partition) : undefined
        const attributed = claimId !== undefined && (!claim || claim.downstreamEventId === event.eventId)
        const document = eventDocument(event, id, partition, attributed, Math.max(1, Math.ceil((expiresAt - Date.now()) / 1000)))
        const operations: OperationInput[] = [{ operationType: "Create", resourceBody: cosmosBody(document) }]
        if (claimId && !claim) operations.push({ operationType: "Create", resourceBody: {
          id: claimId, pk: partition, kind: "claim", downstreamEventId: event.eventId, ttl: config.retentionDays * 86_400,
        } })
        if (event.eventKind === "link") {
          const linkId = cosmosId("link", event.analyticsId)
          const existing = await readCosmosItem<LinkDocument>(container, linkId, partition)
          if (!existing || event.occurredAt >= existing.lastSeenAt) {
            const link: LinkDocument = {
              id: linkId, pk: partition, kind: "link", analyticsId: event.analyticsId,
              routePath: event.routePath, linkType: event.linkType, lastSeenAt: event.occurredAt,
            }
            operations.push(existing
              ? { operationType: "Replace", id: linkId, ifMatch: existing._etag, resourceBody: cosmosBody(link) }
              : { operationType: "Create", resourceBody: cosmosBody(link) })
          }
        }
        const domainId = cosmosId("domain", event.entryDomain)
        const domain = await readCosmosItem<DomainDocument>(container, domainId, partition)
        if ((!domain || event.occurredAt >= domain.lastSeenAt) && occurredAt.getTime() + 90 * DAY_MS > Date.now()) {
          const next: DomainDocument = {
            id: domainId, pk: partition, kind: "domain", entryDomain: event.entryDomain, lastSeenAt: event.occurredAt,
            ttl: Math.max(1, Math.ceil((occurredAt.getTime() + 90 * DAY_MS - Date.now()) / 1000)),
          }
          operations.push(domain
            ? { operationType: "Replace", id: domainId, ifMatch: domain._etag, resourceBody: cosmosBody(next) }
            : { operationType: "Create", resourceBody: cosmosBody(next) })
        }
        try {
          await cosmosBatch(container, partition, operations)
          return { isDuplicate: false }
        } catch (error) {
          if (![409, 412].includes(cosmosStatus(error) ?? 0)) throw error
        }
      }
      throw new Error("Cosmos DB analytics contention limit reached; retry delivery")
    },
    async getEntryDomains(input) {
      await ensureReady()
      return domains(input.sourceId, budget())
    },
    async getOverview(input) {
      const queryBudget = budget()
      const { range, scope } = await context(input, queryBudget)
      const filter = { entryDomain: scope.entryDomain, eventKind: "link" as const }
      const current = await events(input.sourceId, range.start, range.end, filter, queryBudget)
      const previous = await events(input.sourceId, range.previousStart, range.previousEnd, filter, queryBudget)
      const allLinks = await links(input.sourceId, queryBudget)
      return {
        range: range.publicRange, scope, totals: createTrafficTotals(current), series: createTrafficSeries(current, range),
        links: createLinkSummaries(allLinks, current, previous, scope.entryDomain === "all"),
        ...createTrafficDimensions(current, allLinks), botBreakdowns: createLinkBotBreakdowns(current),
      }
    },
    async getAutomation(input) {
      const queryBudget = budget()
      const { range, scope } = await context(input, queryBudget)
      const current = await events(input.sourceId, range.start, range.end, { entryDomain: scope.entryDomain }, queryBudget)
      const allLinks = await links(input.sourceId, queryBudget)
      return {
        range: range.publicRange, scope, totals: createAutomationTotals(current), series: createAutomationSeries(current, range),
        links: createAutomationLinks(allLinks, current), ...createAutomationDelivery(current), botBreakdowns: createBotBreakdowns(current),
      }
    },
    async getDetail(input) {
      const queryBudget = budget()
      const { range, scope } = await context(input, queryBudget)
      const allLinks = await links(input.sourceId, queryBudget)
      const link = allLinks.find((candidate) => candidate.analyticsId === input.analyticsId)
      if (!link) return null
      const current = await events(input.sourceId, range.start, range.end, {
        entryDomain: scope.entryDomain, eventKind: "link", analyticsId: input.analyticsId,
      }, queryBudget)
      return {
        range: range.publicRange, scope, link: { analyticsId: link.analyticsId, path: link.routePath, linkType: link.linkType },
        totals: createTrafficTotals(current), series: createTrafficSeries(current, range),
        ...createTrafficDimensions(current, allLinks), botBreakdowns: createLinkBotBreakdowns(current),
      }
    },
    async rebuildAggregates(input) {
      await ensureReady()
      const start = new Date(input.start)
      const end = new Date(input.end)
      if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) || end <= start
        || end.getTime() - start.getTime() > config.retentionDays * DAY_MS) {
        throw new TypeError("Rebuild requires a valid range within the raw-event retention window")
      }
      const raw = await events(input.sourceId, start, end, {}, budget())
      // Reports aggregate retained events directly; there is no materialized state to rebuild.
      return {
        rebuilt: false, sourceId: input.sourceId, start: start.toISOString(), end: end.toISOString(),
        accessEventsReplayed: raw.filter((event) => event.eventKind === "link").length,
        runtimeEventsReplayed: raw.filter((event) => event.eventKind === "runtime").length,
        aggregateRowsDeleted: 0,
      }
    },
    async runRetention(scope) {
      if (scope.sourceId !== undefined) pk(scope.sourceId)
      await ensureReady()
      return {
        retentionDays: config.retentionDays,
        cutoffAt: new Date(Date.now() - config.retentionDays * DAY_MS).toISOString(),
        // Cosmos TTL owns deletion. These counters describe this call, not background deletions.
        deleted: { accessEvents: 0, runtimeEvents: 0, eventReceipts: 0, upstreamClaims: 0 },
      }
    },
    async healthCheck() {
      try {
        const status = await schemaMigrations.schemaMigrationStatus()
        return status.pending ? { status: "unhealthy", message: "Cosmos DB analytics schema needs initialization" } : { status: "healthy" }
      } catch (error) {
        return { status: "unhealthy", message: error instanceof Error ? error.message : String(error) }
      }
    },
  }
}

function eventDocument(event: CanonicalAnalyticsEvent, id: string, pk: string, attributed: boolean, ttl: number): EventDocument {
  return {
    id, pk, kind: "event", ttl,
    eventId: event.eventId, eventKind: event.eventKind, sourceId: event.sourceId, occurredAt: event.occurredAt,
    analyticsId: event.eventKind === "link" ? event.analyticsId : null,
    routePath: event.eventKind === "link" ? event.routePath : null,
    linkType: event.eventKind === "link" ? event.linkType : null,
    requestClass: event.eventKind === "link" ? event.legacyRequestClass : null,
    referrerDomain: event.eventKind === "link" ? event.referrerDomain : null,
    campaignId: event.eventKind === "link" ? event.campaignId : null,
    upstreamAnalyticsId: event.eventKind === "link" ? event.upstreamAnalyticsId : null,
    isEntry: attributed ? 0 : 1,
    entryDomain: event.entryDomain, provider: event.provider, statusCode: event.statusCode,
    resourceClass: event.resourceClass, matchKind: event.matchKind, matchOutcome: event.matchOutcome,
    trafficClass: event.trafficClass, botCategory: event.botCategory, botConfidence: event.botConfidence,
    classifierVersion: event.classifierVersion, deviceType: event.deviceType, countryCode: event.countryCode,
    probeCategory: event.probeCategory, sampleRate: event.sampleRate, latencyMs: event.latencyMs,
  }
}

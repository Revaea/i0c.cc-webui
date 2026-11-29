import { createHash } from "node:crypto"

import { CosmosClient, PartitionKeyKind, type Container, type JSONObject, type OperationInput, type SqlQuerySpec } from "@azure/cosmos"
import type { PluginSchemaMigrationProvider } from "@nami/plugin-api"

export type { Container, OperationInput, SqlQuerySpec } from "@azure/cosmos"

export interface CosmosConnectionOptions {
  endpoint: string
  key: string
  databaseId: string
  containerId: string
  requestTimeoutMs: number
}

const clients = new Map<string, CosmosClient>()
export const COSMOS_SCHEMA_VERSION = "1"
const schemaPartition = "nami-schema"

export function cosmosBody(value: object): JSONObject {
  return JSON.parse(JSON.stringify(value)) as JSONObject
}

export function cosmosId(prefix: string, value: string): string {
  return `${prefix}:${createHash("sha256").update(value).digest("hex")}`
}

export function cosmosStatus(error: unknown): number | undefined {
  // The SDK wraps transactional-batch errors and preserves the status in cause.
  for (let depth = 0; depth < 8 && typeof error === "object" && error !== null; depth += 1) {
    if ("code" in error && typeof error.code === "number") return error.code
    if ("statusCode" in error && typeof error.statusCode === "number") return error.statusCode
    error = "cause" in error ? error.cause : undefined
  }
  return undefined
}

export function getCosmosContainer(options: CosmosConnectionOptions): Container {
  const endpoint = new URL(options.endpoint)
  if (endpoint.protocol !== "https:" || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) {
    throw new TypeError("Cosmos DB endpoint must use HTTPS without credentials, query or fragment")
  }
  if (!options.key.trim() || !options.databaseId.trim() || !options.containerId.trim()) {
    throw new TypeError("Cosmos DB requires an account key, database ID and container ID")
  }
  if (!Number.isSafeInteger(options.requestTimeoutMs) || options.requestTimeoutMs < 1) {
    throw new TypeError("Cosmos DB request timeout must be a positive integer")
  }
  const cacheKey = cosmosId("client", JSON.stringify([endpoint.href, options.key, options.requestTimeoutMs]))
  let client = clients.get(cacheKey)
  if (!client) {
    client = new CosmosClient({
      endpoint: endpoint.href,
      key: options.key,
      connectionPolicy: {
        requestTimeout: options.requestTimeoutMs,
        retryOptions: { maxRetryAttemptCount: 3, maxWaitTimeInSeconds: 5 },
        useMultipleWriteLocations: false,
        enableBackgroundEndpointRefreshing: false,
      },
    })
    clients.set(cacheKey, client)
  }
  return client.database(options.databaseId).container(options.containerId)
}

export async function readCosmosItem<T>(container: Container, id: string, pk: string): Promise<(T & { _etag: string }) | undefined> {
  try {
    const response = await container.item(id, pk).read<T & { _etag: string }>()
    return response.resource
  } catch (error) {
    if (cosmosStatus(error) === 404) return undefined
    throw error
  }
}

export async function cosmosBatch(container: Container, pk: string, operations: OperationInput[]): Promise<void> {
  // Leave headroom for the service's 2 MB transaction limit and protocol metadata.
  if (operations.length > 100 || Buffer.byteLength(JSON.stringify(operations), "utf8") > 1_800_000) {
    throw new RangeError("Cosmos DB transaction exceeds the 100 operation / 1.8 MB application limit")
  }
  const response = await container.items.batch(operations, pk, { contentResponseOnWriteEnabled: false })
  const failure = response.result?.find((result) => result.statusCode >= 400 && result.statusCode !== 424)
  const code = failure?.statusCode ?? ((response.code ?? 0) >= 400 ? response.code : undefined)
  if (code) {
    throw Object.assign(new Error(`Cosmos DB transaction failed (${code})`), { code })
  }
}

export interface CosmosQueryBudget {
  remainingRows: number
  remainingRU: number
  deadline: number
}

export async function queryCosmos<T>(container: Container, pk: string, query: SqlQuerySpec, budget: CosmosQueryBudget): Promise<T[]> {
  const iterator = container.items.query<T>(query, {
    partitionKey: pk,
    maxItemCount: 250,
    maxDegreeOfParallelism: 0,
    bufferItems: false,
    abortSignal: AbortSignal.timeout(Math.max(1, budget.deadline - Date.now())),
  })
  const result: T[] = []
  while (iterator.hasMoreResults()) {
    if (budget.remainingRU <= 0 || Date.now() >= budget.deadline) {
      throw new Error("Cosmos DB query budget exceeded; narrow the report range or increase the query budget")
    }
    const page = await iterator.fetchNext()
    budget.remainingRows -= page.resources.length
    budget.remainingRU -= page.requestCharge
    if (budget.remainingRows < 0 || budget.remainingRU < 0) {
      throw new Error("Cosmos DB query budget exceeded; no partial report was returned")
    }
    result.push(...page.resources)
  }
  return result
}

export function createCosmosSchemaMigrationProvider(container: Container, purpose: "repository" | "analytics"): PluginSchemaMigrationProvider {
  async function currentVersion(): Promise<string | null> {
    try {
      const { resource } = await container.read()
      if (!resource) return null
      if (resource.partitionKey?.paths.length !== 1 || resource.partitionKey.paths[0] !== "/pk"
        || resource.defaultTtl !== (purpose === "analytics" ? -1 : undefined)) {
        throw new Error(`Cosmos DB ${purpose} container requires /pk partitioning and ${purpose === "analytics" ? "default TTL -1" : "TTL disabled"}`)
      }
      const marker = await readCosmosItem<{ version: string; purpose: string }>(container, "schema", schemaPartition)
      if (marker && (marker.version !== COSMOS_SCHEMA_VERSION || marker.purpose !== purpose)) {
        throw new Error("Unsupported Cosmos DB schema version or container purpose")
      }
      return marker?.version ?? null
    } catch (error) {
      if (cosmosStatus(error) === 404) return null
      throw error
    }
  }
  return {
    async schemaMigrationStatus() {
      const current = await currentVersion()
      return { currentVersion: current, targetVersion: COSMOS_SCHEMA_VERSION, pending: current === null ? 1 : 0 }
    },
    async schemaMigrationPlan() {
      const current = await currentVersion()
      return {
        currentVersion: current,
        targetVersion: COSMOS_SCHEMA_VERSION,
        actions: current === null ? [{ id: "cosmos-v1", description: `Initialize Cosmos DB ${purpose} container`, destructive: false }] : [],
      }
    },
    async applySchemaMigrations(input) {
      const previousVersion = await currentVersion()
      if (input && "expectedCurrentVersion" in input && input.expectedCurrentVersion !== previousVersion) {
        throw new Error("Cosmos DB schema changed after planning; reload the migration plan")
      }
      if (previousVersion !== null) return { previousVersion, currentVersion: previousVersion, applied: [] }
      // The database and its shared throughput are provisioned explicitly by the operator.
      await container.database.read()
      if (!(await container.database.readOffer()).resource) {
        throw new Error("Configure shared throughput on the Cosmos DB database before initializing containers")
      }
      await container.database.containers.createIfNotExists({
        id: container.id,
        partitionKey: { paths: ["/pk"], kind: PartitionKeyKind.Hash, version: 2 },
        ...(purpose === "analytics" ? { defaultTtl: -1 } : {}),
        indexingPolicy: {
          automatic: true,
          includedPaths: (purpose === "analytics"
            ? ["/pk/?", "/kind/?", "/occurredAt/?", "/entryDomain/?", "/eventKind/?", "/analyticsId/?", "/lastSeenAt/?"]
            : ["/pk/?", "/kind/?", "/revisionNumber/?"]
          ).map((path) => ({ path })),
          excludedPaths: [{ path: "/*" }],
        },
      })
      await currentVersion()
      try {
        await container.items.create({ id: "schema", pk: schemaPartition, version: COSMOS_SCHEMA_VERSION, purpose })
      } catch (error) {
        if (cosmosStatus(error) !== 409) throw error
      }
      if (await currentVersion() !== COSMOS_SCHEMA_VERSION) throw new Error("Cosmos DB schema initialization did not complete")
      return { previousVersion, currentVersion: COSMOS_SCHEMA_VERSION, applied: ["cosmos-v1"] }
    },
  }
}

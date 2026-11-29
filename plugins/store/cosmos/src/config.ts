import { ANALYTICS_RAW_EVENT_RETENTION_DAYS } from "@nami/analytics-domain/store"
import type { JsonObject } from "@nami/plugin-api"

export interface CosmosAnalyticsStoreConfig {
  retentionDays: number
  maxQueryEvents: number
  maxQueryRU: number
}

export const cosmosAnalyticsStoreConfigSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    retentionDays: { const: ANALYTICS_RAW_EVENT_RETENTION_DAYS },
    maxQueryEvents: { type: "integer", minimum: 100, maximum: 200_000 },
    maxQueryRU: { type: "integer", minimum: 100, maximum: 100_000 },
  },
} satisfies JsonObject

export function resolveCosmosAnalyticsStoreConfig(value: JsonObject | undefined): CosmosAnalyticsStoreConfig {
  const maxQueryEvents = value?.maxQueryEvents ?? 50_000
  const maxQueryRU = value?.maxQueryRU ?? 5_000
  if (typeof maxQueryEvents !== "number" || !Number.isSafeInteger(maxQueryEvents) || maxQueryEvents < 100 || maxQueryEvents > 200_000
    || typeof maxQueryRU !== "number" || !Number.isSafeInteger(maxQueryRU) || maxQueryRU < 100 || maxQueryRU > 100_000) {
    throw new TypeError("Cosmos DB analytics query budgets are invalid")
  }
  return { retentionDays: ANALYTICS_RAW_EVENT_RETENTION_DAYS, maxQueryEvents, maxQueryRU }
}

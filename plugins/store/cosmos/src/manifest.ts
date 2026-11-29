import { PLUGIN_API_VERSION, type PluginManifest } from "@nami/plugin-api"

import { cosmosAnalyticsStoreConfigSchema } from "./config"

export const cosmosAnalyticsStoreManifest = {
  id: "@nami/analytics-store-cosmos",
  name: "Azure Cosmos DB analytics store",
  version: "0.1.0",
  apiVersion: PLUGIN_API_VERSION,
  kind: "analytics-store",
  slot: "analytics-store",
  hosts: ["collector", "webui"],
  capabilities: ["ingest:idempotent", "query:traffic", "query:automation", "aggregation:on-demand", "retention:181-days", "schema-migrations"],
  description: { summary: {
    en: "Stores events in Azure Cosmos DB for NoSQL with bounded, on-demand reports and automatic expiration.",
    "zh-CN": "在 Azure Cosmos DB for NoSQL 中保存事件，按需生成有查询预算限制的报表并自动清理过期事件。",
  } },
  config: {
    version: 1,
    schema: cosmosAnalyticsStoreConfigSchema,
    ui: { fields: {
      maxQueryEvents: {
        control: "number",
        label: { en: "Report record limit", "zh-CN": "报表记录数上限" },
        help: { en: "Maximum records per report, including metadata. Default: 50,000.", "zh-CN": "每份报表最多读取的记录数，含元数据。默认 50000。" },
        order: 10,
      },
      maxQueryRU: {
        control: "number",
        label: { en: "Report RU budget", "zh-CN": "报表 RU 预算" },
        help: { en: "Per-report query budget, checked after each page. Default: 5,000 RU. Provisioned throughput is configured in Azure.", "zh-CN": "每份报表的查询预算，每页完成后检查，默认 5000 RU。预配吞吐量在 Azure 配置。" },
        order: 20,
      },
    } },
  },
  secrets: {},
} as const satisfies PluginManifest

import { PLUGIN_API_VERSION, type PluginManifest } from "@nami/plugin-api"

export const cosmosDataRepositoryManifest = {
  id: "@nami/data-repository-cosmos",
  name: "Azure Cosmos DB data repository",
  version: "0.1.0",
  apiVersion: PLUGIN_API_VERSION,
  kind: "data-repository",
  slot: "data-repository",
  hosts: ["webui"],
  capabilities: ["config:read", "config:write", "redirects:read", "redirects:write", "snapshot:atomic", "version:optimistic"],
  description: { summary: {
    en: "Stores settings, redirect rules and immutable revisions in Azure Cosmos DB for NoSQL.",
    "zh-CN": "在 Azure Cosmos DB for NoSQL 中保存设置、重定向规则与不可变修订。",
  } },
  config: { version: 1, schema: { type: "object", additionalProperties: false, properties: {} } },
  secrets: {},
} as const satisfies PluginManifest

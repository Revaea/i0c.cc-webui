# @nami/plugin-analytics-store-cosmos

Cosmos DB for NoSQL analytics with idempotent transactional ingestion, entry attribution, TTL and bounded on-demand reports.

Licensed under the repository's Apache-2.0 license. Requires Node.js 22 and the pnpm version declared at the workspace root.

From the root, run `pnpm --filter @nami/plugin-analytics-store-cosmos check` or `pnpm --filter @nami/plugin-analytics-store-cosmos build` for type checking. Neither command writes cloud resources.

Prepare an Azure Cosmos DB for NoSQL database, bind the server-only key and initialize containers explicitly. See [deployment instructions](../../../apps/docs/deployment/databases.md#use-azure-cosmos-db-for-nosql) for setup and limits. The SDK is not loaded by the Runtime.

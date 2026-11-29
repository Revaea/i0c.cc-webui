# @nami/database-cosmos

Shared Node.js Cosmos SDK clients, transactional batches, bounded queries and explicit container initialization.

Licensed under the repository's Apache-2.0 license. Requires Node.js 22 and the pnpm version declared at the workspace root.

From the root, run `pnpm --filter @nami/database-cosmos check` or `pnpm --filter @nami/database-cosmos build` for type checking. Neither command writes cloud resources.

Prepare an Azure Cosmos DB for NoSQL database, bind the server-only key and initialize containers explicitly. See [deployment instructions](../../apps/docs/deployment/databases.md#use-azure-cosmos-db-for-nosql) for setup and limits. The SDK is not loaded by the Runtime.

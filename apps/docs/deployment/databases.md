---
title: Prepare the database
description: Create PostgreSQL, D1, or Cosmos DB storage and initialize the tables Nami needs before the first deployment.
---

# Prepare the database

Only the WebUI connects to the database. It stores instance settings, redirect rules, revision history, and optional analytics; the Runtime never opens a database connection.

If you have not made a deliberate choice yet, use PostgreSQL. It is the repository default and one database is enough.

## Use PostgreSQL

Create an empty database in Neon or another PostgreSQL service and copy its connection string. It usually looks like this:

```dotenv
DATABASE_URL="postgresql://user:password@host/database?sslmode=require"
```

Add the value to the WebUI deployment environment. The local shell that runs initialization must also be able to read the same value temporarily.

After installing dependencies, run this from the repository root:

```sh
pnpm database:init
```

The command prepares the rule-and-settings tables first, then the analytics tables. It only touches the database plugins selected by the current bootstrap configuration, and it is safe to run again when their schemas are already current.

At this point the database structure exists, but the instance documents do not. The WebUI's first-run screen creates the first settings document and an empty rule set later.

## Use Cloudflare D1

D1 needs two empty databases:

- a rules database for settings, rules, and revisions;
- an Analytics database for events and aggregates.

Create both in the Cloudflare dashboard, then note the Account ID and both Database IDs. Update `packages/config/src/defaults.ts`:

1. set `data.repository.provider` to `"d1"`;
2. set `webui.analyticsStore.provider` to `"d1"`;
3. fill in `webui.d1.accountId` and both `databaseIds`.

Give the WebUI and the local initialization command a token with read/write access to those D1 databases:

```dotenv
CLOUDFLARE_D1_API_TOKEN="your-d1-read-write-api-token"
```

Then run the same command from the repository root:

```sh
pnpm database:init
```

The bundled WebUI reaches D1 through Cloudflare's server-side API. A future host that can inject native D1 bindings may use the same database contract through a custom adapter.

## Use Azure Cosmos DB for NoSQL

Use a **single write region** and **Session consistency**. Create the account and a database named `nami` in Azure first. For the free-tier allowance, opt in when creating the account and provision **manual shared database throughput of 1,000 RU/s**. The two containers below share that budget; do not assign dedicated throughput to each container. Keep the WebUI near the account's region. See [Azure free-tier requirements](https://learn.microsoft.com/en-us/azure/cosmos-db/free-tier).

In `packages/config/src/defaults.ts`, select `provider: "cosmos"` for `data.repository` and `webui.analyticsStore`. Fill in the existing `webui.cosmos` section:

```ts
cosmos: {
  endpoint: "https://your-account.documents.azure.com:443/",
  keyBinding: "AZURE_COSMOS_KEY",
  databaseId: "nami",
  containerIds: { analytics: "analytics", dataRepository: "repository" },
  requestTimeoutMs: 10_000,
},
```

Set `AZURE_COSMOS_KEY` in the WebUI environment and in the shell that runs `pnpm database:init`. Keep the key out of startup config and the Runtime. Initialization requires shared database throughput and creates two containers in the **existing database**, with partition key `/pk`, selected indexes, and schema markers. Serverless and databases without shared throughput are not supported by this initializer. The analytics container enables per-item TTL (`defaultTtl: -1`); the repository container has no TTL. Existing incompatible containers are rejected. Builds and ordinary requests never create containers or provision throughput.

The repository supports atomic configuration-and-rules snapshots, optimistic saves, immutable revisions, import, and restore. A save transaction, including history, must fit the application's 1.8 MB limit; large rule sets may need PostgreSQL. Each logical partition must also stay within [Cosmos DB service limits](https://learn.microsoft.com/en-us/azure/cosmos-db/concepts-limits).

Analytics stores events and upstream claims in a partition per source, with automatic 181-day expiry. It shares D1's report calculations, including entry attribution and timezone boundaries. Reports read retained events on demand; no permanent hourly or daily aggregates are stored. Rebuild only inspects the retained events and reports `rebuilt: false`. Retention-call deletion counters are zero because Cosmos performs deletion in the background.

The `@nami/analytics-store-cosmos` plugin accepts `maxQueryEvents` (default 50,000 returned records, including metadata) and `maxQueryRU` (default 5,000 RU across report pages). Each report has a 25-second query deadline. These are per-report safety budgets, **not provisioned RU/s**; one page may consume more than the remaining RU budget before the limit is detected. Exceeding a budget fails the report instead of returning partial totals. Narrow the date range or adjust the budget for larger datasets. Indexed point reads and writes still consume RU, and 429 retries can add latency. This adapter targets modest analytics volumes, not unrestricted historical scans.

For an existing instance, export settings and rules before switching. Rebuild the WebUI, initialize the destination, then import the backup. In the imported settings, disable the old repository/store declarations and enable `@nami/data-repository-cosmos` and `@nami/analytics-store-cosmos`; keep `@nami/http-snapshot-source` enabled. Set these declarations in the backup before import if needed. An imported document retains its original plugin selection. The standard backup contains current settings and rules, not old revision history or analytics events; those require a separate migration. Changing only bootstrap settings does not move data or rewrite imported plugin choices.


## Initialization is never automatic

`pnpm build`, application startup, and ordinary health checks do not create or update tables. Run `pnpm database:init` for a new deployment. When a later release adds schema changes to an existing instance, use the `pnpm database:update` commands described under [database updates](/operations/database).

Switching between PostgreSQL, D1, and Cosmos DB does not copy existing data. It only changes where later reads and writes happen; moving a live instance requires a separate export, conversion, import, and verification process.

Once the database is ready, continue with [deploy the WebUI](/deployment/webui).

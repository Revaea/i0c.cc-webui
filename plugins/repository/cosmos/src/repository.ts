import { createHash, randomUUID } from "node:crypto"

import {
  DataDocumentNotFoundError,
  DataRepositoryConflictError,
  DataRepositoryInitializationError,
  type DataDocument,
  type DataDocumentKind,
  type DataDocumentRevision,
  type DataDocumentRevisionOperation,
  type DataRepositoryManagement,
  type DataRepositoryReadOptions,
  type DataRepositorySnapshot,
  type DataRepositoryWriteInput,
  type DataRepositoryWriteResult,
} from "@nami/config"
import { cosmosBatch, cosmosBody, cosmosStatus, createCosmosSchemaMigrationProvider, queryCosmos, readCosmosItem, type Container, type OperationInput } from "@nami/database-cosmos"
import type { AtomicVersionedDataRepository } from "@nami/plugin-api"

const partition = "nami-repository"
const headId = "snapshot"

interface Head extends DataRepositorySnapshot {
  id: string
  pk: string
}

interface History extends DataDocumentRevision {
  id: string
  pk: string
  revisionNumber: number
}

export type CosmosDataRepository = AtomicVersionedDataRepository<
  DataDocumentKind, DataRepositoryReadOptions, DataRepositoryWriteInput,
  DataDocument, DataRepositoryWriteResult, DataRepositorySnapshot
> & { management: DataRepositoryManagement }

export function createCosmosDataRepository(container: Container): CosmosDataRepository {
  const schema = createCosmosSchemaMigrationProvider(container, "repository")

  async function assertSchema() {
    if ((await schema.schemaMigrationStatus()).pending) {
      throw new DataRepositoryInitializationError("Run pnpm database:init to initialize the Cosmos DB repository container")
    }
  }

  async function head() {
    return readCosmosItem<Head>(container, headId, partition)
  }

  async function snapshot(): Promise<DataRepositorySnapshot> {
    const current = await head()
    if (!current) throw new DataDocumentNotFoundError("config")
    return { config: current.config, redirects: current.redirects, revision: current.revision }
  }

  async function mutate(
    changes: Partial<Record<DataDocumentKind, { content: string; expectedRevision: string }>>,
    operation: DataDocumentRevisionOperation,
    actorGitHubUserId?: string,
  ): Promise<DataRepositorySnapshot> {
    if (actorGitHubUserId !== undefined && !/^\d+$/.test(actorGitHubUserId)) {
      throw new TypeError("Actor GitHub user ID must be numeric")
    }
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const current = await head()
      if (operation === "initialize") {
        await assertSchema()
        if (current) throw new DataRepositoryInitializationError("The repository is already initialized")
      } else if (!current) {
        throw new DataDocumentNotFoundError("config")
      }
      const documents: Partial<Record<DataDocumentKind, DataDocument>> = current
        ? { config: current.config, redirects: current.redirects } : {}
      const operations: OperationInput[] = []
      const createdAt = new Date().toISOString()
      for (const kind of ["config", "redirects"] as const) {
        const change = changes[kind]
        if (!change) continue
        const actualRevision = current?.[kind].revision ?? "0"
        if (actualRevision !== change.expectedRevision) {
          throw new DataRepositoryConflictError(kind, change.expectedRevision, actualRevision)
        }
        const revisionNumber = parseRevision(actualRevision) + 1
        if (!Number.isSafeInteger(revisionNumber)) throw new RangeError("Repository revision limit reached")
        const revision = String(revisionNumber)
        documents[kind] = { content: change.content, revision, lastModified: createdAt }
        const history: History = {
          id: `${kind}:${revision}`, pk: partition, kind, revision, revisionNumber,
          content: change.content, operation, createdAt,
          checksum: createHash("sha256").update(change.content).digest("hex"),
          ...(actorGitHubUserId ? { actorGitHubUserId } : {}),
        }
        operations.push({ operationType: "Create", resourceBody: cosmosBody(history) })
      }
      if (!documents.config || !documents.redirects) {
        throw new DataRepositoryInitializationError("Both documents must be initialized together")
      }
      const next: Head = {
        id: headId, pk: partition, revision: randomUUID(),
        config: documents.config, redirects: documents.redirects,
      }
      operations.push(current
        ? { operationType: "Replace", id: headId, ifMatch: current._etag, resourceBody: cosmosBody(next) }
        : { operationType: "Create", resourceBody: cosmosBody(next) })
      try {
        await cosmosBatch(container, partition, operations)
        return { config: next.config, redirects: next.redirects, revision: next.revision }
      } catch (error) {
        if (![409, 412].includes(cosmosStatus(error) ?? 0)) throw error
      }
    }
    throw new Error("Cosmos DB repository is busy; reload and retry the save")
  }

  async function readRevision(kind: DataDocumentKind, revision: string): Promise<DataDocumentRevision> {
    parseRevision(revision)
    const history = await readCosmosItem<History>(container, `${kind}:${revision}`, partition)
    if (!history) throw new DataDocumentNotFoundError(kind)
    return {
      kind: history.kind, content: history.content, revision: history.revision,
      operation: history.operation, checksum: history.checksum, createdAt: history.createdAt,
      ...(history.actorGitHubUserId ? { actorGitHubUserId: history.actorGitHubUserId } : {}),
    }
  }

  return {
    async read(kind) {
      const current = await head()
      if (!current) throw new DataDocumentNotFoundError(kind)
      return current[kind]
    },
    readSnapshot: snapshot,
    async write(kind, input) {
      const next = await mutate({ [kind]: input }, "save", input.actorGitHubUserId)
      return { revision: next[kind].revision }
    },
    management: {
      async inspectSetupState() {
        if ((await schema.schemaMigrationStatus()).pending) return { state: "schema-update-required" }
        return await head() ? { state: "initialized" } : { state: "empty", existingKinds: [] }
      },
      initialize: (input) => mutate({
        config: { content: input.configContent, expectedRevision: "0" },
        redirects: { content: input.redirectsContent, expectedRevision: "0" },
      }, "initialize", input.actorGitHubUserId),
      importSnapshot: (input) => mutate({
        config: { content: input.configContent, expectedRevision: input.expectedConfigRevision },
        redirects: { content: input.redirectsContent, expectedRevision: input.expectedRedirectsRevision },
      }, "import", input.actorGitHubUserId),
      async listRevisions(input) {
        const limit = Math.min(100, Math.max(1, Math.trunc(input.limit ?? 20)))
        if (!Number.isFinite(limit)) throw new TypeError("Revision limit must be finite")
        const before = input.beforeRevision === undefined ? Number.MAX_SAFE_INTEGER : parseRevision(input.beforeRevision)
        const rows = await queryCosmos<History>(container, partition, {
          query: "SELECT TOP @limit c.kind, c.revision, c.operation, c.checksum, c.createdAt, c.actorGitHubUserId FROM c WHERE c.pk = @pk AND c.kind = @kind AND c.revisionNumber < @before ORDER BY c.revisionNumber DESC",
          parameters: [{ name: "@pk", value: partition }, { name: "@kind", value: input.kind }, { name: "@before", value: before }, { name: "@limit", value: limit }],
        }, { remainingRows: limit, remainingRU: 100, deadline: Date.now() + 15_000 })
        return rows
      },
      readRevision: (input) => readRevision(input.kind, input.revision),
      async restore(input) {
        const revision = await readRevision(input.kind, input.revision)
        const next = await mutate({ [input.kind]: { content: revision.content, expectedRevision: input.expectedRevision } }, "rollback", input.actorGitHubUserId)
        return { revision: next[input.kind].revision }
      },
    },
  }
}

function parseRevision(value: string): number {
  if (!/^(0|[1-9]\d*)$/.test(value) || !Number.isSafeInteger(Number(value))) {
    throw new TypeError("Repository revision must be a nonnegative safe integer")
  }
  return Number(value)
}

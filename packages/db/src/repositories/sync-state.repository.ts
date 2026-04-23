import type { SqlDriver } from "../driver";
import { appendListOptions, definedEntries, requireRow } from "./_shared";
import type {
  RepositoryClock,
  RepositoryListOptions,
  SyncState,
  SyncStateInsertInput,
  SyncStateRow,
  SyncStateUpdateInput,
} from "./types";

interface EncodedSyncStatePatch {
  tree_node_id?: string | null;
  remote_kind?: string;
  remote_owner?: string | null;
  remote_repo?: string | null;
  remote_id?: string | null;
  remote_number?: number | null;
  remote_url?: string | null;
  local_hash?: string | null;
  remote_hash?: string | null;
  base_hash?: string | null;
  base_path?: string | null;
  etag?: string | null;
  last_modified?: string | null;
  status?: string;
  direction?: string | null;
  conflict_id?: string | null;
  last_error?: string | null;
  retry_count?: number;
  updated_at?: string;
  last_pulled_at?: string | null;
  last_pushed_at?: string | null;
  last_synced_at?: string | null;
}

export interface SyncStateRepository {
  /** Shared SQL driver used by every method on this repository. */
  readonly driver: SqlDriver;

  /** Insert one `sync_state` row and return the decoded result. */
  insert(input: SyncStateInsertInput): Promise<SyncState>;

  /** Fetch one sync row by primary key. */
  findById(id: string): Promise<SyncState | undefined>;

  /** List every sync row in ascending entity order. */
  list(options?: RepositoryListOptions): Promise<SyncState[]>;

  /** Fetch one row by `(entity_type, entity_id)`. */
  findByEntity(
    entityType: string,
    entityId: string
  ): Promise<SyncState | undefined>;

  /** List every row in one lifecycle state. */
  listByStatus(
    status: string,
    options?: RepositoryListOptions
  ): Promise<SyncState[]>;

  /** List every row attached to one tree node. */
  listByTreeNode(
    treeNodeId: string,
    options?: RepositoryListOptions
  ): Promise<SyncState[]>;

  /** Fetch one row by remote GraphQL id. */
  findByRemoteId(remoteId: string): Promise<SyncState | undefined>;

  /**
   * Insert or update one row keyed by `(entity_type, entity_id)`.
   *
   * The upsert uses the same default-filling path as `insert()`, then
   * re-reads the row via `findByEntity()` so callers always receive the
   * canonical persisted shape.
   */
  upsertByEntity(input: SyncStateInsertInput): Promise<SyncState>;

  /**
   * Apply a partial patch to one row.
   *
   * When the patch is non-empty and `updated_at` is omitted, the
   * repository stamps it with `options.now()`.
   */
  update(id: string, patch: SyncStateUpdateInput): Promise<SyncState | undefined>;

  /** Delete one sync row by primary key. Returns `true` when removed. */
  delete(id: string): Promise<boolean>;
}

export interface CreateSyncStateRepositoryOptions {
  /** Clock used for default timestamp fields. */
  now: RepositoryClock;
}

/** Create a typed repository over the `sync_state` table. */
export function createSyncStateRepository(
  driver: SqlDriver,
  options: CreateSyncStateRepositoryOptions
): SyncStateRepository {
  async function findById(id: string): Promise<SyncState | undefined> {
    return driver.get<SyncStateRow>(`SELECT * FROM sync_state WHERE id = ?`, [
      id,
    ]);
  }

  async function list(
    optionsArg?: RepositoryListOptions
  ): Promise<SyncState[]> {
    return driver.all<SyncStateRow>(
      appendListOptions(
        `SELECT * FROM sync_state ORDER BY entity_type ASC, entity_id ASC`,
        optionsArg
      )
    );
  }

  async function findByEntity(
    entityType: string,
    entityId: string
  ): Promise<SyncState | undefined> {
    return driver.get<SyncStateRow>(
      `SELECT * FROM sync_state WHERE entity_type = ? AND entity_id = ?`,
      [entityType, entityId]
    );
  }

  async function listByStatus(
    status: string,
    optionsArg?: RepositoryListOptions
  ): Promise<SyncState[]> {
    return driver.all<SyncStateRow>(
      appendListOptions(
        `SELECT * FROM sync_state WHERE status = ? ORDER BY entity_type ASC, entity_id ASC`,
        optionsArg
      ),
      [status]
    );
  }

  async function listByTreeNode(
    treeNodeId: string,
    optionsArg?: RepositoryListOptions
  ): Promise<SyncState[]> {
    return driver.all<SyncStateRow>(
      appendListOptions(
        `SELECT * FROM sync_state WHERE tree_node_id = ? ORDER BY entity_type ASC, entity_id ASC`,
        optionsArg
      ),
      [treeNodeId]
    );
  }

  async function findByRemoteId(
    remoteId: string
  ): Promise<SyncState | undefined> {
    return driver.get<SyncStateRow>(
      `SELECT * FROM sync_state WHERE remote_id = ?`,
      [remoteId]
    );
  }

  async function insert(input: SyncStateInsertInput): Promise<SyncState> {
    const stamp = options.now();
    const row = normalizeInsertRow(input, stamp);

    await driver.run(
      `INSERT INTO sync_state (id, entity_type, entity_id, tree_node_id, remote_kind, remote_owner, remote_repo, remote_id, remote_number, remote_url, local_hash, remote_hash, base_hash, base_path, etag, last_modified, status, direction, conflict_id, last_error, retry_count, created_at, updated_at, last_pulled_at, last_pushed_at, last_synced_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        row.id,
        row.entity_type,
        row.entity_id,
        row.tree_node_id,
        row.remote_kind,
        row.remote_owner,
        row.remote_repo,
        row.remote_id,
        row.remote_number,
        row.remote_url,
        row.local_hash,
        row.remote_hash,
        row.base_hash,
        row.base_path,
        row.etag,
        row.last_modified,
        row.status,
        row.direction,
        row.conflict_id,
        row.last_error,
        row.retry_count,
        row.created_at,
        row.updated_at,
        row.last_pulled_at,
        row.last_pushed_at,
        row.last_synced_at,
      ]
    );

    return requireRow(
      await findById(row.id),
      `Inserted sync_state row "${row.id}" was not found.`
    );
  }

  async function upsertByEntity(input: SyncStateInsertInput): Promise<SyncState> {
    const stamp = options.now();
    const row = normalizeInsertRow(input, stamp);

    await driver.run(
      `INSERT INTO sync_state (id, entity_type, entity_id, tree_node_id, remote_kind, remote_owner, remote_repo, remote_id, remote_number, remote_url, local_hash, remote_hash, base_hash, base_path, etag, last_modified, status, direction, conflict_id, last_error, retry_count, created_at, updated_at, last_pulled_at, last_pushed_at, last_synced_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(entity_type, entity_id) DO UPDATE SET entity_type = excluded.entity_type, entity_id = excluded.entity_id, tree_node_id = excluded.tree_node_id, remote_kind = excluded.remote_kind, remote_owner = excluded.remote_owner, remote_repo = excluded.remote_repo, remote_id = excluded.remote_id, remote_number = excluded.remote_number, remote_url = excluded.remote_url, local_hash = excluded.local_hash, remote_hash = excluded.remote_hash, base_hash = excluded.base_hash, base_path = excluded.base_path, etag = excluded.etag, last_modified = excluded.last_modified, status = excluded.status, direction = excluded.direction, conflict_id = excluded.conflict_id, last_error = excluded.last_error, retry_count = excluded.retry_count, created_at = excluded.created_at, updated_at = excluded.updated_at, last_pulled_at = excluded.last_pulled_at, last_pushed_at = excluded.last_pushed_at, last_synced_at = excluded.last_synced_at`,
      [
        row.id,
        row.entity_type,
        row.entity_id,
        row.tree_node_id,
        row.remote_kind,
        row.remote_owner,
        row.remote_repo,
        row.remote_id,
        row.remote_number,
        row.remote_url,
        row.local_hash,
        row.remote_hash,
        row.base_hash,
        row.base_path,
        row.etag,
        row.last_modified,
        row.status,
        row.direction,
        row.conflict_id,
        row.last_error,
        row.retry_count,
        row.created_at,
        row.updated_at,
        row.last_pulled_at,
        row.last_pushed_at,
        row.last_synced_at,
      ]
    );

    return requireRow(
      await findByEntity(row.entity_type, row.entity_id),
      `Upserted sync_state row "${row.entity_type}:${row.entity_id}" was not found.`
    );
  }

  async function update(
    id: string,
    patch: SyncStateUpdateInput
  ): Promise<SyncState | undefined> {
    const encodedPatch = encodeUpdatePatch(patch);
    const inputEntries = definedEntries(encodedPatch);
    if (inputEntries.length === 0) {
      return findById(id);
    }

    if (encodedPatch.updated_at === undefined) {
      encodedPatch.updated_at = options.now();
    }

    const entries = definedEntries(encodedPatch);
    const assignments = entries.map(([column]) => `${String(column)} = ?`);
    const params = entries.map(([, value]) => value);
    params.push(id);

    await driver.run(
      `UPDATE sync_state SET ${assignments.join(", ")} WHERE id = ?`,
      params
    );

    return findById(id);
  }

  async function remove(id: string): Promise<boolean> {
    const result = await driver.run(`DELETE FROM sync_state WHERE id = ?`, [
      id,
    ]);
    return result.changes > 0;
  }

  return {
    get driver() {
      return driver;
    },
    insert,
    findById,
    list,
    findByEntity,
    listByStatus,
    listByTreeNode,
    findByRemoteId,
    upsertByEntity,
    update,
    delete: remove,
  };
}

function normalizeInsertRow(
  input: SyncStateInsertInput,
  stamp: string
): SyncStateRow {
  return {
    id: input.id,
    entity_type: input.entity_type,
    entity_id: input.entity_id,
    tree_node_id: input.tree_node_id ?? null,
    remote_kind: input.remote_kind ?? "github_issue",
    remote_owner: input.remote_owner ?? null,
    remote_repo: input.remote_repo ?? null,
    remote_id: input.remote_id ?? null,
    remote_number: input.remote_number ?? null,
    remote_url: input.remote_url ?? null,
    local_hash: input.local_hash ?? null,
    remote_hash: input.remote_hash ?? null,
    base_hash: input.base_hash ?? null,
    base_path: input.base_path ?? null,
    etag: input.etag ?? null,
    last_modified: input.last_modified ?? null,
    status: input.status ?? "idle",
    direction: input.direction ?? null,
    conflict_id: input.conflict_id ?? null,
    last_error: input.last_error ?? null,
    retry_count: input.retry_count ?? 0,
    created_at: input.created_at ?? stamp,
    updated_at: input.updated_at ?? stamp,
    last_pulled_at: input.last_pulled_at ?? null,
    last_pushed_at: input.last_pushed_at ?? null,
    last_synced_at: input.last_synced_at ?? null,
  };
}

function encodeUpdatePatch(patch: SyncStateUpdateInput): EncodedSyncStatePatch {
  const encoded: EncodedSyncStatePatch = {};

  if (patch.tree_node_id !== undefined) encoded.tree_node_id = patch.tree_node_id;
  if (patch.remote_kind !== undefined) encoded.remote_kind = patch.remote_kind;
  if (patch.remote_owner !== undefined) encoded.remote_owner = patch.remote_owner;
  if (patch.remote_repo !== undefined) encoded.remote_repo = patch.remote_repo;
  if (patch.remote_id !== undefined) encoded.remote_id = patch.remote_id;
  if (patch.remote_number !== undefined) {
    encoded.remote_number = patch.remote_number;
  }
  if (patch.remote_url !== undefined) encoded.remote_url = patch.remote_url;
  if (patch.local_hash !== undefined) encoded.local_hash = patch.local_hash;
  if (patch.remote_hash !== undefined) encoded.remote_hash = patch.remote_hash;
  if (patch.base_hash !== undefined) encoded.base_hash = patch.base_hash;
  if (patch.base_path !== undefined) encoded.base_path = patch.base_path;
  if (patch.etag !== undefined) encoded.etag = patch.etag;
  if (patch.last_modified !== undefined) {
    encoded.last_modified = patch.last_modified;
  }
  if (patch.status !== undefined) encoded.status = patch.status;
  if (patch.direction !== undefined) encoded.direction = patch.direction;
  if (patch.conflict_id !== undefined) encoded.conflict_id = patch.conflict_id;
  if (patch.last_error !== undefined) encoded.last_error = patch.last_error;
  if (patch.retry_count !== undefined) encoded.retry_count = patch.retry_count;
  if (patch.updated_at !== undefined) encoded.updated_at = patch.updated_at;
  if (patch.last_pulled_at !== undefined) {
    encoded.last_pulled_at = patch.last_pulled_at;
  }
  if (patch.last_pushed_at !== undefined) {
    encoded.last_pushed_at = patch.last_pushed_at;
  }
  if (patch.last_synced_at !== undefined) {
    encoded.last_synced_at = patch.last_synced_at;
  }

  return encoded;
}

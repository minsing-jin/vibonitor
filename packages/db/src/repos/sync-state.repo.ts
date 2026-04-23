/**
 * SyncStateRepo — typed repository over the `sync_state` table.
 *
 * Exposes four operations tailored to the 3-way merge conflict
 * resolution workflow:
 *
 *   - `upsert`              — insert-or-update keyed on
 *                             `(entity_type, entity_id)`. Called on
 *                             every successful pull or push to record
 *                             the new hash bookmarks.
 *   - `findByEntityId`      — forward lookup from a domain entity to
 *                             its sync row. Used by the push/pull
 *                             controller before each explicit sync.
 *   - `findPendingConflicts` — list every row in `status = 'conflict'`
 *                             so the sidebar badge and conflict queue
 *                             can be driven from a single query.
 *   - `delete`              — remove a row by primary key. Called
 *                             when a project node is removed so the
 *                             corresponding base-snapshot cleanup
 *                             can be triggered in the same unit of work.
 *
 * ### Three-layer data architecture
 * `.vibomonitor/*` files remain the SSOT. The `sync_state` table is an
 * index/cache only — it stores hash bookmarks and lifecycle state, never
 * the authoritative content. A full row can be rebuilt by re-syncing
 * from the on-disk file and the GitHub API at any time.
 *
 * ### Upsert discipline
 * The unique constraint `uq_sync_state_entity` on `(entity_type,
 * entity_id)` guarantees at most one sync row per domain entity. The
 * `upsert` operation leverages SQLite's `ON CONFLICT … DO UPDATE` so
 * the caller never needs to distinguish between "first sync" and
 * "re-sync" cases.
 */

import type { SqlDriver } from "../driver";
import { appendListOptions, requireRow } from "../repositories/_shared";
import type { RepositoryFactoryOptions } from "../repositories/base";
import type {
  RepositoryListOptions,
  SyncState,
  SyncStateInsertInput,
  SyncStateRow,
  SyncStateUpdateInput,
} from "../repositories/types";

// ---------------------------------------------------------------------------
// Internal encoded-patch shape
// ---------------------------------------------------------------------------

interface EncodedPatch {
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

// ---------------------------------------------------------------------------
// Public interface
// ---------------------------------------------------------------------------

/**
 * CRUD contract for the `sync_state` table, shaped around the explicit
 * pull/push workflow and the 3-way merge conflict resolver.
 */
export interface SyncStateRepo {
  /** Shared SQL driver used by every method on this repository. */
  readonly driver: SqlDriver;

  /**
   * Insert-or-update one row keyed by `(entity_type, entity_id)`.
   *
   * If no row exists for the entity pair, a fresh row is inserted with
   * all optional fields defaulted. If one already exists, every column
   * is replaced with the values from `input` — including timestamps —
   * so the caller is in full control of the snapshot state after each
   * sync.
   *
   * Returns the canonical persisted row after the write.
   */
  upsert(input: SyncStateInsertInput): Promise<SyncState>;

  /**
   * Fetch one sync row by entity id.
   *
   * The entity discriminator defaults to `"kanban_issue"` when omitted,
   * matching the MVP assumption that every synced entity is a kanban
   * issue. Pass an explicit `entityType` when future entity kinds join
   * the sync surface.
   *
   * Returns `undefined` when no row matches.
   */
  findByEntityId(
    entityId: string,
    entityType?: string
  ): Promise<SyncState | undefined>;

  /**
   * List every sync row currently in `status = 'conflict'`.
   *
   * Results are ordered by `updated_at DESC, id ASC` so the most
   * recently detected conflict floats to the top of the conflict queue.
   *
   * Supports the same pagination options as `findAll`.
   */
  findPendingConflicts(options?: RepositoryListOptions): Promise<SyncState[]>;

  /**
   * Remove one sync row by primary key.
   *
   * Returns `true` when a row was deleted, `false` when the id did not
   * exist. Callers are responsible for cleaning up the corresponding
   * `.vibomonitor/.sync/<id>.base.md` snapshot in the same unit of work.
   */
  delete(id: string): Promise<boolean>;
}

// ---------------------------------------------------------------------------
// Factory options
// ---------------------------------------------------------------------------

/** Construction options for {@link createSyncStateRepo}. */
export interface CreateSyncStateRepoOptions extends RepositoryFactoryOptions {}

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------

/**
 * Create a {@link SyncStateRepo} backed by the supplied SQL driver.
 *
 * The returned object holds a reference to `driver` on its `driver`
 * property so callers can enlist custom statements in the same
 * transaction scope when needed.
 */
export function createSyncStateRepo(
  driver: SqlDriver,
  options: CreateSyncStateRepoOptions
): SyncStateRepo {
  // -------------------------------------------------------------------------
  // Internal helpers
  // -------------------------------------------------------------------------

  async function fetchById(id: string): Promise<SyncState | undefined> {
    return driver.get<SyncStateRow>(
      `SELECT * FROM sync_state WHERE id = ?`,
      [id]
    );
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

  function encodeUpdatePatch(patch: SyncStateUpdateInput): EncodedPatch {
    const encoded: EncodedPatch = {};

    if (patch.tree_node_id !== undefined) encoded.tree_node_id = patch.tree_node_id;
    if (patch.remote_kind !== undefined) encoded.remote_kind = patch.remote_kind;
    if (patch.remote_owner !== undefined) encoded.remote_owner = patch.remote_owner;
    if (patch.remote_repo !== undefined) encoded.remote_repo = patch.remote_repo;
    if (patch.remote_id !== undefined) encoded.remote_id = patch.remote_id;
    if (patch.remote_number !== undefined) encoded.remote_number = patch.remote_number;
    if (patch.remote_url !== undefined) encoded.remote_url = patch.remote_url;
    if (patch.local_hash !== undefined) encoded.local_hash = patch.local_hash;
    if (patch.remote_hash !== undefined) encoded.remote_hash = patch.remote_hash;
    if (patch.base_hash !== undefined) encoded.base_hash = patch.base_hash;
    if (patch.base_path !== undefined) encoded.base_path = patch.base_path;
    if (patch.etag !== undefined) encoded.etag = patch.etag;
    if (patch.last_modified !== undefined) encoded.last_modified = patch.last_modified;
    if (patch.status !== undefined) encoded.status = patch.status;
    if (patch.direction !== undefined) encoded.direction = patch.direction;
    if (patch.conflict_id !== undefined) encoded.conflict_id = patch.conflict_id;
    if (patch.last_error !== undefined) encoded.last_error = patch.last_error;
    if (patch.retry_count !== undefined) encoded.retry_count = patch.retry_count;
    if (patch.updated_at !== undefined) encoded.updated_at = patch.updated_at;
    if (patch.last_pulled_at !== undefined) encoded.last_pulled_at = patch.last_pulled_at;
    if (patch.last_pushed_at !== undefined) encoded.last_pushed_at = patch.last_pushed_at;
    if (patch.last_synced_at !== undefined) encoded.last_synced_at = patch.last_synced_at;

    return encoded;
  }

  // -------------------------------------------------------------------------
  // Repository methods
  // -------------------------------------------------------------------------

  async function upsert(input: SyncStateInsertInput): Promise<SyncState> {
    const stamp = options.now();
    const row = normalizeInsertRow(input, stamp);

    await driver.run(
      `INSERT INTO sync_state (
         id, entity_type, entity_id, tree_node_id,
         remote_kind, remote_owner, remote_repo, remote_id,
         remote_number, remote_url, local_hash, remote_hash,
         base_hash, base_path, etag, last_modified,
         status, direction, conflict_id, last_error,
         retry_count, created_at, updated_at,
         last_pulled_at, last_pushed_at, last_synced_at
       ) VALUES (
         ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
         ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
       )
       ON CONFLICT(entity_type, entity_id) DO UPDATE SET
         tree_node_id    = excluded.tree_node_id,
         remote_kind     = excluded.remote_kind,
         remote_owner    = excluded.remote_owner,
         remote_repo     = excluded.remote_repo,
         remote_id       = excluded.remote_id,
         remote_number   = excluded.remote_number,
         remote_url      = excluded.remote_url,
         local_hash      = excluded.local_hash,
         remote_hash     = excluded.remote_hash,
         base_hash       = excluded.base_hash,
         base_path       = excluded.base_path,
         etag            = excluded.etag,
         last_modified   = excluded.last_modified,
         status          = excluded.status,
         direction       = excluded.direction,
         conflict_id     = excluded.conflict_id,
         last_error      = excluded.last_error,
         retry_count     = excluded.retry_count,
         updated_at      = excluded.updated_at,
         last_pulled_at  = excluded.last_pulled_at,
         last_pushed_at  = excluded.last_pushed_at,
         last_synced_at  = excluded.last_synced_at`,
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
      await driver.get<SyncStateRow>(
        `SELECT * FROM sync_state WHERE entity_type = ? AND entity_id = ?`,
        [row.entity_type, row.entity_id]
      ),
      `Upserted sync_state row "${row.entity_type}:${row.entity_id}" was not found on readback.`
    );
  }

  async function findByEntityId(
    entityId: string,
    entityType = "kanban_issue"
  ): Promise<SyncState | undefined> {
    return driver.get<SyncStateRow>(
      `SELECT * FROM sync_state WHERE entity_type = ? AND entity_id = ?`,
      [entityType, entityId]
    );
  }

  async function findPendingConflicts(
    listOptions?: RepositoryListOptions
  ): Promise<SyncState[]> {
    return driver.all<SyncStateRow>(
      appendListOptions(
        `SELECT * FROM sync_state WHERE status = 'conflict' ORDER BY updated_at DESC, id ASC`,
        listOptions
      )
    );
  }

  async function remove(id: string): Promise<boolean> {
    const result = await driver.run(
      `DELETE FROM sync_state WHERE id = ?`,
      [id]
    );
    return result.changes > 0;
  }

  // -------------------------------------------------------------------------
  // Return the repository object
  // -------------------------------------------------------------------------

  return {
    get driver() {
      return driver;
    },
    upsert,
    findByEntityId,
    findPendingConflicts,
    delete: remove,
  };
}

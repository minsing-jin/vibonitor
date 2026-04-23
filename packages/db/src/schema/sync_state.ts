/**
 * Typed schema definition for the `sync_state` table.
 *
 * Vibonitor's three-layer data architecture keeps `.vibomonitor/*`
 * files as the single source of truth and GitHub Issues as a mirror of
 * Vibonitor state. Push and pull are always explicit user actions, so
 * the index layer needs a bookkeeping row per synced entity that the
 * UI can read for status badges and the agent-driven 3-way merge can
 * consult for base-snapshot hashes. That row lives here.
 *
 * Files under `.vibomonitor/<project>/*` remain SSOT; the per-entity
 * base snapshot at `.vibomonitor/.sync/<id>.base.md` is SSOT for the
 * merge ancestor. This SQLite table exists so that:
 *
 *   - list views (sidebar badges, "show every conflict in the
 *     workspace", Daily Note aggregation of "what synced today") stay
 *     O(log n) rather than walking the on-disk index tree;
 *   - pull and push controllers can answer "did either side change
 *     since last sync?" in constant time via the triple of
 *     `local_hash`, `remote_hash`, `base_hash`;
 *   - webhook / reverse-lookup paths (`remote_id`,
 *     `(remote_kind, remote_owner, remote_repo, remote_number)`) can
 *     resolve an incoming GitHub payload to a local entity in a single
 *     indexed read;
 *   - the UI can render an exactly-one sync row per domain entity —
 *     enforced by `uq_sync_state_entity` — without branching on
 *     "did we already persist this, or do we need an insert?"
 *
 * The migration that creates the table ships in
 * `../migrations/0005_add_sync_state.ts`. This module is the
 * declarative, forward-looking in-code mirror of that DDL; downstream
 * tooling (docs generators, diagnostics dumps, drift checks) imports
 * from here so the column list, unique constraint, foreign-key
 * cascade, and index set stay in lockstep with the shipped migration.
 *
 * Polymorphic pointer:
 *   - `entity_type`       — discriminator for the polymorphic pointer.
 *                           MVP value: `kanban_issue`. Future values
 *                           may include `tree_node` or local milestone
 *                           exports. Open string — no CHECK — so new
 *                           kinds land without a schema migration.
 *   - `entity_id`         — foreign id into the domain table selected
 *                           by `entity_type`. Not a hard FK on purpose
 *                           (polymorphic); integrity is maintained by
 *                           the application layer and by the owning
 *                           project's cascade on `tree_node_id`.
 *   - `tree_node_id`      — denormalised FK to the owning project
 *                           node. Projects map 1:1 to a GitHub repo by
 *                           default, so pinning the project key here
 *                           keeps project-scoped rollups off the join
 *                           path. `ON DELETE CASCADE` drops the sync
 *                           row when its project is removed — the
 *                           matching `.base.md` snapshot under
 *                           `.vibomonitor/.sync/` is purged in the
 *                           same unit of work by the application layer.
 *
 * Remote reference (GitHub Issues in MVP):
 *   - `remote_kind`       — `github_issue` | `github_pr` | future.
 *                           Open string, same rationale as above.
 *                           Defaults to `github_issue`.
 *   - `remote_owner` /
 *     `remote_repo`       — GitHub owner and repository. NULL until
 *                           first push.
 *   - `remote_id`         — GraphQL node id of the remote object;
 *                           opaque string. NULL until first push.
 *                           Indexed separately because webhooks and
 *                           GraphQL subscriptions look up by node id.
 *   - `remote_number`     — REST issue or PR number. NULL until first
 *                           push. Participates in the composite
 *                           `idx_sync_state_remote_lookup` index so
 *                           reverse lookup from a REST webhook that
 *                           carries only owner/repo/number is O(log n).
 *   - `remote_url`        — canonical HTML URL; mirrored for the UI so
 *                           it does not reconstruct links from parts.
 *
 * 3-way merge bookkeeping (all `hash` columns are sha256 hex):
 *   - `local_hash`        — hash of the local SSOT content at the last
 *                           successful sync. Compared against a
 *                           freshly hashed file to decide `dirty_local`.
 *   - `remote_hash`       — hash of the last-observed remote payload.
 *                           Compared against the response body of a
 *                           conditional GET to decide `dirty_remote`.
 *   - `base_hash`         — hash of the base snapshot committed to
 *                           `.vibomonitor/.sync/<id>.base.md` after
 *                           the last successful sync. Guards the merge
 *                           path against a corrupted or missing base.
 *   - `base_path`         — relative path, from the project root, to
 *                           the base snapshot file. Pinned here rather
 *                           than derived so the application layer can
 *                           rotate the storage convention later without
 *                           invalidating existing rows.
 *   - `etag` /
 *     `last_modified`     — GitHub API conditional-request headers
 *                           from the last response. Replayed via
 *                           `If-None-Match` / `If-Modified-Since` on
 *                           the next pull to avoid burning rate-limit
 *                           tokens on unchanged issues.
 *
 * Sync lifecycle:
 *   - `status`            — coarse lifecycle key consumed by the UI
 *                           and the conflict-resolution agent.
 *                           Canonical values: `idle`, `dirty_local`,
 *                           `dirty_remote`, `conflict`, `syncing`,
 *                           `error`. No CHECK constraint — same
 *                           rationale as other open enum columns in
 *                           this schema. Defaults to `idle`.
 *   - `direction`         — what operation is pending, when one is:
 *                           `push` | `pull` | `both`. NULL while idle.
 *   - `conflict_id`       — opaque handle to the active conflict
 *                           resolution session (agent run id or future
 *                           `sync_conflicts` row). NULL unless
 *                           `status = 'conflict'`.
 *   - `last_error`        — most recent error message surfaced to the
 *                           user; cleared on successful sync.
 *   - `retry_count`       — monotonically increasing attempt counter
 *                           for the current failure streak; reset to 0
 *                           on success. Defaults to 0.
 *
 * Timestamps (all ISO-8601 UTC strings):
 *   - `created_at` /
 *     `updated_at`        — owning-row lifecycle.
 *   - `last_pulled_at`    — wall-clock time of the last successful pull.
 *   - `last_pushed_at`    — wall-clock time of the last successful push.
 *   - `last_synced_at`    — wall-clock time of the most recent sync in
 *                           either direction. Denormalised from the
 *                           two above so "show me everything that
 *                           hasn't synced in a week" stays a single-
 *                           column scan.
 *
 * Constraints:
 *   - `uq_sync_state_entity` — exactly one sync row per domain entity.
 *     Inserts are upserts keyed on `(entity_type, entity_id)`.
 *
 * Indexes:
 *   - `idx_sync_state_status`        — push/pull controllers and the
 *     UI filter by `status` constantly ("badge the sidebar with
 *     dirty/conflict counts", "list every conflict across the
 *     workspace"). Required by the Seed AC.
 *   - `idx_sync_state_remote_id`     — GraphQL node id is the primary
 *     key on the GitHub side, so reverse lookup from a webhook or a
 *     GraphQL subscription hits this index directly. Required by the
 *     Seed AC.
 *   - `idx_sync_state_remote_lookup` — composite on `(remote_kind,
 *     remote_owner, remote_repo, remote_number)` for the REST webhook
 *     path that only provides the number.
 *   - `idx_sync_state_entity`        — composite on `(entity_type,
 *     entity_id)`; complements the UNIQUE constraint for the forward
 *     lookup path ("given a kanban issue, find its sync row").
 *   - `idx_sync_state_tree_node_id`  — project-scoped rollups for the
 *     project header's sync badge and for the Daily Note's "what
 *     pulled / pushed today" aggregator.
 *   - `uq_sync_state_entity_id`      — `UNIQUE INDEX` on `entity_id`
 *     alone. Strictly tighter than the composite UNIQUE constraint
 *     `uq_sync_state_entity` (every row that satisfies it also
 *     satisfies the composite). Vibonitor mints every domain id from
 *     a single ULID generator, so collisions across `entity_type`s
 *     are impossible by construction; this index pins that invariant
 *     down at the schema layer. Required by the Seed AC. Shipped in
 *     migration 0008 — the in-code mirror tracks the union of every
 *     migration that has touched `sync_state` to keep drift checks
 *     accurate after each migration.
 *   - `idx_sync_state_last_synced_at` — non-unique index on
 *     `last_synced_at` so range scans for "what synced today?" /
 *     "what hasn't synced in a week?" stay O(log n). Required by the
 *     Seed AC. Shipped in migration 0008.
 */

import { TREE_NODES_TABLE } from "./tree_nodes";
import {
  createIndexSql,
  createTableSql,
  dropIndexSql,
  dropTableSql,
  type SqliteColumnDefinition,
  type SqliteForeignKey,
  type SqliteIndexDefinition,
  type SqliteTableDefinition,
  type SqliteUniqueConstraint,
} from "./_ddl";

/** Canonical table name used across the schema, migrations, and DDL. */
export const SYNC_STATE_TABLE = "sync_state";

/**
 * Column-name registry.
 *
 * Keys and values are identical on purpose: the record gives us a
 * typed set of column identifiers without string literals leaking into
 * callers, and lets downstream code reference columns symbolically
 * (`SYNC_STATE_COLUMNS.remote_number`) rather than re-typing strings.
 */
export const SYNC_STATE_COLUMNS = {
  id: "id",
  entity_type: "entity_type",
  entity_id: "entity_id",
  tree_node_id: "tree_node_id",
  remote_kind: "remote_kind",
  remote_owner: "remote_owner",
  remote_repo: "remote_repo",
  remote_id: "remote_id",
  remote_number: "remote_number",
  remote_url: "remote_url",
  local_hash: "local_hash",
  remote_hash: "remote_hash",
  base_hash: "base_hash",
  base_path: "base_path",
  etag: "etag",
  last_modified: "last_modified",
  status: "status",
  direction: "direction",
  conflict_id: "conflict_id",
  last_error: "last_error",
  retry_count: "retry_count",
  created_at: "created_at",
  updated_at: "updated_at",
  last_pulled_at: "last_pulled_at",
  last_pushed_at: "last_pushed_at",
  last_synced_at: "last_synced_at",
} as const;

/** Union of every valid column name for the `sync_state` table. */
export type SyncStateColumn =
  (typeof SYNC_STATE_COLUMNS)[keyof typeof SYNC_STATE_COLUMNS];

/** Canonical name of the one-sync-row-per-entity UNIQUE constraint. */
export const SYNC_STATE_ENTITY_UNIQUE_NAME = "uq_sync_state_entity";

/**
 * The single in-code description of the `sync_state` table.
 *
 * Importers should treat this object as read-only. It is frozen at
 * module load so accidental mutation during tests is a hard error.
 *
 * This declarative shape must stay aligned with migration 0005's
 * inline SQL. The shipped migration is never edited; the generators
 * below are used to cross-check the declarative schema against what
 * disk already contains.
 */
export const SYNC_STATE_SCHEMA: SqliteTableDefinition = Object.freeze({
  name: SYNC_STATE_TABLE,
  columns: Object.freeze([
    { name: "id", type: "TEXT", notNull: true, primaryKey: true },
    { name: "entity_type", type: "TEXT", notNull: true },
    { name: "entity_id", type: "TEXT", notNull: true },
    { name: "tree_node_id", type: "TEXT", notNull: false },
    {
      name: "remote_kind",
      type: "TEXT",
      notNull: true,
      defaultExpression: "'github_issue'",
    },
    { name: "remote_owner", type: "TEXT", notNull: false },
    { name: "remote_repo", type: "TEXT", notNull: false },
    { name: "remote_id", type: "TEXT", notNull: false },
    { name: "remote_number", type: "INTEGER", notNull: false },
    { name: "remote_url", type: "TEXT", notNull: false },
    { name: "local_hash", type: "TEXT", notNull: false },
    { name: "remote_hash", type: "TEXT", notNull: false },
    { name: "base_hash", type: "TEXT", notNull: false },
    { name: "base_path", type: "TEXT", notNull: false },
    { name: "etag", type: "TEXT", notNull: false },
    { name: "last_modified", type: "TEXT", notNull: false },
    {
      name: "status",
      type: "TEXT",
      notNull: true,
      defaultExpression: "'idle'",
    },
    { name: "direction", type: "TEXT", notNull: false },
    { name: "conflict_id", type: "TEXT", notNull: false },
    { name: "last_error", type: "TEXT", notNull: false },
    {
      name: "retry_count",
      type: "INTEGER",
      notNull: true,
      defaultExpression: "0",
    },
    { name: "created_at", type: "TEXT", notNull: true },
    { name: "updated_at", type: "TEXT", notNull: true },
    { name: "last_pulled_at", type: "TEXT", notNull: false },
    { name: "last_pushed_at", type: "TEXT", notNull: false },
    { name: "last_synced_at", type: "TEXT", notNull: false },
  ] as const satisfies readonly SqliteColumnDefinition[]),
  uniqueConstraints: Object.freeze([
    {
      name: SYNC_STATE_ENTITY_UNIQUE_NAME,
      columns: Object.freeze(["entity_type", "entity_id"] as const),
    },
  ] as const satisfies readonly SqliteUniqueConstraint[]),
  foreignKeys: Object.freeze([
    {
      columns: Object.freeze(["tree_node_id"] as const),
      references: Object.freeze({
        table: TREE_NODES_TABLE,
        columns: Object.freeze(["id"] as const),
      }),
      onDelete: "CASCADE",
    },
  ] as const satisfies readonly SqliteForeignKey[]),
  indexes: Object.freeze([
    {
      name: "idx_sync_state_status",
      table: SYNC_STATE_TABLE,
      columns: Object.freeze(["status"] as const),
    },
    {
      name: "idx_sync_state_remote_id",
      table: SYNC_STATE_TABLE,
      columns: Object.freeze(["remote_id"] as const),
    },
    {
      name: "idx_sync_state_remote_lookup",
      table: SYNC_STATE_TABLE,
      columns: Object.freeze([
        "remote_kind",
        "remote_owner",
        "remote_repo",
        "remote_number",
      ] as const),
    },
    {
      name: "idx_sync_state_entity",
      table: SYNC_STATE_TABLE,
      columns: Object.freeze(["entity_type", "entity_id"] as const),
    },
    {
      name: "idx_sync_state_tree_node_id",
      table: SYNC_STATE_TABLE,
      columns: Object.freeze(["tree_node_id"] as const),
    },
    {
      name: "uq_sync_state_entity_id",
      table: SYNC_STATE_TABLE,
      columns: Object.freeze(["entity_id"] as const),
      unique: true,
    },
    {
      name: "idx_sync_state_last_synced_at",
      table: SYNC_STATE_TABLE,
      columns: Object.freeze(["last_synced_at"] as const),
    },
  ] as const satisfies readonly SqliteIndexDefinition[]),
});

/** Pre-built `CREATE TABLE IF NOT EXISTS` DDL for `sync_state`. */
export const SYNC_STATE_CREATE_TABLE_SQL = createTableSql(SYNC_STATE_SCHEMA, {
  ifNotExists: true,
});

/**
 * Pre-built `CREATE INDEX IF NOT EXISTS` DDL for every index on
 * `sync_state`, in registry order.
 */
export const SYNC_STATE_CREATE_INDEX_SQLS: readonly string[] =
  SYNC_STATE_SCHEMA.indexes.map((index) =>
    createIndexSql(index, { ifNotExists: true })
  );

/** Pre-built `DROP TABLE IF EXISTS` DDL for `sync_state`. */
export const SYNC_STATE_DROP_TABLE_SQL = dropTableSql(SYNC_STATE_TABLE, {
  ifExists: true,
});

/**
 * Pre-built `DROP INDEX IF EXISTS` DDL for every index on `sync_state`.
 * Order is reversed relative to `SYNC_STATE_CREATE_INDEX_SQLS` so
 * rollback mirrors the forward path.
 */
export const SYNC_STATE_DROP_INDEX_SQLS: readonly string[] = [
  ...SYNC_STATE_SCHEMA.indexes,
]
  .reverse()
  .map((index) => dropIndexSql(index.name, { ifExists: true }));

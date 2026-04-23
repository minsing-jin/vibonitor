/**
 * Typed schema definition for the `sync_base_snapshots` table.
 *
 * The agent-driven 3-way merge pipeline (AC 6) keeps per-entity base
 * snapshots on disk under `.vibomonitor/.sync/<entity_id>.base.md`.
 * Those files are the single source of truth for the last-known common
 * ancestor between `local` (the on-disk SSOT) and `remote` (the mirrored
 * GitHub issue). The `sync_state` row already tracks `base_hash` +
 * `base_path` for pointer-level bookkeeping; this table mirrors the
 * *body* of each base snapshot into SQLite so consumers can:
 *
 *   - Answer "what was the common ancestor at the last sync?" in a
 *     single indexed read, without a filesystem round-trip per entity
 *     during conflict-resolution UI rendering.
 *   - Detect drift between the on-disk snapshot and the cached body
 *     hash (the file watcher writes a row on every create / modify and
 *     removes one on delete — see `packages/db/src/sync/watcher-bridge.ts`).
 *   - Recover gracefully when the `.base.md` file is missing but a
 *     cached row remains — the file SSOT is still authoritative, but
 *     the cache gives the UI a last-known payload to show while the
 *     agent rebuilds the base.
 *
 * Shape:
 *   - `entity_id`   — matches the basename of the snapshot file (without
 *                     the `.base.md` suffix). Canonically the owning
 *                     kanban issue id in MVP. Primary key.
 *   - `entity_type` — polymorphic discriminator. Defaults to
 *                     `kanban_issue`; open string for forward
 *                     compatibility, aligning with `sync_state`.
 *   - `base_path`   — relative path (from the workspace root) to the
 *                     snapshot file. Duplicated from `sync_state` so
 *                     consumers can render the file location without
 *                     a join.
 *   - `content`     — snapshot markdown body, canonicalized (LF line
 *                     endings, trailing newline) to match the on-disk
 *                     writer in `packages/db/src/sync/three-way-merge.ts`.
 *   - `content_hash`— sha256 hex digest of `content`. Pre-computed so
 *                     conflict controllers can compare against
 *                     `sync_state.base_hash` in O(1).
 *   - `byte_size`   — length of `content` in UTF-8 bytes. Useful for
 *                     diagnostics dashboards and back-pressure heuristics
 *                     when a single snapshot grows unbounded.
 *   - `created_at`  — ISO-8601 UTC timestamp of the first observed write.
 *   - `updated_at`  — ISO-8601 UTC timestamp of the most recent write.
 *
 * Indexes:
 *   - `idx_sync_base_snapshots_entity_type` — rollup queries
 *     ("every kanban snapshot in the workspace") key off the
 *     discriminator.
 */

import {
  createIndexSql,
  createTableSql,
  dropIndexSql,
  dropTableSql,
  type SqliteColumnDefinition,
  type SqliteIndexDefinition,
  type SqliteTableDefinition,
} from "./_ddl";

/** Canonical table name used across the schema, migrations, and DDL. */
export const SYNC_BASE_SNAPSHOTS_TABLE = "sync_base_snapshots";

/** Column-name registry. See {@link SYNC_BASE_SNAPSHOTS_SCHEMA}. */
export const SYNC_BASE_SNAPSHOTS_COLUMNS = {
  entity_id: "entity_id",
  entity_type: "entity_type",
  base_path: "base_path",
  content: "content",
  content_hash: "content_hash",
  byte_size: "byte_size",
  created_at: "created_at",
  updated_at: "updated_at",
} as const;

/** Union of every valid column name for the `sync_base_snapshots` table. */
export type SyncBaseSnapshotColumn =
  (typeof SYNC_BASE_SNAPSHOTS_COLUMNS)[keyof typeof SYNC_BASE_SNAPSHOTS_COLUMNS];

/**
 * The single in-code description of the `sync_base_snapshots` table.
 *
 * This declarative shape must stay aligned with migration 0006's
 * inline SQL.
 */
export const SYNC_BASE_SNAPSHOTS_SCHEMA: SqliteTableDefinition = Object.freeze({
  name: SYNC_BASE_SNAPSHOTS_TABLE,
  columns: Object.freeze([
    { name: "entity_id", type: "TEXT", notNull: true, primaryKey: true },
    {
      name: "entity_type",
      type: "TEXT",
      notNull: true,
      defaultExpression: "'kanban_issue'",
    },
    { name: "base_path", type: "TEXT", notNull: true },
    { name: "content", type: "TEXT", notNull: true },
    { name: "content_hash", type: "TEXT", notNull: true },
    {
      name: "byte_size",
      type: "INTEGER",
      notNull: true,
      defaultExpression: "0",
    },
    { name: "created_at", type: "TEXT", notNull: true },
    { name: "updated_at", type: "TEXT", notNull: true },
  ] as const satisfies readonly SqliteColumnDefinition[]),
  foreignKeys: Object.freeze([] as const),
  indexes: Object.freeze([
    {
      name: "idx_sync_base_snapshots_entity_type",
      table: SYNC_BASE_SNAPSHOTS_TABLE,
      columns: Object.freeze(["entity_type"] as const),
    },
  ] as const satisfies readonly SqliteIndexDefinition[]),
});

/** Pre-built `CREATE TABLE IF NOT EXISTS` DDL for `sync_base_snapshots`. */
export const SYNC_BASE_SNAPSHOTS_CREATE_TABLE_SQL = createTableSql(
  SYNC_BASE_SNAPSHOTS_SCHEMA,
  { ifNotExists: true }
);

/**
 * Pre-built `CREATE INDEX IF NOT EXISTS` DDL for every index on
 * `sync_base_snapshots`, in registry order.
 */
export const SYNC_BASE_SNAPSHOTS_CREATE_INDEX_SQLS: readonly string[] =
  SYNC_BASE_SNAPSHOTS_SCHEMA.indexes.map((index) =>
    createIndexSql(index, { ifNotExists: true })
  );

/** Pre-built `DROP TABLE IF EXISTS` DDL for `sync_base_snapshots`. */
export const SYNC_BASE_SNAPSHOTS_DROP_TABLE_SQL = dropTableSql(
  SYNC_BASE_SNAPSHOTS_TABLE,
  { ifExists: true }
);

/**
 * Pre-built `DROP INDEX IF EXISTS` DDL for every index on
 * `sync_base_snapshots`. Order mirrors the forward path reversed.
 */
export const SYNC_BASE_SNAPSHOTS_DROP_INDEX_SQLS: readonly string[] = [
  ...SYNC_BASE_SNAPSHOTS_SCHEMA.indexes,
]
  .reverse()
  .map((index) => dropIndexSql(index.name, { ifExists: true }));

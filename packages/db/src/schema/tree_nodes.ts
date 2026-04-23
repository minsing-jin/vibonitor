/**
 * Typed schema definition for the `tree_nodes` table.
 *
 * The sidebar of Vibonitor (Notion-style collapsible hierarchy) is
 * backed by this SQLite index/cache table. Files under `.vibomonitor/*`
 * remain the single source of truth (SSOT); this table exists so the
 * web and desktop runtimes can render, virtual-scroll, drag-reorder,
 * and prefix-filter up to ~50,000 nodes without re-walking the
 * filesystem on every interaction.
 *
 * This module is the single in-code description of the table. The
 * migration that creates the table (see
 * `../migrations/0002_add_tree_nodes.ts`) and any future tooling that
 * needs to introspect the schema (documentation, repository helpers,
 * diagnostic dumps) all import from here so the column list, index
 * set, and foreign-key constraints stay in lockstep.
 *
 * Semantics of the individual columns:
 *   - `id`         — stable node identifier (ULID/UUID string) shared
 *                    with kanban links, terminal-session bindings, and
 *                    the manifest.yml registry.
 *   - `parent_id`  — self-referential foreign key. `NULL` marks a
 *                    root node. `ON DELETE CASCADE` keeps the index
 *                    layer consistent when a subtree is removed; the
 *                    file watcher is expected to emit the matching
 *                    deletes anyway, but the cascade guards against
 *                    reorder anomalies during batch writes.
 *   - `kind`       — `folder` | `project` | `file` (and future kinds
 *                    such as `daily_note`). Drag-reorder semantics and
 *                    view routing are chosen from this column — no
 *                    `CHECK` constraint here so new kinds can be added
 *                    without a schema migration.
 *   - `title`      — display label shown in the sidebar.
 *   - `path`       — materialized hierarchical path (e.g.
 *                    `/personal/inbox/today`). For file and project
 *                    nodes this mirrors the on-disk path under
 *                    `.vibomonitor/`; for folder nodes it is a purely
 *                    logical breadcrumb. Indexed for prefix-LIKE
 *                    subtree queries and for O(1) lookups when a
 *                    filesystem event arrives from the watcher.
 *   - `position`   — ordering among siblings sharing the same
 *                    `parent_id`. Maintained by the application layer
 *                    on drag-reorder; node-kind-specific rules decide
 *                    whether a real FS move accompanies the position
 *                    update (file nodes move; project/folder nodes
 *                    only update manifest + this row).
 *   - `created_at` / `updated_at` — ISO-8601 UTC timestamps.
 */

import {
  createIndexSql,
  createTableSql,
  dropIndexSql,
  dropTableSql,
  type SqliteColumnDefinition,
  type SqliteForeignKey,
  type SqliteIndexDefinition,
  type SqliteTableDefinition,
} from "./_ddl";

/** Canonical table name used across the schema, migrations, and DDL. */
export const TREE_NODES_TABLE = "tree_nodes";

/**
 * Column-name registry.
 *
 * Keys and values are identical on purpose: the record gives us a
 * typed set of column identifiers without string literals leaking into
 * callers, and lets downstream code reference columns symbolically
 * (`TREE_NODES_COLUMNS.parent_id`) rather than re-typing strings.
 */
export const TREE_NODES_COLUMNS = {
  id: "id",
  parent_id: "parent_id",
  kind: "kind",
  title: "title",
  path: "path",
  position: "position",
  created_at: "created_at",
  updated_at: "updated_at",
} as const;

/** Union of every valid column name for the `tree_nodes` table. */
export type TreeNodesColumn =
  (typeof TREE_NODES_COLUMNS)[keyof typeof TREE_NODES_COLUMNS];

/** Re-exports kept for backwards-compatibility with pre-`_ddl` imports. */
export type {
  DdlOptions,
  SqliteColumnDefinition,
  SqliteColumnType,
  SqliteForeignKey,
  SqliteIndexDefinition,
  SqliteReferentialAction,
  SqliteTableDefinition,
} from "./_ddl";
export {
  createIndexSql,
  createTableSql,
  dropIndexSql,
  dropTableSql,
} from "./_ddl";

/**
 * The single in-code description of the `tree_nodes` table.
 *
 * Importers should treat this object as read-only. It is frozen at
 * module load so accidental mutation during tests is a hard error.
 */
export const TREE_NODES_SCHEMA: SqliteTableDefinition = Object.freeze({
  name: TREE_NODES_TABLE,
  columns: Object.freeze([
    { name: "id", type: "TEXT", notNull: true, primaryKey: true },
    { name: "parent_id", type: "TEXT", notNull: false },
    { name: "kind", type: "TEXT", notNull: true },
    { name: "title", type: "TEXT", notNull: true },
    { name: "path", type: "TEXT", notNull: true },
    { name: "position", type: "INTEGER", notNull: true },
    { name: "created_at", type: "TEXT", notNull: true },
    { name: "updated_at", type: "TEXT", notNull: true },
  ] as const satisfies readonly SqliteColumnDefinition[]),
  foreignKeys: Object.freeze([
    {
      columns: Object.freeze(["parent_id"] as const),
      references: Object.freeze({
        table: TREE_NODES_TABLE,
        columns: Object.freeze(["id"] as const),
      }),
      onDelete: "CASCADE",
    },
  ] as const satisfies readonly SqliteForeignKey[]),
  indexes: Object.freeze([
    {
      name: "idx_tree_nodes_parent_id",
      table: TREE_NODES_TABLE,
      columns: Object.freeze(["parent_id"] as const),
    },
    {
      name: "idx_tree_nodes_path",
      table: TREE_NODES_TABLE,
      columns: Object.freeze(["path"] as const),
    },
    {
      name: "idx_tree_nodes_kind",
      table: TREE_NODES_TABLE,
      columns: Object.freeze(["kind"] as const),
    },
  ] as const satisfies readonly SqliteIndexDefinition[]),
});

/** Pre-built `CREATE TABLE IF NOT EXISTS` DDL for `tree_nodes`. */
export const TREE_NODES_CREATE_TABLE_SQL = createTableSql(TREE_NODES_SCHEMA, {
  ifNotExists: true,
});

/**
 * Pre-built `CREATE INDEX IF NOT EXISTS` DDL for every index on
 * `tree_nodes`, in registry order.
 */
export const TREE_NODES_CREATE_INDEX_SQLS: readonly string[] =
  TREE_NODES_SCHEMA.indexes.map((index) =>
    createIndexSql(index, { ifNotExists: true })
  );

/** Pre-built `DROP TABLE IF EXISTS` DDL for `tree_nodes`. */
export const TREE_NODES_DROP_TABLE_SQL = dropTableSql(TREE_NODES_TABLE, {
  ifExists: true,
});

/**
 * Pre-built `DROP INDEX IF EXISTS` DDL for every index on
 * `tree_nodes`. Order is reversed relative to
 * `TREE_NODES_CREATE_INDEX_SQLS` so rollback mirrors the forward path.
 */
export const TREE_NODES_DROP_INDEX_SQLS: readonly string[] = [
  ...TREE_NODES_SCHEMA.indexes,
]
  .reverse()
  .map((index) => dropIndexSql(index.name, { ifExists: true }));

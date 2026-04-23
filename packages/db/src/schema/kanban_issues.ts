/**
 * Typed schema definition for the `kanban_issues` table.
 *
 * Vibonitor's issue-based Kanban board lives on every project node.
 * Files under `.vibomonitor/<project>/kanban/*.md` remain the single
 * source of truth (SSOT); this SQLite table is the queryable
 * projection that backs the board UI, the Cmd+K palette, Daily Note
 * aggregation, and the GitHub Issues bidirectional sync layer. Nothing
 * here is authoritative — the row can be rebuilt from disk at any time.
 *
 * The migration that creates the table lives at
 * `../migrations/0003_add_kanban_issues.ts`. This module is the
 * declarative, forward-looking in-code mirror of that DDL: downstream
 * tooling (docs generators, diagnostics dumps, drift checks) imports
 * from here so the column list, index set, and foreign-key constraints
 * stay in lockstep with the migration.
 *
 * Semantics of the individual columns:
 *   - `id`                  — stable internal identifier (ULID/UUID
 *                             string). Distinct from
 *                             `github_issue_number` because a card can
 *                             exist in Vibonitor before it is ever
 *                             pushed to GitHub.
 *   - `tree_node_id`        — FK to `tree_nodes(id)`. The owning
 *                             project node (project nodes map 1:1 to a
 *                             GitHub repo by default). `ON DELETE
 *                             CASCADE` so removing the project also
 *                             purges its indexed issues; the watcher is
 *                             expected to emit the same deletes from
 *                             disk, but the cascade keeps the index
 *                             consistent during batch writes and
 *                             conflict resolves.
 *   - `title` / `body`      — issue content mirrored from the markdown
 *                             SSOT. Searched secondarily via Cmd+K;
 *                             no FTS table yet — that lands in a later
 *                             migration.
 *   - `status`              — kanban column / status key (e.g.
 *                             `backlog`, `todo`, `in_progress`,
 *                             `review`, `done`). Board columns are
 *                             user-defined, so there is no CHECK
 *                             constraint — new columns can be added
 *                             without a migration.
 *   - `column_position`     — ordering within a column. Maintained by
 *                             the board on drag-reorder.
 *   - `github_issue_number` — GitHub REST issue number. `NULL` until
 *                             the card is pushed to GitHub for the
 *                             first time.
 *   - `github_node_id`      — GitHub GraphQL node id (opaque). `NULL`
 *                             before first push.
 *   - `github_state`        — GitHub `open` / `closed` mirror. Kept
 *                             separate from `status` so a Vibonitor
 *                             column rename never corrupts the GitHub
 *                             lifecycle state used during 3-way merge.
 *   - `labels_json`         — JSON-encoded string array of GitHub label
 *                             names. JSON keeps the index/cache shape
 *                             simple; structured label tables are a
 *                             future migration.
 *   - `milestone`           — GitHub milestone title (string). Local
 *                             Scope/Roadmap milestones live elsewhere
 *                             and are intentionally *not* synced.
 *   - `assignees_json`      — JSON-encoded string array of GitHub
 *                             logins.
 *   - `pr_links_json`       — JSON-encoded string array of PR URLs
 *                             linked to the issue (closes, mentions).
 *   - `comments_count`      — cached count for list rendering; the
 *                             canonical comment stream is fetched on
 *                             demand, not mirrored row-by-row in MVP.
 *   - `created_at` /
 *     `updated_at`          — ISO-8601 UTC timestamps reflecting the
 *                             last Vibonitor-side write.
 *   - `synced_at`           — ISO-8601 timestamp of the last successful
 *                             push or pull against GitHub. `NULL` for
 *                             local-only cards that have never synced.
 *
 * Indexes:
 *   - `idx_kanban_issues_status`       — board renders one query per
 *     column (`WHERE tree_node_id = ? AND status = ? ORDER BY
 *     column_position`), so `status` gets its own index to stay fast
 *     as the number of issues per project grows unbounded.
 *   - `idx_kanban_issues_tree_node_id` — opening a project node lists
 *     all of its cards; Daily Note aggregation walks today's moves per
 *     project; the Cmd+K palette filters by active project. An index
 *     on `tree_node_id` keeps all three O(log n) on the project key.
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
} from "./_ddl";

/** Canonical table name used across the schema, migrations, and DDL. */
export const KANBAN_ISSUES_TABLE = "kanban_issues";

/**
 * Column-name registry.
 *
 * Keys and values are identical on purpose: the record gives us a
 * typed set of column identifiers without string literals leaking into
 * callers, and lets downstream code reference columns symbolically
 * (`KANBAN_ISSUES_COLUMNS.github_issue_number`) rather than re-typing
 * strings.
 */
export const KANBAN_ISSUES_COLUMNS = {
  id: "id",
  tree_node_id: "tree_node_id",
  title: "title",
  body: "body",
  status: "status",
  column_position: "column_position",
  github_issue_number: "github_issue_number",
  github_node_id: "github_node_id",
  github_state: "github_state",
  labels_json: "labels_json",
  milestone: "milestone",
  assignees_json: "assignees_json",
  pr_links_json: "pr_links_json",
  comments_count: "comments_count",
  created_at: "created_at",
  updated_at: "updated_at",
  synced_at: "synced_at",
} as const;

/** Union of every valid column name for the `kanban_issues` table. */
export type KanbanIssuesColumn =
  (typeof KANBAN_ISSUES_COLUMNS)[keyof typeof KANBAN_ISSUES_COLUMNS];

/**
 * The single in-code description of the `kanban_issues` table.
 *
 * Importers should treat this object as read-only. It is frozen at
 * module load so accidental mutation during tests is a hard error.
 *
 * This declarative shape must stay aligned with migration 0003's
 * inline SQL. The shipped migration is never edited; instead, the
 * generators below are used to cross-check the declarative schema
 * against what disk already contains.
 */
export const KANBAN_ISSUES_SCHEMA: SqliteTableDefinition = Object.freeze({
  name: KANBAN_ISSUES_TABLE,
  columns: Object.freeze([
    { name: "id", type: "TEXT", notNull: true, primaryKey: true },
    { name: "tree_node_id", type: "TEXT", notNull: true },
    { name: "title", type: "TEXT", notNull: true },
    {
      name: "body",
      type: "TEXT",
      notNull: true,
      defaultExpression: "''",
    },
    { name: "status", type: "TEXT", notNull: true },
    {
      name: "column_position",
      type: "INTEGER",
      notNull: true,
      defaultExpression: "0",
    },
    { name: "github_issue_number", type: "INTEGER", notNull: false },
    { name: "github_node_id", type: "TEXT", notNull: false },
    { name: "github_state", type: "TEXT", notNull: false },
    {
      name: "labels_json",
      type: "TEXT",
      notNull: true,
      defaultExpression: "'[]'",
    },
    { name: "milestone", type: "TEXT", notNull: false },
    {
      name: "assignees_json",
      type: "TEXT",
      notNull: true,
      defaultExpression: "'[]'",
    },
    {
      name: "pr_links_json",
      type: "TEXT",
      notNull: true,
      defaultExpression: "'[]'",
    },
    {
      name: "comments_count",
      type: "INTEGER",
      notNull: true,
      defaultExpression: "0",
    },
    { name: "created_at", type: "TEXT", notNull: true },
    { name: "updated_at", type: "TEXT", notNull: true },
    { name: "synced_at", type: "TEXT", notNull: false },
  ] as const satisfies readonly SqliteColumnDefinition[]),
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
      name: "idx_kanban_issues_status",
      table: KANBAN_ISSUES_TABLE,
      columns: Object.freeze(["status"] as const),
    },
    {
      name: "idx_kanban_issues_tree_node_id",
      table: KANBAN_ISSUES_TABLE,
      columns: Object.freeze(["tree_node_id"] as const),
    },
  ] as const satisfies readonly SqliteIndexDefinition[]),
});

/** Pre-built `CREATE TABLE IF NOT EXISTS` DDL for `kanban_issues`. */
export const KANBAN_ISSUES_CREATE_TABLE_SQL = createTableSql(
  KANBAN_ISSUES_SCHEMA,
  { ifNotExists: true }
);

/**
 * Pre-built `CREATE INDEX IF NOT EXISTS` DDL for every index on
 * `kanban_issues`, in registry order.
 */
export const KANBAN_ISSUES_CREATE_INDEX_SQLS: readonly string[] =
  KANBAN_ISSUES_SCHEMA.indexes.map((index) =>
    createIndexSql(index, { ifNotExists: true })
  );

/** Pre-built `DROP TABLE IF EXISTS` DDL for `kanban_issues`. */
export const KANBAN_ISSUES_DROP_TABLE_SQL = dropTableSql(
  KANBAN_ISSUES_TABLE,
  { ifExists: true }
);

/**
 * Pre-built `DROP INDEX IF EXISTS` DDL for every index on
 * `kanban_issues`. Order is reversed relative to
 * `KANBAN_ISSUES_CREATE_INDEX_SQLS` so rollback mirrors the forward
 * path.
 */
export const KANBAN_ISSUES_DROP_INDEX_SQLS: readonly string[] = [
  ...KANBAN_ISSUES_SCHEMA.indexes,
]
  .reverse()
  .map((index) => dropIndexSql(index.name, { ifExists: true }));

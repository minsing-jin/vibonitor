/**
 * Typed schema definition for the `terminal_sessions` table.
 *
 * Vibonitor exposes embedded terminals from two call sites:
 *
 *   1. Project nodes in the sidebar — free "vibecoding" work;
 *   2. Kanban cards — per-issue human-in-the-loop runs.
 *
 * The long-lived terminal history (command log + scrollback buffer)
 * lives on disk under `.vibomonitor/<project>/terminals/<session_id>/*`
 * and remains the single source of truth. This SQLite row is the
 * queryable projection that powers:
 *
 *   - the sidebar "Terminals" section and the kanban card detail panel
 *     (list queries keyed on `tree_node_id` / `kanban_issue_id`);
 *   - restart durability — cwd, command history cursor, and scrollback
 *     cursor are reloaded from here on boot so no on-disk walk is
 *     required on the hot path;
 *   - Daily Note aggregation — "what did I run today" queries filter
 *     by `last_active_at`.
 *
 * The DDL that creates the table ships in
 * `../migrations/0004_add_terminal_sessions.ts`. This module is the
 * declarative, forward-looking mirror of that migration: downstream
 * tooling (docs generators, diagnostics dumps, drift checks) imports
 * from here so the column list, index set, foreign-key constraints,
 * and the `chk_terminal_sessions_owner` `CHECK` stay in lockstep with
 * the shipped migration.
 *
 * Semantics of the individual columns:
 *   - `id`                    — stable internal identifier (ULID/UUID
 *                               string). Mirrors the directory name on
 *                               disk so disk ↔ index correlation is a
 *                               string compare.
 *   - `tree_node_id`          — FK to `tree_nodes(id)`. Non-null for
 *                               project-owned "free work" terminals;
 *                               may be null when the session's owner
 *                               is a kanban card whose project lookup
 *                               happens via `kanban_issues.tree_node_id`.
 *                               `ON DELETE CASCADE` keeps the index
 *                               layer consistent when a project node
 *                               is removed.
 *   - `kanban_issue_id`       — FK to `kanban_issues(id)`. Non-null for
 *                               per-card HITL terminals; null for
 *                               project-level sessions. `ON DELETE
 *                               CASCADE` drops the index row when the
 *                               owning card is deleted — the on-disk
 *                               SSOT is purged by the application layer
 *                               in the same unit of work.
 *   - `title`                 — display label shown in the terminals UI.
 *   - `shell`                 — shell binary path captured at creation
 *                               time so restarts reuse the same
 *                               interpreter.
 *   - `cwd`                   — absolute working directory at the last
 *                               snapshot. Primary input for the
 *                               restart-restore path.
 *   - `env_json`              — JSON-encoded `{ key: value }` of the
 *                               environment snapshot. Stored as TEXT to
 *                               avoid coupling to a specific JSON1
 *                               availability level.
 *   - `command_history_json`  — JSON-encoded string array mirroring the
 *                               SSOT command log. Unbounded in MVP;
 *                               pruning is a later concern.
 *   - `scrollback_buffer`     — TEXT holding the most recent scrollback
 *                               chunk (ANSI-stripped, newline-joined).
 *                               The application layer truncates the head
 *                               when it grows past a soft cap and keeps
 *                               the full history in the SSOT file.
 *   - `scrollback_cursor`     — byte offset into the SSOT scrollback
 *                               file of the last byte mirrored into
 *                               `scrollback_buffer`.
 *   - `status`                — lifecycle key (`active` | `suspended` |
 *                               `exited`). Open-ended on purpose — no
 *                               `CHECK`, new statuses land without a
 *                               migration.
 *   - `pid`                   — OS process id of the live shell, or
 *                               `NULL` when suspended / exited.
 *   - `exit_code`             — captured once the shell terminates;
 *                               `NULL` while the session is alive.
 *   - `created_at` /
 *     `updated_at`            — ISO-8601 UTC timestamps.
 *   - `last_active_at`        — timestamp of the most recent stdin or
 *                               stdout byte. Drives idle detection and
 *                               Daily Note "what did I do today"
 *                               queries.
 *
 * Constraints:
 *   - `chk_terminal_sessions_owner` — enforces that every row has at
 *     least one owner. There is no such thing as an orphan terminal in
 *     Vibonitor. The constraint is deliberately permissive (either or
 *     both columns set) so that a kanban-owned session may optionally
 *     denormalise its project tree node for faster project-level
 *     scoping queries; the application layer keeps the pair consistent.
 *
 * Indexes:
 *   - `idx_terminal_sessions_tree_node_id`    — project-owned list
 *     queries (`WHERE tree_node_id = ? AND kanban_issue_id IS NULL
 *     ORDER BY last_active_at DESC`).
 *   - `idx_terminal_sessions_kanban_issue_id` — per-card list queries
 *     from the kanban detail panel and Daily Note aggregation.
 *   - `idx_terminal_sessions_status`          — secondary index used by
 *     the restart-restore path to find every `active` / `suspended`
 *     session in one scan and by the supervisor to reap `exited` rows.
 */

import { KANBAN_ISSUES_TABLE } from "./kanban_issues";
import { TREE_NODES_TABLE } from "./tree_nodes";
import {
  createIndexSql,
  createTableSql,
  dropIndexSql,
  dropTableSql,
  type SqliteCheckConstraint,
  type SqliteColumnDefinition,
  type SqliteForeignKey,
  type SqliteIndexDefinition,
  type SqliteTableDefinition,
} from "./_ddl";

/** Canonical table name used across the schema, migrations, and DDL. */
export const TERMINAL_SESSIONS_TABLE = "terminal_sessions";

/**
 * Column-name registry.
 *
 * Keys and values are identical on purpose: the record gives us a
 * typed set of column identifiers without string literals leaking into
 * callers, and lets downstream code reference columns symbolically
 * (`TERMINAL_SESSIONS_COLUMNS.kanban_issue_id`) rather than re-typing
 * strings.
 */
export const TERMINAL_SESSIONS_COLUMNS = {
  id: "id",
  tree_node_id: "tree_node_id",
  kanban_issue_id: "kanban_issue_id",
  title: "title",
  shell: "shell",
  cwd: "cwd",
  env_json: "env_json",
  command_history_json: "command_history_json",
  scrollback_buffer: "scrollback_buffer",
  scrollback_cursor: "scrollback_cursor",
  status: "status",
  pid: "pid",
  exit_code: "exit_code",
  created_at: "created_at",
  updated_at: "updated_at",
  last_active_at: "last_active_at",
} as const;

/** Union of every valid column name for the `terminal_sessions` table. */
export type TerminalSessionsColumn =
  (typeof TERMINAL_SESSIONS_COLUMNS)[keyof typeof TERMINAL_SESSIONS_COLUMNS];

/** Canonical name of the "at least one owner" CHECK constraint. */
export const TERMINAL_SESSIONS_OWNER_CHECK_NAME = "chk_terminal_sessions_owner";

/**
 * The single in-code description of the `terminal_sessions` table.
 *
 * Importers should treat this object as read-only. It is frozen at
 * module load so accidental mutation during tests is a hard error.
 *
 * This declarative shape must stay aligned with migration 0004's
 * inline SQL. The shipped migration is never edited; the generators
 * below are used to cross-check the declarative schema against what
 * disk already contains.
 */
export const TERMINAL_SESSIONS_SCHEMA: SqliteTableDefinition = Object.freeze({
  name: TERMINAL_SESSIONS_TABLE,
  columns: Object.freeze([
    { name: "id", type: "TEXT", notNull: true, primaryKey: true },
    { name: "tree_node_id", type: "TEXT", notNull: false },
    { name: "kanban_issue_id", type: "TEXT", notNull: false },
    { name: "title", type: "TEXT", notNull: true },
    { name: "shell", type: "TEXT", notNull: true },
    { name: "cwd", type: "TEXT", notNull: true },
    {
      name: "env_json",
      type: "TEXT",
      notNull: true,
      defaultExpression: "'{}'",
    },
    {
      name: "command_history_json",
      type: "TEXT",
      notNull: true,
      defaultExpression: "'[]'",
    },
    {
      name: "scrollback_buffer",
      type: "TEXT",
      notNull: true,
      defaultExpression: "''",
    },
    {
      name: "scrollback_cursor",
      type: "INTEGER",
      notNull: true,
      defaultExpression: "0",
    },
    { name: "status", type: "TEXT", notNull: true },
    { name: "pid", type: "INTEGER", notNull: false },
    { name: "exit_code", type: "INTEGER", notNull: false },
    { name: "created_at", type: "TEXT", notNull: true },
    { name: "updated_at", type: "TEXT", notNull: true },
    { name: "last_active_at", type: "TEXT", notNull: true },
  ] as const satisfies readonly SqliteColumnDefinition[]),
  checks: Object.freeze([
    {
      name: TERMINAL_SESSIONS_OWNER_CHECK_NAME,
      expression: "tree_node_id IS NOT NULL OR kanban_issue_id IS NOT NULL",
    },
  ] as const satisfies readonly SqliteCheckConstraint[]),
  foreignKeys: Object.freeze([
    {
      columns: Object.freeze(["tree_node_id"] as const),
      references: Object.freeze({
        table: TREE_NODES_TABLE,
        columns: Object.freeze(["id"] as const),
      }),
      onDelete: "CASCADE",
    },
    {
      columns: Object.freeze(["kanban_issue_id"] as const),
      references: Object.freeze({
        table: KANBAN_ISSUES_TABLE,
        columns: Object.freeze(["id"] as const),
      }),
      onDelete: "CASCADE",
    },
  ] as const satisfies readonly SqliteForeignKey[]),
  indexes: Object.freeze([
    {
      name: "idx_terminal_sessions_tree_node_id",
      table: TERMINAL_SESSIONS_TABLE,
      columns: Object.freeze(["tree_node_id"] as const),
    },
    {
      name: "idx_terminal_sessions_kanban_issue_id",
      table: TERMINAL_SESSIONS_TABLE,
      columns: Object.freeze(["kanban_issue_id"] as const),
    },
    {
      name: "idx_terminal_sessions_status",
      table: TERMINAL_SESSIONS_TABLE,
      columns: Object.freeze(["status"] as const),
    },
  ] as const satisfies readonly SqliteIndexDefinition[]),
});

/** Pre-built `CREATE TABLE IF NOT EXISTS` DDL for `terminal_sessions`. */
export const TERMINAL_SESSIONS_CREATE_TABLE_SQL = createTableSql(
  TERMINAL_SESSIONS_SCHEMA,
  { ifNotExists: true }
);

/**
 * Pre-built `CREATE INDEX IF NOT EXISTS` DDL for every index on
 * `terminal_sessions`, in registry order.
 */
export const TERMINAL_SESSIONS_CREATE_INDEX_SQLS: readonly string[] =
  TERMINAL_SESSIONS_SCHEMA.indexes.map((index) =>
    createIndexSql(index, { ifNotExists: true })
  );

/** Pre-built `DROP TABLE IF EXISTS` DDL for `terminal_sessions`. */
export const TERMINAL_SESSIONS_DROP_TABLE_SQL = dropTableSql(
  TERMINAL_SESSIONS_TABLE,
  { ifExists: true }
);

/**
 * Pre-built `DROP INDEX IF EXISTS` DDL for every index on
 * `terminal_sessions`. Order is reversed relative to
 * `TERMINAL_SESSIONS_CREATE_INDEX_SQLS` so rollback mirrors the forward
 * path.
 */
export const TERMINAL_SESSIONS_DROP_INDEX_SQLS: readonly string[] = [
  ...TERMINAL_SESSIONS_SCHEMA.indexes,
]
  .reverse()
  .map((index) => dropIndexSql(index.name, { ifExists: true }));

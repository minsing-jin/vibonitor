/**
 * Barrel for Vibonitor's per-table declarative schema modules.
 *
 * Each schema module pairs a table's on-disk DDL (shipped in
 * `../migrations/*`) with a typed, programmatic description and
 * pre-built DDL strings. Callers that want to introspect the schema
 * (documentation, diagnostics dumps, migration-vs-declaration drift
 * checks) import from here rather than from the individual files.
 */

export * from "./_ddl";
export * from "./tree_nodes";
export * from "./kanban_issues";
export * from "./terminal_sessions";
export * from "./sync_state";
export * from "./sync_base_snapshots";

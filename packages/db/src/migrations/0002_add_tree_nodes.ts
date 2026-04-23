/**
 * Migration 0002 — add `tree_nodes`.
 *
 * Introduces the SQLite index/cache table that backs the Notion-style
 * collapsible sidebar. Files under `.vibomonitor/*` remain the single
 * source of truth (SSOT) — this table is a queryable projection that
 * lets the web and desktop runtimes render, virtual-scroll, and
 * drag-reorder up to ~50k nodes without re-walking the filesystem on
 * every interaction.
 *
 * Shape:
 *   - `id`         — stable node identifier (ULID/UUID string) used by
 *                    kanban links, terminal session bindings, and the
 *                    manifest.yml registry.
 *   - `parent_id`  — self-referential foreign key. `NULL` marks a root
 *                    node. `ON DELETE CASCADE` keeps the index layer
 *                    consistent when a subtree is removed; the file
 *                    watcher is expected to emit the corresponding
 *                    deletes anyway, but the cascade guards against
 *                    reorder anomalies during batch writes.
 *   - `kind`       — `folder` | `project` | `file` (and future kinds
 *                    such as `daily_note`). Drag-reorder semantics and
 *                    view routing are chosen from this column — no
 *                    CHECK constraint here so new kinds can be added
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
 *
 * Indexes:
 *   - `idx_tree_nodes_parent_id` — scan a parent's children in
 *     position order without a full table scan (critical for sidebar
 *     virtual scrolling at 50k nodes).
 *   - `idx_tree_nodes_path` — prefix matching for subtree operations
 *     (collapse/expand, breadcrumb navigation, watcher diffing).
 */

import type { Migration } from "../migrator";

export const migration0002: Migration = {
  id: 2,
  name: "add_tree_nodes",
  up: async (db) => {
    await db.exec(`
      CREATE TABLE IF NOT EXISTS tree_nodes (
        id         TEXT PRIMARY KEY,
        parent_id  TEXT,
        kind       TEXT NOT NULL,
        title      TEXT NOT NULL,
        path       TEXT NOT NULL,
        position   INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (parent_id) REFERENCES tree_nodes (id) ON DELETE CASCADE
      );
    `);
    await db.exec(
      `CREATE INDEX IF NOT EXISTS idx_tree_nodes_parent_id ON tree_nodes (parent_id);`
    );
    await db.exec(
      `CREATE INDEX IF NOT EXISTS idx_tree_nodes_path ON tree_nodes (path);`
    );
  },
  down: async (db) => {
    // SQLite drops dependent indexes with the table, but we drop them
    // explicitly first so that partial-state reruns (see the
    // `CREATE ... IF NOT EXISTS` guards above) stay symmetric.
    await db.exec(`DROP INDEX IF EXISTS idx_tree_nodes_path;`);
    await db.exec(`DROP INDEX IF EXISTS idx_tree_nodes_parent_id;`);
    await db.exec(`DROP TABLE IF EXISTS tree_nodes;`);
  },
};

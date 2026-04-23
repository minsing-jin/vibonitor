/**
 * Migration 0003 — add `kanban_issues`.
 *
 * Indexes the issue-based Kanban board that lives on every project
 * node. Files under `.vibomonitor/<project>/kanban/*.md` remain the
 * SSOT; this table is the queryable projection that backs the board UI,
 * the Cmd+K palette, Daily Note aggregation, and the GitHub Issues
 * bidirectional sync layer. Nothing here is authoritative — the row
 * can be rebuilt from disk at any time.
 *
 * Shape:
 *   - `id`                  — stable internal identifier (ULID/UUID
 *                             string). Distinct from `github_issue_number`
 *                             because a card can exist in Vibonitor
 *                             before it is ever pushed to GitHub.
 *   - `tree_node_id`        — FK to `tree_nodes(id)`. The owning project
 *                             node (project nodes map 1:1 to a GitHub
 *                             repo by default). `ON DELETE CASCADE` so
 *                             removing the project also purges its
 *                             indexed issues; the watcher is expected
 *                             to emit the same deletes from disk, but
 *                             the cascade keeps the index consistent
 *                             during batch writes and conflict resolves.
 *   - `title` / `body`      — issue content mirrored from the markdown
 *                             SSOT. Indexed secondarily via Cmd+K, but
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
 *   - `github_issue_number` — REST issue number. `NULL` until the card
 *                             is pushed to GitHub for the first time.
 *   - `github_node_id`      — GraphQL node id (opaque). `NULL` before
 *                             first push.
 *   - `github_state`        — GitHub `open` / `closed` mirror. Kept
 *                             separate from `status` so a Vibonitor
 *                             column rename never corrupts the GitHub
 *                             lifecycle state used for 3-way merge.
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

import type { Migration } from "../migrator";

export const migration0003: Migration = {
  id: 3,
  name: "add_kanban_issues",
  up: async (db) => {
    await db.exec(`
      CREATE TABLE IF NOT EXISTS kanban_issues (
        id                  TEXT PRIMARY KEY,
        tree_node_id        TEXT NOT NULL,
        title               TEXT NOT NULL,
        body                TEXT NOT NULL DEFAULT '',
        status              TEXT NOT NULL,
        column_position     INTEGER NOT NULL DEFAULT 0,
        github_issue_number INTEGER,
        github_node_id      TEXT,
        github_state        TEXT,
        labels_json         TEXT NOT NULL DEFAULT '[]',
        milestone           TEXT,
        assignees_json      TEXT NOT NULL DEFAULT '[]',
        pr_links_json       TEXT NOT NULL DEFAULT '[]',
        comments_count      INTEGER NOT NULL DEFAULT 0,
        created_at          TEXT NOT NULL,
        updated_at          TEXT NOT NULL,
        synced_at           TEXT,
        FOREIGN KEY (tree_node_id) REFERENCES tree_nodes (id) ON DELETE CASCADE
      );
    `);
    await db.exec(
      `CREATE INDEX IF NOT EXISTS idx_kanban_issues_status ON kanban_issues (status);`
    );
    await db.exec(
      `CREATE INDEX IF NOT EXISTS idx_kanban_issues_tree_node_id ON kanban_issues (tree_node_id);`
    );
  },
  down: async (db) => {
    // Drop indexes first so partial-state reruns stay symmetric with
    // the `CREATE ... IF NOT EXISTS` guards in `up`. SQLite would
    // cascade index drops with the table, but being explicit keeps
    // the down path robust if the table was torn down manually.
    await db.exec(`DROP INDEX IF EXISTS idx_kanban_issues_tree_node_id;`);
    await db.exec(`DROP INDEX IF EXISTS idx_kanban_issues_status;`);
    await db.exec(`DROP TABLE IF EXISTS kanban_issues;`);
  },
};

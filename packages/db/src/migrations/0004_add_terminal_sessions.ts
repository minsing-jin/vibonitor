/**
 * Migration 0004 — add `terminal_sessions`.
 *
 * Indexes the embedded terminals that can be opened from either a
 * project node (free "vibecoding" work) or a kanban card (per-issue
 * human-in-the-loop work). On-disk artifacts under
 * `.vibomonitor/<project>/terminals/<session_id>/*` remain the SSOT for
 * the long-lived command history and scrollback buffer; this table is a
 * queryable projection that lets the UI:
 *
 *   1. List all terminals owned by a tree node or kanban issue in O(log
 *      n) on the owner key (sidebar "Terminals" section, kanban card
 *      detail panel);
 *   2. Restore cwd + command history + scrollback cursor on app restart
 *      without walking the filesystem (durability requirement: terminal
 *      state must survive a full app shutdown, web or desktop);
 *   3. Feed today's shell activity into the Daily Note aggregator and
 *      the AI briefing summariser.
 *
 * Shape:
 *   - `id`                     — stable internal identifier (ULID/UUID
 *                                string). Mirrors the directory name on
 *                                disk so disk ↔ index correlation is a
 *                                string compare.
 *   - `tree_node_id`           — FK to `tree_nodes(id)`. Non-null for
 *                                project-owned "free work" terminals;
 *                                may be null when the session's owner
 *                                is a kanban card whose project lookup
 *                                happens via `kanban_issues.tree_node_id`.
 *                                `ON DELETE CASCADE` keeps the index
 *                                layer consistent when a project node
 *                                is removed.
 *   - `kanban_issue_id`        — FK to `kanban_issues(id)`. Non-null for
 *                                per-card HITL terminals; null for
 *                                project-level sessions. `ON DELETE
 *                                CASCADE` drops the index row when the
 *                                owning card is deleted — the on-disk
 *                                SSOT under `.vibomonitor/` is purged by
 *                                the application layer in the same unit
 *                                of work.
 *   - The `chk_terminal_sessions_owner` CHECK enforces that every row
 *     has at least one owner — there is no such thing as an orphan
 *     terminal in Vibonitor. The constraint is deliberately permissive
 *     (either or both set) so that a kanban-owned session may optionally
 *     denormalise its project tree node for faster project-level
 *     scoping queries; the application layer is responsible for keeping
 *     the pair consistent.
 *
 * Session metadata:
 *   - `title`                  — display label (e.g. "pnpm dev",
 *                                "repro #42"). Free-form string; the
 *                                application layer derives a default
 *                                from the owner and the opening command.
 *   - `shell`                  — shell binary path
 *                                (`/bin/zsh`, `/bin/bash`, `pwsh.exe`,
 *                                ...). Captured at session creation so
 *                                restarts reuse the same interpreter
 *                                even if the user's default shell has
 *                                since changed.
 *   - `cwd`                    — absolute working directory at the time
 *                                of the last snapshot. Primary input for
 *                                the restart-restore path (durability).
 *   - `env_json`               — JSON-encoded `{ key: value }` of the
 *                                environment snapshot. Stored as TEXT to
 *                                avoid coupling the index to a specific
 *                                JSON1 availability level.
 *   - `command_history_json`   — JSON-encoded string array of commands
 *                                the user executed in this session.
 *                                Mirrors the SSOT file so that the board
 *                                / Daily Note can render a quick preview
 *                                without reading the disk. Unbounded in
 *                                MVP; pruning policy is a later concern.
 *   - `scrollback_buffer`      — TEXT holding the most recent scrollback
 *                                chunk (ANSI-stripped, newline-joined).
 *                                Stored inline for MVP simplicity; when
 *                                it grows past a soft cap the
 *                                application layer truncates the head
 *                                here and keeps the full history in the
 *                                SSOT file. A later migration may spill
 *                                this column into a blob sidecar table.
 *   - `scrollback_cursor`      — byte offset into the SSOT scrollback
 *                                file of the last byte mirrored into
 *                                `scrollback_buffer`. Lets the tail
 *                                watcher resume without re-sending bytes
 *                                already painted into the UI.
 *   - `status`                 — lifecycle key
 *                                (`active` | `suspended` | `exited`).
 *                                No CHECK constraint — new statuses may
 *                                be introduced without a migration, in
 *                                line with the tree-node `kind` policy.
 *   - `pid`                    — operating-system process id of the
 *                                live shell, or `NULL` when the session
 *                                is suspended / exited.
 *   - `exit_code`              — captured once the shell terminates;
 *                                `NULL` while the session is alive.
 *   - `created_at` /
 *     `updated_at`             — ISO-8601 UTC timestamps of the owning
 *                                row.
 *   - `last_active_at`         — timestamp of the most recent stdin or
 *                                stdout byte. Drives idle detection and
 *                                Daily Note "what did I do today" queries.
 *
 * Indexes:
 *   - `idx_terminal_sessions_tree_node_id`    — project-owned list
 *     queries (`WHERE tree_node_id = ? AND kanban_issue_id IS NULL
 *     ORDER BY last_active_at DESC`).
 *   - `idx_terminal_sessions_kanban_issue_id` — per-card list queries
 *     from the kanban card detail panel and from Daily Note aggregation
 *     (`WHERE kanban_issue_id = ? ORDER BY last_active_at DESC`).
 *   - `idx_terminal_sessions_status`          — secondary index used by
 *     the restart-restore path to find every `active` / `suspended`
 *     session in one scan and by the supervisor to reap `exited` rows.
 */

import type { Migration } from "../migrator";

export const migration0004: Migration = {
  id: 4,
  name: "add_terminal_sessions",
  up: async (db) => {
    await db.exec(`
      CREATE TABLE IF NOT EXISTS terminal_sessions (
        id                    TEXT PRIMARY KEY,
        tree_node_id          TEXT,
        kanban_issue_id       TEXT,
        title                 TEXT NOT NULL,
        shell                 TEXT NOT NULL,
        cwd                   TEXT NOT NULL,
        env_json              TEXT NOT NULL DEFAULT '{}',
        command_history_json  TEXT NOT NULL DEFAULT '[]',
        scrollback_buffer     TEXT NOT NULL DEFAULT '',
        scrollback_cursor     INTEGER NOT NULL DEFAULT 0,
        status                TEXT NOT NULL,
        pid                   INTEGER,
        exit_code             INTEGER,
        created_at            TEXT NOT NULL,
        updated_at            TEXT NOT NULL,
        last_active_at        TEXT NOT NULL,
        CONSTRAINT chk_terminal_sessions_owner
          CHECK (tree_node_id IS NOT NULL OR kanban_issue_id IS NOT NULL),
        FOREIGN KEY (tree_node_id)
          REFERENCES tree_nodes (id) ON DELETE CASCADE,
        FOREIGN KEY (kanban_issue_id)
          REFERENCES kanban_issues (id) ON DELETE CASCADE
      );
    `);
    await db.exec(
      `CREATE INDEX IF NOT EXISTS idx_terminal_sessions_tree_node_id ON terminal_sessions (tree_node_id);`
    );
    await db.exec(
      `CREATE INDEX IF NOT EXISTS idx_terminal_sessions_kanban_issue_id ON terminal_sessions (kanban_issue_id);`
    );
    await db.exec(
      `CREATE INDEX IF NOT EXISTS idx_terminal_sessions_status ON terminal_sessions (status);`
    );
  },
  down: async (db) => {
    // Drop indexes explicitly before the table so partial-state reruns
    // stay symmetric with the `CREATE ... IF NOT EXISTS` guards above.
    // SQLite would cascade index drops with the table, but being
    // explicit keeps the down path robust if the table was torn down
    // manually.
    await db.exec(`DROP INDEX IF EXISTS idx_terminal_sessions_status;`);
    await db.exec(
      `DROP INDEX IF EXISTS idx_terminal_sessions_kanban_issue_id;`
    );
    await db.exec(`DROP INDEX IF EXISTS idx_terminal_sessions_tree_node_id;`);
    await db.exec(`DROP TABLE IF EXISTS terminal_sessions;`);
  },
};

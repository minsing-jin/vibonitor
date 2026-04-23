/**
 * Migration 0005 — add `sync_state`.
 *
 * Indexes the bidirectional-sync relationship between a Vibonitor
 * entity (primarily `kanban_issues` in MVP — the table is shaped
 * polymorphically so future entity kinds can join without a schema
 * rework) and its GitHub mirror. The .vibomonitor file tree remains
 * SSOT, and the 3-way merge conflict resolver treats this row as the
 * bookkeeping layer that answers three questions on every pull/push:
 *
 *   1. "Did the local SSOT change since the last successful sync?"
 *      → compare `local_hash` against the current on-disk content.
 *   2. "Did the remote change since the last successful sync?"
 *      → issue a conditional GET with `etag` / `last_modified`, then
 *        compare `remote_hash` against the response body hash.
 *   3. "If both sides changed, what was the common ancestor?"
 *      → load `.vibomonitor/.sync/<id>.base.md` via `base_path` and
 *        hand {local, remote, base} to the Codex/Claude-Code agent
 *        for a 3-way merge with 3–4 natural-language proposals.
 *
 * Pull and push are always explicit user actions (no background
 * sync), so this row's purpose is strictly observational: it lets the
 * UI render "dirty", "conflict", "synced" states and lets the
 * conflict-resolution agent act from a single authoritative snapshot.
 *
 * Shape:
 *   - `id`            — stable internal identifier (ULID/UUID string).
 *                       Distinct from any remote id so the row exists
 *                       from the moment an entity is first created
 *                       locally, well before its first push.
 *   - `entity_type`   — discriminator for the polymorphic pointer.
 *                       MVP value: `kanban_issue`. Future values may
 *                       include `tree_node` (repo metadata) or local
 *                       milestone exports. Open string — no CHECK —
 *                       so new kinds land without a schema migration,
 *                       matching the policy used for tree-node `kind`
 *                       and terminal-session `status`.
 *   - `entity_id`     — foreign id into the domain table selected by
 *                       `entity_type`. Not a hard FK (polymorphic);
 *                       integrity is maintained by the application
 *                       layer and the owning table's cascade on
 *                       `tree_node_id` below.
 *   - `tree_node_id`  — denormalised FK to the owning project node.
 *                       Every synced entity lives under exactly one
 *                       project (projects map 1:1 to a GitHub repo by
 *                       default), so pinning the project key here
 *                       keeps project-scoped queries (e.g. "show me
 *                       everything dirty in this repo") off the join
 *                       path. `ON DELETE CASCADE` drops the sync row
 *                       when its project is removed — the matching
 *                       `.base.md` snapshot under `.vibomonitor/.sync/`
 *                       is purged in the same unit of work by the
 *                       application layer.
 *
 * Remote references (GitHub Issues in MVP):
 *   - `remote_kind`   — `github_issue` | `github_pr` | future. Open
 *                       string, same rationale as above.
 *   - `remote_owner`  — GitHub owner (org or user). Null until first
 *                       push.
 *   - `remote_repo`   — GitHub repository name. Null until first push.
 *   - `remote_id`     — GraphQL node id of the remote object. Opaque
 *                       string. Null until first push. Indexed
 *                       separately because incoming webhooks /
 *                       pull-side reconciliation look up by node id
 *                       rather than by REST number.
 *   - `remote_number` — REST issue or PR number. Null until first
 *                       push. Indexed in a composite tuple with
 *                       (`remote_kind`, `remote_owner`, `remote_repo`)
 *                       so that reverse lookup from a webhook payload
 *                       that carries only owner/repo/number is O(log n).
 *   - `remote_url`    — canonical HTML URL; mirrored for the UI so it
 *                       does not have to reconstruct links from parts.
 *
 * 3-way merge bookkeeping:
 *   - `local_hash`    — sha256 (hex) of the current local SSOT
 *                       content at the last successful sync. Compared
 *                       against a freshly hashed file to decide
 *                       "dirty_local".
 *   - `remote_hash`   — sha256 (hex) of the last-observed remote
 *                       payload. Compared against the response body
 *                       of a conditional GET to decide "dirty_remote".
 *   - `base_hash`     — sha256 (hex) of the base snapshot committed
 *                       to `.vibomonitor/.sync/<id>.base.md` after
 *                       the last successful sync. Guards the merge
 *                       path against a corrupted or missing base
 *                       file (hash mismatch ⇒ force re-fetch).
 *   - `base_path`     — relative path, from the project root, to the
 *                       base snapshot file. Pinned here (rather than
 *                       derived) so the application layer is free to
 *                       rotate the storage convention later without
 *                       invalidating existing rows.
 *   - `etag`          — GitHub API ETag from the last response.
 *                       Replayed via `If-None-Match` on the next pull
 *                       to avoid burning rate-limit tokens on
 *                       unchanged issues.
 *   - `last_modified` — GitHub API Last-Modified value, same role.
 *
 * Sync lifecycle:
 *   - `status`        — coarse lifecycle key consumed by the UI and
 *                       the conflict-resolution agent. Canonical
 *                       values: `idle`, `dirty_local`, `dirty_remote`,
 *                       `conflict`, `syncing`, `error`. No CHECK
 *                       constraint — same rationale as other open
 *                       enum columns in this schema.
 *   - `direction`     — what operation is pending, when one is:
 *                       `push` | `pull` | `both`. Null while idle.
 *   - `conflict_id`   — opaque handle to the active conflict
 *                       resolution session (agent run id or future
 *                       `sync_conflicts` row). Null unless `status =
 *                       'conflict'`.
 *   - `last_error`    — most recent error message surfaced to the
 *                       user; cleared on successful sync.
 *   - `retry_count`   — monotonically increasing attempt counter for
 *                       the current failure streak; reset to 0 on
 *                       success.
 *
 * Timestamps (all ISO-8601 UTC strings):
 *   - `created_at` /
 *     `updated_at`     — owning-row lifecycle.
 *   - `last_pulled_at` — wall-clock time of the last successful pull.
 *   - `last_pushed_at` — wall-clock time of the last successful push.
 *   - `last_synced_at` — wall-clock time of the most recent sync in
 *                       either direction. Denormalised from the two
 *                       above so "show me everything that hasn't
 *                       synced in a week" stays a single-column scan.
 *
 * Uniqueness:
 *   - `uq_sync_state_entity` — exactly one sync row per domain entity.
 *     Inserts are upserts keyed on (`entity_type`, `entity_id`).
 *
 * Indexes:
 *   - `idx_sync_state_status`       — required by the AC. The push/
 *     pull controller and the UI filter by `status` constantly
 *     ("badge the sidebar with dirty/conflict counts", "list every
 *     conflict across the workspace").
 *   - `idx_sync_state_remote_id`    — required by the AC. GraphQL
 *     node id is the primary key on the GitHub side, so reverse
 *     lookup from a webhook or a GraphQL subscription hits this
 *     index directly.
 *   - `idx_sync_state_remote_lookup` — composite on (`remote_kind`,
 *     `remote_owner`, `remote_repo`, `remote_number`) for the REST
 *     webhook path that only provides the number.
 *   - `idx_sync_state_entity`        — composite on (`entity_type`,
 *     `entity_id`); complements the UNIQUE constraint for the forward
 *     lookup path ("given a kanban issue, find its sync row").
 *   - `idx_sync_state_tree_node_id`  — project-scoped rollups for the
 *     project header's sync badge and for the Daily Note's "what
 *     pulled / pushed today" aggregator.
 */

import type { Migration } from "../migrator";

export const migration0005: Migration = {
  id: 5,
  name: "add_sync_state",
  up: async (db) => {
    await db.exec(`
      CREATE TABLE IF NOT EXISTS sync_state (
        id              TEXT PRIMARY KEY,
        entity_type     TEXT NOT NULL,
        entity_id       TEXT NOT NULL,
        tree_node_id    TEXT,
        remote_kind     TEXT NOT NULL DEFAULT 'github_issue',
        remote_owner    TEXT,
        remote_repo     TEXT,
        remote_id       TEXT,
        remote_number   INTEGER,
        remote_url      TEXT,
        local_hash      TEXT,
        remote_hash     TEXT,
        base_hash       TEXT,
        base_path       TEXT,
        etag            TEXT,
        last_modified   TEXT,
        status          TEXT NOT NULL DEFAULT 'idle',
        direction       TEXT,
        conflict_id     TEXT,
        last_error      TEXT,
        retry_count     INTEGER NOT NULL DEFAULT 0,
        created_at      TEXT NOT NULL,
        updated_at      TEXT NOT NULL,
        last_pulled_at  TEXT,
        last_pushed_at  TEXT,
        last_synced_at  TEXT,
        CONSTRAINT uq_sync_state_entity UNIQUE (entity_type, entity_id),
        FOREIGN KEY (tree_node_id) REFERENCES tree_nodes (id) ON DELETE CASCADE
      );
    `);
    await db.exec(
      `CREATE INDEX IF NOT EXISTS idx_sync_state_status ON sync_state (status);`
    );
    await db.exec(
      `CREATE INDEX IF NOT EXISTS idx_sync_state_remote_id ON sync_state (remote_id);`
    );
    await db.exec(
      `CREATE INDEX IF NOT EXISTS idx_sync_state_remote_lookup ON sync_state (remote_kind, remote_owner, remote_repo, remote_number);`
    );
    await db.exec(
      `CREATE INDEX IF NOT EXISTS idx_sync_state_entity ON sync_state (entity_type, entity_id);`
    );
    await db.exec(
      `CREATE INDEX IF NOT EXISTS idx_sync_state_tree_node_id ON sync_state (tree_node_id);`
    );
  },
  down: async (db) => {
    // Drop indexes first so partial-state reruns stay symmetric with
    // the `CREATE ... IF NOT EXISTS` guards in `up`. SQLite would
    // cascade index drops with the table, but being explicit keeps
    // the down path robust if the table was torn down manually.
    await db.exec(`DROP INDEX IF EXISTS idx_sync_state_tree_node_id;`);
    await db.exec(`DROP INDEX IF EXISTS idx_sync_state_entity;`);
    await db.exec(`DROP INDEX IF EXISTS idx_sync_state_remote_lookup;`);
    await db.exec(`DROP INDEX IF EXISTS idx_sync_state_remote_id;`);
    await db.exec(`DROP INDEX IF EXISTS idx_sync_state_status;`);
    await db.exec(`DROP TABLE IF EXISTS sync_state;`);
  },
};

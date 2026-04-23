/**
 * Migration 0006 — add `sync_base_snapshots`.
 *
 * The agent-driven 3-way merge pipeline persists per-entity base
 * snapshots on disk at `.vibomonitor/.sync/<entity_id>.base.md`. Those
 * files are the single source of truth for the last-known common
 * ancestor between local SSOT and remote GitHub state. This table is
 * the SQLite projection of those snapshots, written by the file-watcher
 * bridge so the UI, conflict resolver, and diagnostics layer can read
 * snapshot bodies without a filesystem round-trip.
 *
 * Keyed by `entity_id` (canonically a kanban-issue id in MVP). The
 * `entity_type` column mirrors the polymorphic discriminator on
 * `sync_state` so future entity kinds land without a schema rework.
 *
 * Shape:
 *   - `entity_id`    — TEXT PK. Matches the basename of the `.base.md`
 *                      file with the `.base.md` suffix stripped.
 *   - `entity_type`  — TEXT open string; defaults to `kanban_issue`.
 *   - `base_path`    — TEXT relative path (workspace-root relative) to
 *                      the snapshot file, duplicated from `sync_state`
 *                      for read convenience.
 *   - `content`      — TEXT canonicalized markdown body (LF endings +
 *                      trailing newline) matching the on-disk writer.
 *   - `content_hash` — TEXT sha256 hex digest of `content`.
 *   - `byte_size`    — INTEGER UTF-8 byte length of `content`. Defaults
 *                      to 0 for an empty snapshot.
 *   - `created_at` / `updated_at` — ISO-8601 UTC timestamps.
 *
 * Index:
 *   - `idx_sync_base_snapshots_entity_type` — rollup queries on the
 *     polymorphic discriminator.
 *
 * No foreign key: the table is deliberately decoupled from
 * `kanban_issues` / `tree_nodes` because base snapshots can outlive
 * their owning domain rows during the merge pipeline (e.g. a conflict
 * resolution that re-creates the issue from the snapshot).
 */

import type { Migration } from "../migrator";

export const migration0006: Migration = {
  id: 6,
  name: "add_sync_base_snapshots",
  up: async (db) => {
    await db.exec(`
      CREATE TABLE IF NOT EXISTS sync_base_snapshots (
        entity_id     TEXT PRIMARY KEY,
        entity_type   TEXT NOT NULL DEFAULT 'kanban_issue',
        base_path     TEXT NOT NULL,
        content       TEXT NOT NULL,
        content_hash  TEXT NOT NULL,
        byte_size     INTEGER NOT NULL DEFAULT 0,
        created_at    TEXT NOT NULL,
        updated_at    TEXT NOT NULL
      );
    `);
    await db.exec(
      `CREATE INDEX IF NOT EXISTS idx_sync_base_snapshots_entity_type ON sync_base_snapshots (entity_type);`
    );
  },
  down: async (db) => {
    // Drop the index explicitly before the table so partial-state reruns
    // stay symmetric with the `CREATE ... IF NOT EXISTS` guards above.
    await db.exec(`DROP INDEX IF EXISTS idx_sync_base_snapshots_entity_type;`);
    await db.exec(`DROP TABLE IF EXISTS sync_base_snapshots;`);
  },
};

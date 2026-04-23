/**
 * Migration 0008 — add `uq_sync_state_entity_id` and
 * `idx_sync_state_last_synced_at`.
 *
 * Fills in two indexes on `sync_state` that the original 0005 migration
 * left off and that the Seed acceptance criteria call out explicitly:
 *
 *   1. A `UNIQUE INDEX` on `entity_id` alone. Migration 0005 already
 *      ships a composite `UNIQUE (entity_type, entity_id)` constraint
 *      (`uq_sync_state_entity`), which is the right shape for the
 *      polymorphic pointer in principle — two entity kinds could in
 *      theory share an opaque id space without colliding. In practice
 *      Vibonitor mints every domain id (kanban issue, future tree-node
 *      sync row, future milestone export, …) from the same ULID
 *      generator, so collisions across kinds are impossible by
 *      construction. The Seed AC pins this fact down at the schema
 *      layer: there must be a single unique sync row per `entity_id`,
 *      regardless of `entity_type`. The new index is strictly tighter
 *      than the existing composite UNIQUE — every row that satisfies it
 *      also satisfies the older constraint — so the constraint stays in
 *      place as a defense-in-depth check and as the existing upsert
 *      target for `ON CONFLICT(entity_type, entity_id)` in the
 *      `sync_state` repository.
 *
 *   2. A non-unique `INDEX` on `last_synced_at`. The push/pull
 *      controllers and the Daily Note aggregator both ask "what synced
 *      today?" / "what hasn't synced in a week?" — both are range
 *      scans on the denormalised `last_synced_at` column, and both
 *      degrade linearly with `sync_state` row count without an index.
 *      The Seed AC requires the index so those queries stay O(log n).
 *
 * Both objects are additive; no existing data is rewritten. The
 * `IF NOT EXISTS` guard makes the forward path safe to re-run in
 * environments where the index was already hand-created during
 * development (mirroring the established pattern in 0007).
 *
 * Rollback drops just the two new indexes — the table itself, the
 * composite UNIQUE constraint, and every other index from 0005 stay
 * owned by their original migration and revert there.
 */

import type { Migration } from "../migrator";

export const migration0008: Migration = {
  id: 8,
  name: "add_sync_state_entity_id_unique_and_last_synced_index",
  up: async (db) => {
    await db.exec(
      `CREATE UNIQUE INDEX IF NOT EXISTS uq_sync_state_entity_id ON sync_state (entity_id);`
    );
    await db.exec(
      `CREATE INDEX IF NOT EXISTS idx_sync_state_last_synced_at ON sync_state (last_synced_at);`
    );
  },
  down: async (db) => {
    // Drop in reverse of creation order so partial-state reruns stay
    // symmetric with the `IF NOT EXISTS` guards above.
    await db.exec(`DROP INDEX IF EXISTS idx_sync_state_last_synced_at;`);
    await db.exec(`DROP INDEX IF EXISTS uq_sync_state_entity_id;`);
  },
};

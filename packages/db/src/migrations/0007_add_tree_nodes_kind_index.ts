/**
 * Migration 0007 — add `idx_tree_nodes_kind`.
 *
 * Fills in the node-type secondary index on `tree_nodes(kind)` that was
 * left off the original 0002 migration. The sidebar renders nodes by
 * parent/position for the collapsible hierarchy, but Vibonitor also
 * needs cheap lookups by node kind: the Cmd+K palette filters to
 * projects, the Daily Note aggregator walks every `daily_note` row, and
 * the kanban board needs the per-repo `project` set without a full
 * table scan. Without an index on `kind` each of those paths degrades
 * linearly with node count and pushes the 50k-node target out of reach.
 *
 * The `kind` column is Vibonitor's `node_type` discriminator — `folder`
 * | `project` | `file` | `daily_note` plus any future additions. No
 * CHECK constraint gates the domain so new kinds can ship without a
 * schema change.
 *
 * This migration is additive: no data is rewritten and the existing
 * `idx_tree_nodes_parent_id` / `idx_tree_nodes_path` indexes stay in
 * place. The `IF NOT EXISTS` guard makes reruns safe in environments
 * where the index was already hand-created during development.
 *
 * Rollback drops just the new index — the table itself is owned by
 * migration 0002 and reverts there.
 */

import type { Migration } from "../migrator";

export const migration0007: Migration = {
  id: 7,
  name: "add_tree_nodes_kind_index",
  up: async (db) => {
    await db.exec(
      `CREATE INDEX IF NOT EXISTS idx_tree_nodes_kind ON tree_nodes (kind);`
    );
  },
  down: async (db) => {
    await db.exec(`DROP INDEX IF EXISTS idx_tree_nodes_kind;`);
  },
};

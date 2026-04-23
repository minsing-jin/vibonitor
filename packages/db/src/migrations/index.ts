/**
 * Ordered registry of every schema migration.
 *
 * Add new migrations by:
 *   1. Creating `NNNN_short_name.ts` in this directory (see README.md).
 *   2. Importing it here.
 *   3. Appending the imported value to `migrations` — keep ascending id order.
 *
 * The array is intentionally `as const` so the runner can rely on a
 * stable, read-only sequence.
 */

import type { Migration } from "../migrator";
import { migration0001 } from "./0001_init";
import { migration0002 } from "./0002_add_tree_nodes";
import { migration0003 } from "./0003_add_kanban_issues";
import { migration0004 } from "./0004_add_terminal_sessions";
import { migration0005 } from "./0005_add_sync_state";
import { migration0006 } from "./0006_add_sync_base_snapshots";
import { migration0007 } from "./0007_add_tree_nodes_kind_index";
import { migration0008 } from "./0008_add_sync_state_entity_id_unique_and_last_synced_index";

export const migrations = [
  migration0001,
  migration0002,
  migration0003,
  migration0004,
  migration0005,
  migration0006,
  migration0007,
  migration0008,
] as const satisfies readonly Migration[];

export type { Migration };

/**
 * Wire-format types shared between the sync UI and the Next.js API.
 */

export type SyncRowState =
  | "idle"
  | "dirty_local"
  | "dirty_remote"
  | "conflict"
  | "syncing"
  | "error";

export interface SyncStatusRow {
  id: string;
  entity_type: string;
  entity_id: string;
  tree_node_id: string | null;
  remote_owner: string | null;
  remote_repo: string | null;
  remote_number: number | null;
  remote_url: string | null;
  state: SyncRowState;
  local_dirty: boolean;
  remote_dirty: boolean;
  title?: string | null;
  last_error?: string | null;
  last_pulled_at?: string | null;
  last_pushed_at?: string | null;
}

export interface SyncProposal {
  id: string;
  title: string;
  rationale: string;
  content: string;
}

export interface SyncConflict {
  entity_type: string;
  entity_id: string;
  title: string;
  local: string;
  remote: string;
  base: string;
  summary: string;
  proposals: SyncProposal[];
}

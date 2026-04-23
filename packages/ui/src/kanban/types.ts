/**
 * Kanban view-models.
 *
 * These mirror `KanbanIssue` from `@vibonitor/db` but drop the raw
 * JSON columns — the repository decodes them before handing rows to
 * the API route. Declared here so the UI package stays self-contained.
 */

export interface KanbanIssueView {
  id: string;
  tree_node_id: string;
  title: string;
  body: string;
  status: string;
  column_position: number;
  github_issue_number: number | null;
  github_node_id: string | null;
  github_state: string | null;
  labels: string[];
  milestone: string | null;
  assignees: string[];
  pr_links: string[];
  comments_count: number;
  created_at: string;
  updated_at: string;
  synced_at: string | null;
  /** Optional sync flag (e.g., "dirty_local" when a local write is pending push). */
  sync_status?: string | null;
}

/**
 * Optional explicit mapping from a kanban column to a GitHub issue
 * state + label. Kanban columns are a Vibonitor-local construct, but
 * GitHub only knows `open | closed` states — the label lets us project
 * finer-grained status (e.g. "in-progress", "blocked") onto the remote
 * issue without losing board fidelity. See gap #5.
 */
export interface KanbanColumnMapping {
  githubState: "open" | "closed";
  label?: string;
}

export interface KanbanColumnView {
  id: string;
  title: string;
  /** Optional badge color (hex or tailwind class). */
  accent?: string;
  issues: KanbanIssueView[];
  /** Optional GitHub state + label projection. */
  mapping?: KanbanColumnMapping;
}

/** Payload the host persists when a card is dropped onto a column. */
export interface KanbanMoveEvent {
  issueId: string;
  fromStatus: string;
  toStatus: string;
  /** Target order within the destination column. */
  newPosition: number;
  /**
   * Optional mapping hint derived from the destination column. The move
   * route will persist `github_state` + add the label to the issue when
   * this is present so the push path has a valid mapping.
   */
  mapping?: KanbanColumnMapping;
}

/**
 * Barrel export for the `repos/` layer.
 *
 * The repos under this directory are a second generation of repository
 * factories that follow the same pattern as `repositories/` but are
 * purpose-built for the four core tables that drive the Vibonitor UI
 * directly: the sidebar tree, the kanban board, terminal sessions, and
 * the bidirectional GitHub sync state tracker.
 *
 * Import from this barrel rather than from individual files so the
 * internal file layout can change without breaking consumers.
 */

export {
  createTreeNodeRepo,
  ReorderParentMismatchError,
  type CreateTreeNodeRepoOptions,
  type ReorderEntry,
  type TreeNodeRepo,
} from "./tree-node.repo";

export {
  createKanbanIssueRepo,
  EntityNotFoundError,
  type CreateKanbanIssueRepoOptions,
  type KanbanIssueRepo,
} from "./kanban-issue.repo";

export {
  createTerminalSessionRepo,
  OwnershipRuleError,
  type CreateTerminalSessionRepoOptions,
  type TerminalSessionRepo,
} from "./terminal-session.repo";

export {
  createSyncStateRepo,
  type CreateSyncStateRepoOptions,
  type SyncStateRepo,
} from "./sync-state.repo";

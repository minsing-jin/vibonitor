/**
 * Shared repository types.
 *
 * The repository layer sits directly on top of the SQLite schema
 * created by migrations 0001–0005. Every `*Row` interface mirrors the
 * on-disk column names exactly so callers can reason about raw SQL
 * results without a translation step. Decoded siblings preserve the
 * same shape, except for JSON-backed TEXT columns, which surface as
 * native TypeScript arrays / objects for repository consumers.
 *
 * Insert and update inputs intentionally stay close to the schema:
 * they accept the application-facing decoded values, they keep the
 * migration-era column names for timestamps, and they model nullable
 * columns as `T | null` where the table allows `NULL`.
 */

/**
 * Clock callback injected into repository factories.
 *
 * Repositories call the clock when they need an ISO-8601 UTC timestamp
 * for `created_at`, `updated_at`, or `last_active_at` and the caller
 * did not supply one explicitly.
 */
export type RepositoryClock = () => string;

/**
 * Standard pagination shape for repository `list*` methods.
 *
 * Both fields are optional. Repositories emit no `LIMIT` clause when
 * `limit` is omitted, and they only append `OFFSET` when the caller
 * supplies one.
 */
export interface RepositoryListOptions {
  /** Maximum number of rows to return. */
  limit?: number;
  /** Number of rows to skip before collecting results. */
  offset?: number;
}

/**
 * Raw `app_meta` row.
 *
 * The table is a tiny key/value store used for migration-time and
 * startup bookkeeping. There is no decoded sibling because the schema
 * has no JSON-backed columns here.
 */
export interface AppMetaRow {
  /** Primary key; stable application metadata key. */
  key: string;
  /** Stored value payload. */
  value: string;
  /** ISO-8601 UTC timestamp of the most recent write. */
  updated_at: string;
}

/** Decoded `app_meta` shape. Identical to the on-disk row. */
export type AppMeta = AppMetaRow;

/**
 * Raw `tree_nodes` row.
 *
 * The shape mirrors the sidebar index projection created in migration
 * 0002. There is no decoded sibling because every persisted column is
 * already scalar.
 */
export interface TreeNodeRow {
  /** Stable node identifier used across the data layer. */
  id: string;
  /** Parent tree node id, or `NULL` for root nodes. */
  parent_id: string | null;
  /** Open-ended node kind (`folder`, `project`, `file`, ...). */
  kind: string;
  /** Display label shown in the sidebar. */
  title: string;
  /** Materialized logical or on-disk path. */
  path: string;
  /** Sibling ordering key maintained by the application layer. */
  position: number;
  /** ISO-8601 UTC creation timestamp. */
  created_at: string;
  /** ISO-8601 UTC timestamp of the most recent write. */
  updated_at: string;
}

/** Decoded `tree_nodes` shape. Identical to the on-disk row. */
export type TreeNode = TreeNodeRow;

/**
 * Canonical `kind` value for project nodes.
 *
 * Centralized so that repositories, watchers, and tests reference the
 * same literal instead of re-declaring magic strings. The schema does
 * not enforce a `CHECK` constraint, so future kinds can join without a
 * migration; the literals here are the in-code source of truth for the
 * kinds the data layer treats as first-class entities today.
 */
export const PROJECT_NODE_KIND = "project" as const;
/** Canonical `kind` value for folder nodes. */
export const FOLDER_NODE_KIND = "folder" as const;
/** Canonical `kind` value for file nodes. */
export const FILE_NODE_KIND = "file" as const;

/** Type-level alias for the {@link PROJECT_NODE_KIND} literal. */
export type ProjectNodeKind = typeof PROJECT_NODE_KIND;
/** Type-level alias for the {@link FOLDER_NODE_KIND} literal. */
export type FolderNodeKind = typeof FOLDER_NODE_KIND;
/** Type-level alias for the {@link FILE_NODE_KIND} literal. */
export type FileNodeKind = typeof FILE_NODE_KIND;

/**
 * Raw `tree_nodes` row narrowed to project entries.
 *
 * Project rows are first-class in Vibonitor — they own kanban issues,
 * terminal sessions, manifest scope, and roadmap milestones — so the
 * repository layer surfaces them through a dedicated type even though
 * they share the underlying table with folder and file nodes.
 */
export interface ProjectRow extends TreeNodeRow {
  /** Discriminator pinned to the project kind literal. */
  kind: ProjectNodeKind;
}

/** Decoded project shape. Identical to the on-disk row. */
export type Project = ProjectRow;

/** Raw `tree_nodes` row narrowed to folder entries. */
export interface FolderRow extends TreeNodeRow {
  /** Discriminator pinned to the folder kind literal. */
  kind: FolderNodeKind;
}

/** Decoded folder shape. Identical to the on-disk row. */
export type Folder = FolderRow;

/** Raw `tree_nodes` row narrowed to file entries. */
export interface FileNodeRow extends TreeNodeRow {
  /** Discriminator pinned to the file kind literal. */
  kind: FileNodeKind;
}

/** Decoded file-node shape. Identical to the on-disk row. */
export type FileNode = FileNodeRow;

/**
 * Insert payload for a project node.
 *
 * Mirrors {@link TreeNodeInsertInput} minus the discriminator: the
 * repository pins `kind` to {@link PROJECT_NODE_KIND} for the caller.
 */
export interface ProjectInsertInput
  extends Omit<TreeNodeInsertInput, "kind"> {}

/** Patch payload for a project node. */
export interface ProjectUpdateInput
  extends Omit<TreeNodeUpdateInput, "kind"> {}

/** Insert payload for a folder node. */
export interface FolderInsertInput
  extends Omit<TreeNodeInsertInput, "kind"> {}

/** Patch payload for a folder node. */
export interface FolderUpdateInput
  extends Omit<TreeNodeUpdateInput, "kind"> {}

/** Insert payload for a file node. */
export interface FileNodeInsertInput
  extends Omit<TreeNodeInsertInput, "kind"> {}

/** Patch payload for a file node. */
export interface FileNodeUpdateInput
  extends Omit<TreeNodeUpdateInput, "kind"> {}

/**
 * Raw `kanban_issues` row.
 *
 * JSON-backed list columns remain encoded as TEXT here so direct SQL
 * consumers can inspect the exact stored representation.
 */
export interface KanbanIssueRow {
  /** Stable internal issue identifier. */
  id: string;
  /** Owning project node. */
  tree_node_id: string;
  /** Issue title mirrored from the SSOT markdown file. */
  title: string;
  /** Issue body mirrored from the SSOT markdown file. */
  body: string;
  /** Kanban column / status key. */
  status: string;
  /** Ordering within a single board column. */
  column_position: number;
  /** GitHub REST issue number, or `NULL` before first push. */
  github_issue_number: number | null;
  /** GitHub GraphQL node id, or `NULL` before first push. */
  github_node_id: string | null;
  /** GitHub lifecycle state (`open`, `closed`), or `NULL`. */
  github_state: string | null;
  /** JSON-encoded string array of label names. */
  labels_json: string;
  /** GitHub milestone title, or `NULL`. */
  milestone: string | null;
  /** JSON-encoded string array of assignee logins. */
  assignees_json: string;
  /** JSON-encoded string array of linked pull-request URLs. */
  pr_links_json: string;
  /** Cached comment count for list rendering. */
  comments_count: number;
  /** ISO-8601 UTC creation timestamp. */
  created_at: string;
  /** ISO-8601 UTC timestamp of the most recent local write. */
  updated_at: string;
  /** ISO-8601 UTC timestamp of the last successful sync, or `NULL`. */
  synced_at: string | null;
}

/**
 * Decoded `kanban_issues` shape.
 *
 * The repository layer decodes the three JSON-backed list columns into
 * native string arrays while preserving every other field verbatim.
 */
export type KanbanIssue = Omit<
  KanbanIssueRow,
  "labels_json" | "assignees_json" | "pr_links_json"
> & {
  /** Decoded label names. */
  labels: string[];
  /** Decoded assignee logins. */
  assignees: string[];
  /** Decoded linked pull-request URLs. */
  pr_links: string[];
};

/**
 * Raw `terminal_sessions` row.
 *
 * The environment snapshot and command history remain JSON-encoded
 * TEXT at rest.
 */
export interface TerminalSessionRow {
  /** Stable internal terminal-session identifier. */
  id: string;
  /** Owning project node, or `NULL` for card-owned sessions. */
  tree_node_id: string | null;
  /** Owning kanban card, or `NULL` for project-owned sessions. */
  kanban_issue_id: string | null;
  /** Display label shown in the terminals UI. */
  title: string;
  /** Shell binary path used to open the session. */
  shell: string;
  /** Absolute working directory captured at the last snapshot. */
  cwd: string;
  /** JSON-encoded environment map. */
  env_json: string;
  /** JSON-encoded command history. */
  command_history_json: string;
  /** Inline scrollback snapshot. */
  scrollback_buffer: string;
  /** Offset into the durable scrollback file. */
  scrollback_cursor: number;
  /** Lifecycle key (`active`, `suspended`, `exited`, ...). */
  status: string;
  /** Live process id, or `NULL` when the session is not running. */
  pid: number | null;
  /** Exit code, or `NULL` while the session is alive. */
  exit_code: number | null;
  /** ISO-8601 UTC creation timestamp. */
  created_at: string;
  /** ISO-8601 UTC timestamp of the most recent write. */
  updated_at: string;
  /** ISO-8601 UTC timestamp of the most recent input/output activity. */
  last_active_at: string;
}

/**
 * Decoded `terminal_sessions` shape.
 *
 * JSON-backed columns are surfaced as native structures so the rest of
 * the application never needs to manually `JSON.parse` repository
 * results.
 */
export type TerminalSession = Omit<
  TerminalSessionRow,
  "env_json" | "command_history_json"
> & {
  /** Decoded environment snapshot. */
  env: Record<string, string>;
  /** Decoded command history. */
  command_history: string[];
};

/**
 * Raw `sync_state` row.
 *
 * Migration 0005 stores only scalar columns, so the decoded shape is
 * identical to the raw row.
 */
export interface SyncStateRow {
  /** Stable internal sync-row identifier. */
  id: string;
  /** Polymorphic discriminator for the owning entity table. */
  entity_type: string;
  /** Owning entity id within the table selected by `entity_type`. */
  entity_id: string;
  /** Denormalized owning project node, or `NULL`. */
  tree_node_id: string | null;
  /** Remote entity kind. Defaults to `github_issue`. */
  remote_kind: string;
  /** Remote owner (GitHub org or user), or `NULL`. */
  remote_owner: string | null;
  /** Remote repository name, or `NULL`. */
  remote_repo: string | null;
  /** Remote GraphQL node id, or `NULL`. */
  remote_id: string | null;
  /** Remote REST issue/PR number, or `NULL`. */
  remote_number: number | null;
  /** Canonical remote HTML URL, or `NULL`. */
  remote_url: string | null;
  /** Last-known local content hash, or `NULL`. */
  local_hash: string | null;
  /** Last-known remote content hash, or `NULL`. */
  remote_hash: string | null;
  /** Base snapshot hash for 3-way merge, or `NULL`. */
  base_hash: string | null;
  /** Relative path to the base snapshot file, or `NULL`. */
  base_path: string | null;
  /** Last observed ETag, or `NULL`. */
  etag: string | null;
  /** Last observed Last-Modified header, or `NULL`. */
  last_modified: string | null;
  /** Sync lifecycle state. Defaults to `idle`. */
  status: string;
  /** Pending direction hint (`push`, `pull`, `both`), or `NULL`. */
  direction: string | null;
  /** Opaque conflict handle, or `NULL`. */
  conflict_id: string | null;
  /** Most recent surfaced error message, or `NULL`. */
  last_error: string | null;
  /** Retry counter for the current failure streak. */
  retry_count: number;
  /** ISO-8601 UTC creation timestamp. */
  created_at: string;
  /** ISO-8601 UTC timestamp of the most recent write. */
  updated_at: string;
  /** Timestamp of the last successful pull, or `NULL`. */
  last_pulled_at: string | null;
  /** Timestamp of the last successful push, or `NULL`. */
  last_pushed_at: string | null;
  /** Timestamp of the most recent successful sync, or `NULL`. */
  last_synced_at: string | null;
}

/** Decoded `sync_state` shape. Identical to the on-disk row. */
export type SyncState = SyncStateRow;

/** Insert payload for `app_meta`. */
export interface AppMetaInsertInput {
  /** Primary key. */
  key: string;
  /** Stored value payload. */
  value: string;
  /** Optional explicit timestamp; defaults to `now()`. */
  updated_at?: string;
}

/** Patch payload for `app_meta`. */
export interface AppMetaUpdateInput {
  /** Replacement value payload. */
  value?: string;
  /** Optional explicit timestamp; defaults to `now()` when patching. */
  updated_at?: string;
}

/** Insert payload for `tree_nodes`. */
export interface TreeNodeInsertInput {
  /** Stable node identifier. */
  id: string;
  /** Optional parent; defaults to `NULL` for root nodes. */
  parent_id?: string | null;
  /** Open-ended node kind. */
  kind: string;
  /** Sidebar display label. */
  title: string;
  /** Materialized path. */
  path: string;
  /** Sibling ordering key. */
  position: number;
  /** Optional explicit creation timestamp. */
  created_at?: string;
  /** Optional explicit update timestamp. */
  updated_at?: string;
}

/** Patch payload for `tree_nodes`. */
export interface TreeNodeUpdateInput {
  /** Replacement parent id, or `NULL` to move to the root. */
  parent_id?: string | null;
  /** Replacement node kind. */
  kind?: string;
  /** Replacement display label. */
  title?: string;
  /** Replacement materialized path. */
  path?: string;
  /** Replacement sibling ordering key. */
  position?: number;
  /** Optional explicit update timestamp. */
  updated_at?: string;
}

/** Insert payload for `kanban_issues`. */
export interface KanbanIssueInsertInput {
  /** Stable internal issue identifier. */
  id: string;
  /** Owning project node. */
  tree_node_id: string;
  /** Issue title. */
  title: string;
  /** Kanban column / status key. */
  status: string;
  /** Optional issue body; defaults to `""`. */
  body?: string;
  /** Optional in-column ordering; defaults to `0`. */
  column_position?: number;
  /** Optional GitHub REST issue number. */
  github_issue_number?: number | null;
  /** Optional GitHub GraphQL node id. */
  github_node_id?: string | null;
  /** Optional GitHub lifecycle state. */
  github_state?: string | null;
  /** Optional decoded label list; defaults to `[]`. */
  labels?: string[];
  /** Optional GitHub milestone title; defaults to `NULL`. */
  milestone?: string | null;
  /** Optional decoded assignee list; defaults to `[]`. */
  assignees?: string[];
  /** Optional decoded pull-request URL list; defaults to `[]`. */
  pr_links?: string[];
  /** Optional cached comment count; defaults to `0`. */
  comments_count?: number;
  /** Optional explicit creation timestamp. */
  created_at?: string;
  /** Optional explicit update timestamp. */
  updated_at?: string;
  /** Optional explicit sync timestamp. */
  synced_at?: string | null;
}

/** Patch payload for `kanban_issues`. */
export interface KanbanIssueUpdateInput {
  /** Replacement owning project node. */
  tree_node_id?: string;
  /** Replacement issue title. */
  title?: string;
  /** Replacement issue body. */
  body?: string;
  /** Replacement kanban column / status key. */
  status?: string;
  /** Replacement in-column ordering. */
  column_position?: number;
  /** Replacement GitHub REST issue number, or `NULL`. */
  github_issue_number?: number | null;
  /** Replacement GitHub GraphQL node id, or `NULL`. */
  github_node_id?: string | null;
  /** Replacement GitHub lifecycle state, or `NULL`. */
  github_state?: string | null;
  /** Replacement decoded label list. */
  labels?: string[];
  /** Replacement GitHub milestone title, or `NULL`. */
  milestone?: string | null;
  /** Replacement decoded assignee list. */
  assignees?: string[];
  /** Replacement decoded pull-request URL list. */
  pr_links?: string[];
  /** Replacement cached comment count. */
  comments_count?: number;
  /** Optional explicit update timestamp. */
  updated_at?: string;
  /** Optional explicit sync timestamp, or `NULL`. */
  synced_at?: string | null;
}

/** Insert payload for `terminal_sessions`. */
export interface TerminalSessionInsertInput {
  /** Stable internal session identifier. */
  id: string;
  /** Optional owning project node. At least one owner is required. */
  tree_node_id?: string | null;
  /** Optional owning kanban card. At least one owner is required. */
  kanban_issue_id?: string | null;
  /** Display label. */
  title: string;
  /** Shell binary path. */
  shell: string;
  /** Absolute working directory. */
  cwd: string;
  /** Optional decoded environment map; defaults to `{}`. */
  env?: Record<string, string>;
  /** Optional decoded command history; defaults to `[]`. */
  command_history?: string[];
  /** Optional scrollback preview; defaults to `""`. */
  scrollback_buffer?: string;
  /** Optional scrollback offset; defaults to `0`. */
  scrollback_cursor?: number;
  /** Session lifecycle key. */
  status: string;
  /** Optional live process id. */
  pid?: number | null;
  /** Optional exit code. */
  exit_code?: number | null;
  /** Optional explicit creation timestamp. */
  created_at?: string;
  /** Optional explicit update timestamp. */
  updated_at?: string;
  /** Optional explicit activity timestamp. */
  last_active_at?: string;
}

/** Patch payload for `terminal_sessions`. */
export interface TerminalSessionUpdateInput {
  /** Replacement owning project node, or `NULL`. */
  tree_node_id?: string | null;
  /** Replacement owning kanban card, or `NULL`. */
  kanban_issue_id?: string | null;
  /** Replacement display label. */
  title?: string;
  /** Replacement shell binary path. */
  shell?: string;
  /** Replacement working directory. */
  cwd?: string;
  /** Replacement decoded environment snapshot. */
  env?: Record<string, string>;
  /** Replacement decoded command history. */
  command_history?: string[];
  /** Replacement scrollback preview. */
  scrollback_buffer?: string;
  /** Replacement scrollback offset. */
  scrollback_cursor?: number;
  /** Replacement session lifecycle key. */
  status?: string;
  /** Replacement process id, or `NULL`. */
  pid?: number | null;
  /** Replacement exit code, or `NULL`. */
  exit_code?: number | null;
  /** Optional explicit update timestamp. */
  updated_at?: string;
  /** Optional explicit activity timestamp. */
  last_active_at?: string;
}

/** Insert payload for `sync_state`. */
export interface SyncStateInsertInput {
  /** Stable internal sync-row identifier. */
  id: string;
  /** Owning entity discriminator. */
  entity_type: string;
  /** Owning entity id. */
  entity_id: string;
  /** Optional owning project node. */
  tree_node_id?: string | null;
  /** Optional remote entity kind; defaults to `"github_issue"`. */
  remote_kind?: string;
  /** Optional remote owner. */
  remote_owner?: string | null;
  /** Optional remote repository name. */
  remote_repo?: string | null;
  /** Optional remote GraphQL node id. */
  remote_id?: string | null;
  /** Optional remote REST number. */
  remote_number?: number | null;
  /** Optional canonical remote URL. */
  remote_url?: string | null;
  /** Optional last-known local hash. */
  local_hash?: string | null;
  /** Optional last-known remote hash. */
  remote_hash?: string | null;
  /** Optional base snapshot hash. */
  base_hash?: string | null;
  /** Optional base snapshot path. */
  base_path?: string | null;
  /** Optional ETag cache entry. */
  etag?: string | null;
  /** Optional Last-Modified cache entry. */
  last_modified?: string | null;
  /** Optional lifecycle state; defaults to `"idle"`. */
  status?: string;
  /** Optional pending direction. */
  direction?: string | null;
  /** Optional conflict handle. */
  conflict_id?: string | null;
  /** Optional surfaced error message. */
  last_error?: string | null;
  /** Optional retry count; defaults to `0`. */
  retry_count?: number;
  /** Optional explicit creation timestamp. */
  created_at?: string;
  /** Optional explicit update timestamp. */
  updated_at?: string;
  /** Optional last pull timestamp. */
  last_pulled_at?: string | null;
  /** Optional last push timestamp. */
  last_pushed_at?: string | null;
  /** Optional last sync timestamp. */
  last_synced_at?: string | null;
}

/**
 * Decoded scope/roadmap milestone payload.
 *
 * Structurally compatible with `MilestoneSchema` from
 * `@vibonitor/core` so the manifest cache and the file-side parser
 * stay in lockstep without `@vibonitor/db` taking a runtime dependency
 * on `@vibonitor/core`.
 */
export interface ManifestMilestoneData {
  /** Stable identifier shared with the manifest.yml entry. */
  id: string;
  /** Display title shown in the scope/roadmap view. */
  title: string;
  /** Workflow state. */
  status: "todo" | "doing" | "done";
  /** Optional ISO-8601 due date. */
  due?: string;
  /** Optional free-form notes. */
  notes?: string;
}

/**
 * Decoded manifest payload mirrored from `.vibomonitor/manifest.yml`.
 *
 * The on-disk file remains the SSOT — this shape is the cached
 * projection that the SQLite-backed repository keeps in step with the
 * SSOT so UI surfaces (scope panel, roadmap view, sidebar badges) can
 * read scope/roadmap data without touching the filesystem on every
 * render.
 */
export interface ManifestData {
  /** Spec version. Pinned to `1` until a breaking schema change. */
  version: 1;
  /** North-star statement (one-line aspirational goal). */
  northStar: string;
  /** Operating principles for the project. */
  principles: string[];
  /** Currently-active focus statement. */
  currentFocus: string;
  /** Success metric used to evaluate progress. */
  successMetric: string;
  /** Roadmap milestones (local-only, not synced to GitHub). */
  milestones: ManifestMilestoneData[];
}

/**
 * Decoded manifest cache entry returned to repository callers.
 *
 * Each entry binds one manifest payload to its owning project tree
 * node. The repository is the only writer, so there is no separate
 * `*Row` shape — the on-disk encoding is an implementation detail.
 */
export interface ManifestEntry {
  /** Owning project tree-node id. */
  project_tree_node_id: string;
  /** Decoded manifest payload. */
  data: ManifestData;
  /** ISO-8601 UTC timestamp of the most recent cache write. */
  updated_at: string;
}

/** Insert payload for the manifest cache. */
export interface ManifestInsertInput {
  /** Owning project tree-node id. */
  project_tree_node_id: string;
  /** Manifest payload to persist. */
  data: ManifestData;
  /** Optional explicit timestamp; defaults to `now()`. */
  updated_at?: string;
}

/**
 * Patch payload for the manifest cache.
 *
 * The cache row is keyed by project — there is no field that varies
 * independently from `data`, so a partial update simply replaces the
 * stored payload (and optionally the timestamp).
 */
export interface ManifestUpdateInput {
  /** Replacement manifest payload. */
  data?: ManifestData;
  /** Optional explicit timestamp; defaults to `now()` when patching. */
  updated_at?: string;
}

/**
 * Decoded daily-note cache entry returned to repository callers.
 *
 * Daily notes are per-date, auto-aggregating markdown artefacts. The
 * on-disk SSOT for the current day is `.vibomonitor/today.md`; archived
 * days are persisted by the writer of that route. SQLite caches every
 * known day so UI surfaces (daily-note page, sidebar badges, Cmd+K)
 * can read the most recent body — and the optional AI briefing line —
 * without paying for a filesystem walk on every render.
 */
export interface DailyNoteEntry {
  /** ISO-8601 calendar date (YYYY-MM-DD) used as the primary key. */
  date: string;
  /** Markdown body persisted by the daily-note editor. */
  markdown: string;
  /** Optional 3-line AI briefing produced by `utils/summarize.ts`. */
  briefing: string | null;
  /** ISO-8601 UTC timestamp of the most recent cache write. */
  updated_at: string;
}

/** Insert payload for the daily-note cache. */
export interface DailyNoteInsertInput {
  /** Calendar date (YYYY-MM-DD). */
  date: string;
  /** Optional markdown body; defaults to `""`. */
  markdown?: string;
  /** Optional AI briefing; defaults to `null`. */
  briefing?: string | null;
  /** Optional explicit timestamp; defaults to `now()`. */
  updated_at?: string;
}

/**
 * Patch payload for the daily-note cache.
 *
 * Every field is optional — a pure timestamp refresh is a legal
 * no-content update used by watchers that only observe `mtime`
 * changes.
 */
export interface DailyNoteUpdateInput {
  /** Replacement markdown body. */
  markdown?: string;
  /** Replacement AI briefing, or `null` to clear. */
  briefing?: string | null;
  /** Optional explicit timestamp; defaults to `now()` when patching. */
  updated_at?: string;
}

/**
 * Decoded project-scope payload.
 *
 * Scope is the non-milestone portion of `.vibomonitor/manifest.yml`
 * — the north-star statement, operating principles, current focus,
 * and success metric that bind the project view together. The file
 * remains the SSOT; this shape is the cached projection that the
 * scope-editor UI reads from without touching disk on every render.
 */
export interface ProjectScopeData {
  /** Spec version. Pinned to `1` until a breaking schema change. */
  version: 1;
  /** North-star statement (one-line aspirational goal). */
  northStar: string;
  /** Operating principles for the project. */
  principles: string[];
  /** Currently-active focus statement. */
  currentFocus: string;
  /** Success metric used to evaluate progress. */
  successMetric: string;
}

/**
 * Decoded project-scope cache entry returned to repository callers.
 *
 * Each entry binds one scope payload to its owning project tree node.
 * Scope is local-only — it is NOT synced to GitHub (see `CLAUDE.md`).
 */
export interface ProjectScopeEntry {
  /** Owning project tree-node id. */
  project_tree_node_id: string;
  /** Decoded scope payload. */
  data: ProjectScopeData;
  /** ISO-8601 UTC timestamp of the most recent cache write. */
  updated_at: string;
}

/** Insert payload for the project-scope cache. */
export interface ProjectScopeInsertInput {
  /** Owning project tree-node id. */
  project_tree_node_id: string;
  /** Scope payload to persist. */
  data: ProjectScopeData;
  /** Optional explicit timestamp; defaults to `now()`. */
  updated_at?: string;
}

/**
 * Patch payload for the project-scope cache.
 *
 * The cache row is keyed by project; individual scope fields may be
 * patched independently. Omitted fields are preserved.
 */
export interface ProjectScopeUpdateInput {
  /** Replacement north-star statement. */
  northStar?: string;
  /** Replacement principles list. */
  principles?: string[];
  /** Replacement current-focus statement. */
  currentFocus?: string;
  /** Replacement success metric. */
  successMetric?: string;
  /** Optional explicit timestamp; defaults to `now()` when patching. */
  updated_at?: string;
}

/**
 * Decoded roadmap-milestone entry returned to repository callers.
 *
 * Roadmap milestones are first-class citizens of the project view —
 * structurally distinct from kanban issues and not flattened into
 * them. They live in `.vibomonitor/manifest.yml` (under the
 * `milestones[]` field) and are local-only: the per-issue milestone
 * label on a kanban card is a separate concept that DOES participate
 * in the GitHub sync.
 */
export interface RoadmapMilestone extends ManifestMilestoneData {
  /** Owning project tree-node id. */
  project_tree_node_id: string;
  /** ISO-8601 UTC timestamp of the most recent manifest write. */
  updated_at: string;
}

/** Insert payload for a roadmap milestone. */
export interface RoadmapMilestoneInsertInput {
  /** Owning project tree-node id. */
  project_tree_node_id: string;
  /** Stable milestone identifier. Must be unique within the project. */
  id: string;
  /** Display title. */
  title: string;
  /** Workflow state. */
  status: "todo" | "doing" | "done";
  /** Optional ISO-8601 due date. */
  due?: string;
  /** Optional free-form notes. */
  notes?: string;
  /** Optional explicit manifest timestamp; defaults to `now()`. */
  updated_at?: string;
}

/**
 * Patch payload for a roadmap milestone.
 *
 * Passing `null` for `due` or `notes` clears the respective field
 * from the manifest entry; omitting a field preserves the current
 * value.
 */
export interface RoadmapMilestoneUpdateInput {
  /** Replacement title. */
  title?: string;
  /** Replacement workflow state. */
  status?: "todo" | "doing" | "done";
  /** Replacement due date, or `null` to clear. */
  due?: string | null;
  /** Replacement notes, or `null` to clear. */
  notes?: string | null;
  /** Optional explicit manifest timestamp; defaults to `now()`. */
  updated_at?: string;
}

/**
 * Composite primary key for a roadmap milestone.
 *
 * Milestone ids are only unique within a project, so the repository
 * surface consumes a `{ project_tree_node_id, id }` pair for every
 * per-entity read/write.
 */
export interface RoadmapMilestoneKey {
  /** Owning project tree-node id. */
  project_tree_node_id: string;
  /** Milestone identifier. */
  id: string;
}

/** Patch payload for `sync_state`. */
export interface SyncStateUpdateInput {
  /** Replacement owning project node, or `NULL`. */
  tree_node_id?: string | null;
  /** Replacement remote entity kind. */
  remote_kind?: string;
  /** Replacement remote owner, or `NULL`. */
  remote_owner?: string | null;
  /** Replacement remote repository name, or `NULL`. */
  remote_repo?: string | null;
  /** Replacement remote GraphQL node id, or `NULL`. */
  remote_id?: string | null;
  /** Replacement remote REST number, or `NULL`. */
  remote_number?: number | null;
  /** Replacement canonical remote URL, or `NULL`. */
  remote_url?: string | null;
  /** Replacement last-known local hash, or `NULL`. */
  local_hash?: string | null;
  /** Replacement last-known remote hash, or `NULL`. */
  remote_hash?: string | null;
  /** Replacement base snapshot hash, or `NULL`. */
  base_hash?: string | null;
  /** Replacement base snapshot path, or `NULL`. */
  base_path?: string | null;
  /** Replacement ETag, or `NULL`. */
  etag?: string | null;
  /** Replacement Last-Modified value, or `NULL`. */
  last_modified?: string | null;
  /** Replacement lifecycle state. */
  status?: string;
  /** Replacement pending direction, or `NULL`. */
  direction?: string | null;
  /** Replacement conflict handle, or `NULL`. */
  conflict_id?: string | null;
  /** Replacement surfaced error message, or `NULL`. */
  last_error?: string | null;
  /** Replacement retry count. */
  retry_count?: number;
  /** Optional explicit update timestamp. */
  updated_at?: string;
  /** Replacement last pull timestamp, or `NULL`. */
  last_pulled_at?: string | null;
  /** Replacement last push timestamp, or `NULL`. */
  last_pushed_at?: string | null;
  /** Replacement last sync timestamp, or `NULL`. */
  last_synced_at?: string | null;
}

/**
 * Raw `sync_base_snapshots` row.
 *
 * Migration 0006 stores only scalar columns, so the decoded shape is
 * identical to the raw row.
 */
export interface SyncBaseSnapshotRow {
  /** Entity id — matches the `.base.md` basename (suffix stripped). */
  entity_id: string;
  /** Polymorphic discriminator; defaults to `kanban_issue`. */
  entity_type: string;
  /** Workspace-root relative path to the snapshot file. */
  base_path: string;
  /** Canonicalized markdown body of the snapshot. */
  content: string;
  /** sha256 hex digest of `content`. */
  content_hash: string;
  /** UTF-8 byte length of `content`. */
  byte_size: number;
  /** ISO-8601 UTC creation timestamp. */
  created_at: string;
  /** ISO-8601 UTC timestamp of the most recent write. */
  updated_at: string;
}

/** Decoded `sync_base_snapshots` shape. Identical to the on-disk row. */
export type SyncBaseSnapshot = SyncBaseSnapshotRow;

/** Insert payload for `sync_base_snapshots`. */
export interface SyncBaseSnapshotInsertInput {
  /** Entity id — matches the `.base.md` basename. */
  entity_id: string;
  /** Optional polymorphic discriminator; defaults to `kanban_issue`. */
  entity_type?: string;
  /** Workspace-root relative path to the snapshot file. */
  base_path: string;
  /** Snapshot body. Canonicalized by the repository before write. */
  content: string;
  /**
   * Optional pre-computed sha256 hex digest. When omitted, the
   * repository canonicalizes `content` and hashes it itself so
   * `sync_state.base_hash` comparisons stay consistent.
   */
  content_hash?: string;
  /**
   * Optional pre-computed UTF-8 byte length. When omitted, the
   * repository measures the canonicalized content.
   */
  byte_size?: number;
  /** Optional explicit creation timestamp. */
  created_at?: string;
  /** Optional explicit update timestamp. */
  updated_at?: string;
}

/**
 * Patch payload for `sync_base_snapshots`.
 *
 * Passing `content` automatically refreshes `content_hash` and
 * `byte_size` unless the caller also supplies overrides.
 */
export interface SyncBaseSnapshotUpdateInput {
  /** Replacement polymorphic discriminator. */
  entity_type?: string;
  /** Replacement workspace-root relative path. */
  base_path?: string;
  /** Replacement body; triggers hash + size refresh when provided. */
  content?: string;
  /** Override for the computed hash. */
  content_hash?: string;
  /** Override for the computed byte size. */
  byte_size?: number;
  /** Optional explicit update timestamp. */
  updated_at?: string;
}

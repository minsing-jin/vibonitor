import type { SqlDriver } from "../driver";
import {
  createAppMetaRepository,
  type AppMetaRepository,
} from "./app-meta.repository";
import {
  createDailyNoteRepository,
  type DailyNoteRepository,
} from "./daily-note.repository";
import {
  createFileNodeRepository,
  type FileNodeRepository,
} from "./file-node.repository";
import {
  createFolderRepository,
  type FolderRepository,
} from "./folder.repository";
import {
  createKanbanIssuesRepository,
  type KanbanIssuesRepository,
} from "./kanban-issues.repository";
import {
  createManifestRepository,
  type ManifestRepository,
} from "./manifest.repository";
import {
  createProjectRepository,
  type ProjectRepository,
} from "./project.repository";
import {
  createProjectScopeRepository,
  type ProjectScopeRepository,
} from "./project-scope.repository";
import {
  createRoadmapMilestoneRepository,
  type RoadmapMilestoneRepository,
} from "./roadmap-milestone.repository";
import {
  createSyncBaseSnapshotRepository,
  type SyncBaseSnapshotRepository,
} from "./sync-base-snapshot.repository";
import {
  createSyncStateRepository,
  type SyncStateRepository,
} from "./sync-state.repository";
import {
  createTerminalSessionsRepository,
  type TerminalSessionsRepository,
} from "./terminal-sessions.repository";
import {
  createTreeNodesRepository,
  type TreeNodesRepository,
} from "./tree-nodes.repository";
import type { RepositoryClock } from "./types";

export interface RepositoryRegistry {
  /** Shared SQL driver used by every repository in the registry. */
  readonly driver: SqlDriver;
  /** Key/value access to the `app_meta` table. */
  readonly appMeta: AppMetaRepository;
  /** Typed access to the `tree_nodes` table (any kind). */
  readonly treeNodes: TreeNodesRepository;
  /**
   * Typed access to project rows of `tree_nodes`.
   *
   * Reads and writes are scoped to `kind = 'project'`; the registry
   * ensures the same SQL driver and clock back this view as the rest
   * of the data layer so transactions stay coherent.
   */
  readonly projects: ProjectRepository;
  /** Typed access to folder rows of `tree_nodes`. */
  readonly folders: FolderRepository;
  /** Typed access to file rows of `tree_nodes`. */
  readonly fileNodes: FileNodeRepository;
  /**
   * Typed access to the manifest cache.
   *
   * Persists scope/roadmap snapshots in SQLite so UI surfaces avoid
   * a filesystem round-trip on every render. The on-disk file at
   * `.vibomonitor/manifest.yml` remains the SSOT.
   */
  readonly manifests: ManifestRepository;
  /**
   * Typed access to the scope portion of the manifest.
   *
   * Exposes focused CRUD over the north-star / principles / current-
   * focus / success-metric fields so the scope editor does not have
   * to reason about milestones on every write. Composes on top of
   * {@link ManifestRepository} using the same driver and clock.
   */
  readonly projectScope: ProjectScopeRepository;
  /**
   * Typed access to individual roadmap milestones.
   *
   * Exposes per-milestone CRUD over `manifest.milestones[]` so the
   * roadmap UI can add, edit, and delete milestones one at a time.
   * Local-only — milestones are NOT mirrored to GitHub.
   */
  readonly roadmapMilestones: RoadmapMilestoneRepository;
  /**
   * Typed access to the daily-note cache.
   *
   * Persists per-date markdown plus an optional AI briefing in
   * SQLite so UI surfaces can read without a filesystem round-trip.
   * The on-disk files under `.vibomonitor/` remain the SSOT.
   */
  readonly dailyNotes: DailyNoteRepository;
  /** Typed access to the `kanban_issues` table. */
  readonly kanbanIssues: KanbanIssuesRepository;
  /** Typed access to the `terminal_sessions` table. */
  readonly terminalSessions: TerminalSessionsRepository;
  /** Typed access to the `sync_state` table. */
  readonly syncState: SyncStateRepository;
  /**
   * Typed access to the `sync_base_snapshots` table.
   *
   * Mirrors `.vibomonitor/.sync/<entity_id>.base.md` files into SQLite
   * so the conflict resolver and UI can read last-known common-
   * ancestor bodies without a filesystem round-trip. The on-disk
   * files remain the SSOT — the file-watcher bridge keeps this
   * projection in lockstep on `create` / `modify` / `delete` events.
   */
  readonly syncBaseSnapshots: SyncBaseSnapshotRepository;
  /**
   * Execute `fn` inside an atomic transaction.
   *
   * Every repository in the callback shares the same driver instance,
   * so their statements automatically participate in the transaction.
   */
  transaction<T>(fn: (registry: RepositoryRegistry) => Promise<T>): Promise<T>;
  /** Clock shared by every repository in this registry. */
  readonly now: RepositoryClock;
}

export interface CreateRepositoryRegistryOptions {
  /** Defaults to `() => new Date().toISOString()`. */
  now?: RepositoryClock;
}

/** Create the unified typed repository registry for the data layer. */
export function createRepositoryRegistry(
  driver: SqlDriver,
  options: CreateRepositoryRegistryOptions = {}
): RepositoryRegistry {
  const now = options.now ?? (() => new Date().toISOString());

  const appMeta = createAppMetaRepository(driver, { now });
  const treeNodes = createTreeNodesRepository(driver, { now });
  const projects = createProjectRepository(driver, { now });
  const folders = createFolderRepository(driver, { now });
  const fileNodes = createFileNodeRepository(driver, { now });
  const manifests = createManifestRepository(driver, { now });
  // Scope and roadmap compose over the shared manifest repository so
  // they see every write the file-watcher bridge applies and so their
  // statements participate in the same transactions as the manifest.
  const projectScope = createProjectScopeRepository(driver, {
    now,
    manifests,
  });
  const roadmapMilestones = createRoadmapMilestoneRepository(driver, {
    now,
    manifests,
  });
  const dailyNotes = createDailyNoteRepository(driver, { now });
  const kanbanIssues = createKanbanIssuesRepository(driver, { now });
  const terminalSessions = createTerminalSessionsRepository(driver, { now });
  const syncState = createSyncStateRepository(driver, { now });
  const syncBaseSnapshots = createSyncBaseSnapshotRepository(driver, { now });

  const registry: RepositoryRegistry = {
    get driver() {
      return driver;
    },
    appMeta,
    treeNodes,
    projects,
    folders,
    fileNodes,
    manifests,
    projectScope,
    roadmapMilestones,
    dailyNotes,
    kanbanIssues,
    terminalSessions,
    syncState,
    syncBaseSnapshots,
    async transaction<T>(fn: (registry: RepositoryRegistry) => Promise<T>) {
      return driver.transaction(() => fn(registry));
    },
    now,
  };

  return registry;
}

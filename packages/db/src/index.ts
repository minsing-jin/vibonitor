/**
 * Public entry point for `@vibonitor/db`.
 *
 * Consumers import the `SqlDriver` interface, the migration runner,
 * the registered migrations, and the adapter factories from here so
 * they do not need to know the internal file layout.
 */

export type { SqlDriver, SqlRunResult } from "./driver";
export {
  migrateUp,
  migrateDown,
  migrationStatus,
  type Migration,
  type MigrationFn,
  type MigrationStatus,
  type MigrateUpOptions,
  type MigrateDownOptions,
  type MigrationStatusOptions,
} from "./migrator";
export {
  SCHEMA_MIGRATIONS_TABLE,
  SCHEMA_MIGRATIONS_DDL,
  ensureMigrationsTable,
  listAppliedMigrations,
  recordAppliedMigration,
  removeAppliedMigration,
  type AppliedMigrationRow,
} from "./schema-migrations";
export { migrations } from "./migrations";
export {
  discoverMigrations,
  discoverAndLoadMigrations,
  assertRegistryMatchesDiscovery,
  type DiscoveredMigration,
  type DiscoverMigrationsOptions,
} from "./migrations/discovery";
export {
  createBetterSqlite3Driver,
  type BetterSqlite3Database,
  type BetterSqlite3Statement,
} from "./adapters/better-sqlite3";
export {
  createMemoryDriver,
  type MemoryDriver,
  type MemoryDriverEvent,
} from "./adapters/memory";
export {
  openConnection,
  getDb,
  getDbHandle,
  closeDbHandle,
  peekDbHandle,
  resolveDbPath,
  DEFAULT_PRAGMAS,
  DEFAULT_DB_PATH,
  __resetConnectionCacheForTests,
  type DbHandle,
  type OpenConnectionOptions,
  type ConnectionLoader,
  type ConnectionLogger,
  type LoaderOptions,
  type PragmaValue,
} from "./connection";
export {
  runMigrationsOnStartup,
  type RunMigrationsOnStartupOptions,
  type StartupMigrationResult,
} from "./startup";
export * from "./repositories";
export {
  createTreeNodeRepo,
  createKanbanIssueRepo,
  createTerminalSessionRepo,
  createSyncStateRepo,
  ReorderParentMismatchError,
  type CreateTreeNodeRepoOptions,
  type CreateKanbanIssueRepoOptions,
  type CreateTerminalSessionRepoOptions,
  type CreateSyncStateRepoOptions,
  type ReorderEntry,
  type TreeNodeRepo,
  type KanbanIssueRepo,
  type TerminalSessionRepo,
  type SyncStateRepo,
} from "./repos";
export {
  createWatcherBridge,
  createParsedWatcherBridge,
  applyWatcherEventToRepositories,
  type DailyNoteDateResolver,
  type ParsedWatcherBridgeOptions,
  type ProjectIdResolver,
  type VibomonitorManifestPayload,
  type VibomonitorOtherPayload,
  type VibomonitorParsedPayload,
  type VibomonitorParsedWatchEvent,
  type VibomonitorParsedWatcherHandle,
  type VibomonitorRoadmapPayload,
  type VibomonitorSessionPayload,
  type VibomonitorSyncBasePayload,
  type VibomonitorTodayPayload,
  type VibomonitorWatchEvent,
  type VibomonitorWatchEventType,
  type VibomonitorWatchParseError,
  type VibomonitorWatcherHandle,
  type WatcherBridgeHandle,
  type WatcherBridgeOptions,
  type WatcherBridgeRepositories,
} from "./sync/watcher-bridge";
export {
  canonicalize,
  hashContent,
  baseSnapshotPath,
  readBaseSnapshot,
  writeBaseSnapshot,
  buildThreeWayTriple,
  buildThreeWayTripleFromDisk,
  summarizeDiff,
  type ThreeWayTriple,
  resolveConflictWithAgent,
  type AgentRequestBuilder,
  type AgentRunner,
  type AgentRequestPayload,
  type AgentCompletionResult,
  type ConflictResolverDeps,
  type ResolveConflictArgs,
  type ResolverProposal,
  type ResolverResult,
} from "./sync";

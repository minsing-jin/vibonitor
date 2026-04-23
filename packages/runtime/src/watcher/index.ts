/**
 * `@vibonitor/runtime/watcher` — parsed-payload `.vibomonitor/*` watcher.
 *
 * Consumers that only care about raw file-change signals should keep using
 * `@vibonitor/runtime/node/vibomonitor-watcher`. This barrel is the entry
 * point for consumers that want semantic, per-kind change events with
 * pre-parsed payloads (manifest, today, action items, challenges,
 * briefings, roadmap, sync base snapshots, terminal session files).
 */

export * from "./types";

export {
  classifyVibomonitorPath,
  extractSyncBaseEntityId,
  extractSessionIdFromRelPath,
} from "./classify";

export {
  parseMetafile,
  extractBriefingDate,
  ActionItemSchema,
  ChallengeSchema,
  RoadmapEntrySchema,
  RoadmapFileSchema,
  type ParseResult,
} from "./parsers";

export {
  createVibomonitorMetafileWatcher,
  type VibomonitorMetafileWatcherOptions,
  type VibomonitorMetafileWatcherHandle,
} from "./watcher";
export {
  handleUnlinkEvent,
  type UnlinkHandlerRepositories,
  type UnlinkHandlerOptions,
  type UnlinkProjectIdResolver,
  type UnlinkDailyNoteDateResolver,
} from "./unlink-handler";

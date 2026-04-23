/**
 * `watcher-bridge` — wire the `.vibomonitor/*` file watcher into the
 * SQLite repository layer.
 *
 * Contract:
 *   - The watcher emits logical `create` / `modify` / `delete` events
 *     for every file under `.vibomonitor/`. This module filters them
 *     down to the set we know how to index and updates the matching
 *     repository rows so the SQLite projection stays in lockstep with
 *     the file SSOT.
 *
 * Handled files (MVP):
 *   - `manifest.yml`        → upsert the parsed {@link ManifestData}
 *                             into the `manifests` cache (which feeds
 *                             both `projectScope` and
 *                             `roadmapMilestones` by composition), and
 *                             stamp the owning project node's
 *                             `updated_at` so sidebar/breadcrumb
 *                             surfaces key off the refresh. `delete`
 *                             events clear the cached manifest row.
 *   - `today.md`            → upsert an `app_meta` row recording the
 *                             last observed write timestamp. When the
 *                             event carries a parsed `today` payload
 *                             and a {@link DailyNoteRepository} is
 *                             wired, also upsert the markdown body
 *                             into the daily-note cache keyed by
 *                             date. `delete` events clear the cache
 *                             entry for the derived date. The file
 *                             stays the SSOT; the cache is an index
 *                             callers can read without a filesystem
 *                             round-trip.
 *   - `action-items.json`   → ditto (`app_meta` timestamp only).
 *   - `challenges.json`     → ditto.
 *
 * Everything else (briefings, swap files already filtered out by the
 * watcher, unknown extensions) is ignored. The goal is deliberate
 * scope — richer indexers (full-text search, structured todo rows)
 * can subscribe to the same watcher without this module growing.
 *
 * The module is Node-only; it runs in the long-lived daemon process
 * that hosts the watcher. It must never be pulled into a browser
 * bundle because the underlying watcher imports `chokidar` which
 * binds to native recursive FS APIs.
 */

import type {
  AppMetaRepository,
  DailyNoteRepository,
  ManifestRepository,
  SyncBaseSnapshotRepository,
  TerminalSessionsRepository,
  TreeNodesRepository,
} from "../repositories";
import type {
  ManifestData,
  TerminalSessionInsertInput,
  TerminalSessionUpdateInput,
} from "../repositories/types";

/**
 * Minimal structural types duplicated from `@vibonitor/runtime/node/
 * vibomonitor-watcher`. We keep the shape inline so `@vibonitor/db`
 * does not gain a runtime dep on the watcher package (avoids a
 * potential cycle when the watcher itself grows a DB-backed
 * consumer).
 */
export type VibomonitorWatchEventType = "create" | "modify" | "delete";

export interface VibomonitorWatchEvent {
  type: VibomonitorWatchEventType;
  absPath: string;
  relPath: string;
  basename: string;
}

export interface VibomonitorWatcherHandle {
  on(listener: (event: VibomonitorWatchEvent) => void): () => void;
}

/**
 * Parsed manifest payload attached to a watcher event when the host
 * is running the richer `createVibomonitorMetafileWatcher` (which
 * classifies + parses the file before dispatch). The structural shape
 * matches `@vibonitor/runtime/watcher/types#ManifestPayload` so the
 * runtime package can pipe its events straight into
 * {@link applyWatcherEventToRepositories} without a translation step.
 *
 * `@vibonitor/db` deliberately duplicates the shape inline so it can
 * consume parsed events without taking a runtime dep on the watcher
 * package (or on `js-yaml`).
 */
export interface VibomonitorManifestPayload {
  kind: "manifest";
  data: ManifestData;
}

/**
 * Parsed `today.md` payload, structurally compatible with
 * `@vibonitor/runtime/watcher/types#TodayPayload`. The markdown body is
 * the aggregated daily note; `frontmatter` carries any YAML header the
 * today.md editor may include (e.g. an explicit `date: YYYY-MM-DD`).
 */
export interface VibomonitorTodayPayload {
  kind: "today";
  markdown: string;
  frontmatter: Record<string, unknown> | null;
}

/**
 * Parsed `/.sync/<entity_id>.base.md` payload. Structurally compatible
 * with `@vibonitor/runtime/watcher/types#SyncBasePayload`.
 *
 * Every 3-way-merge base snapshot that lands on disk (the sync engine
 * writes them after a successful pull/push or a conflict resolution)
 * surfaces through the watcher with `kind: "sync_base"`, the base
 * basename stripped of `.base.md` as `entityId`, and the full markdown
 * body as `markdown`. The bridge projects this into the
 * `sync_base_snapshots` cache so the UI and conflict pipeline can read
 * the body without a filesystem round-trip.
 */
export interface VibomonitorSyncBasePayload {
  kind: "sync_base";
  /** Basename stripped of `.base.md`. */
  entityId: string;
  /** Canonical markdown body of the snapshot. */
  markdown: string;
}

/**
 * Parsed `roadmap.yml` payload. Structurally compatible with
 * `@vibonitor/runtime/watcher/types#RoadmapPayload`. The roadmap file
 * contains non-goal / deferred feature entries — local-only, never
 * mirrored to GitHub.
 *
 * Entries are loosely typed (`[k: string]: unknown` passthrough) so
 * newly-added fields (e.g. `rationale_for_deferral`, `estimated_complexity`)
 * surface without a schema bump on the bridge side.
 */
export interface VibomonitorRoadmapPayload {
  kind: "roadmap";
  version: number;
  entries: Array<{ id: string; title: string; [k: string]: unknown }>;
}

/**
 * Parsed `.sessions/<id>/*` payload. Structurally compatible with
 * `@vibonitor/runtime/watcher/types#SessionPayload`.
 *
 * The runtime watcher surfaces every file under `.vibomonitor/.sessions/`
 * with the owning session id extracted from the path. `raw` is the file
 * body — for `scrollback.raw` that is the serialized xterm buffer, for
 * `history.json` it is the JSON-encoded command-history array, and for
 * `meta.json` it is the JSON-encoded per-session metadata blob. The
 * bridge branches on basename below to decide how to interpret `raw`.
 *
 * Sessions are durability state (AC 5) — the SSOT is the files, so the
 * bridge mirrors file changes into the SQLite projection rather than the
 * other way around.
 */
export interface VibomonitorSessionPayload {
  kind: "session";
  /** First path segment under `.sessions/` — the session id. */
  sessionId: string;
  /** Raw file body exactly as the watcher read it. */
  raw: string;
}

/**
 * Structural "other-kind" payload shape. The bridge does not inspect
 * payloads it does not index; widening the event type to accept any
 * `{ kind: string }` lets callers forward the full richer-watcher
 * event union without needing a translation step. Only the
 * `kind: "manifest"` branch is acted on today.
 *
 * Intentionally shaped with only a `kind` discriminator so every
 * concrete payload in the runtime package (`TodayPayload`,
 * `ChallengesPayload`, …) structurally assigns into this type — a
 * stricter index signature would fight the runtime's narrow field
 * shapes without giving us anything we use.
 */
export interface VibomonitorOtherPayload {
  kind: string;
}

/**
 * Union of parsed payload shapes the bridge is willing to receive on
 * an event. Narrowed to {@link VibomonitorManifestPayload} before the
 * cache is touched; everything else is inspected only by its `kind`
 * discriminator.
 */
export type VibomonitorParsedPayload =
  | VibomonitorManifestPayload
  | VibomonitorTodayPayload
  | VibomonitorSessionPayload
  | VibomonitorSyncBasePayload
  | VibomonitorRoadmapPayload
  | VibomonitorOtherPayload;

/**
 * Parse error shape forwarded from the richer watcher. Mirrors the
 * runtime package's `VibomonitorMetafileParseError` structurally.
 */
export interface VibomonitorWatchParseError {
  message: string;
  cause?: unknown;
}

/**
 * Parsed-payload watcher event. Extends the raw event with the
 * classified kind + parsed payload so downstream code never re-reads
 * the file. `payload` is `null` for deletes, unreadable files, or
 * kinds this bridge does not index.
 */
export interface VibomonitorParsedWatchEvent extends VibomonitorWatchEvent {
  /** Parsed payload, or `null` when none is available. */
  payload: VibomonitorParsedPayload | null;
  /** `null` on success; populated when the runtime parser failed. */
  parseError: VibomonitorWatchParseError | null;
}

/** Subset of the richer watcher's handle consumed by this bridge. */
export interface VibomonitorParsedWatcherHandle {
  on(listener: (event: VibomonitorParsedWatchEvent) => void): () => void;
}

/**
 * Subset of the repository registry this bridge needs. Keeping the
 * surface minimal lets test harnesses stub only the repos they care
 * about.
 *
 * `manifests` is optional for backward compatibility: callers that
 * only want the legacy `app_meta`-timestamp stamping can omit it, and
 * callers that wire the scope/roadmap projection pass the repository
 * from the registry so manifest payloads are persisted transitively
 * (both `projectScope` and `roadmapMilestones` compose over
 * `manifests`, so a single upsert updates all three surfaces).
 */
export interface WatcherBridgeRepositories {
  appMeta: AppMetaRepository;
  treeNodes: TreeNodesRepository;
  /**
   * Manifest cache. When present, `manifest.yml` create/update events
   * that carry a parsed payload upsert the cached scope + roadmap
   * projection in SQLite; `delete` events clear it.
   */
  manifests?: ManifestRepository;
  /**
   * Daily-note cache. When present, `today.md` create/update events
   * that carry a parsed payload upsert the cached markdown body keyed
   * by date; `delete` events clear the row for the derived date.
   *
   * The date is resolved from (in order): an explicit caller-supplied
   * resolver, the optional `frontmatter.date` field on a parsed event,
   * or today's UTC calendar day derived from the bridge clock.
   *
   * Daily notes are local-only per `CLAUDE.md` — they are never
   * mirrored to GitHub, so this cache is the only projection consumers
   * read from outside the file SSOT.
   */
  dailyNotes?: DailyNoteRepository;
  /**
   * Sync-base-snapshot index. When present, create/update events for
   * `.vibomonitor/.sync/<entity_id>.base.md` upsert the cached snapshot
   * body (keyed by `entity_id` derived from the basename), and delete
   * events drop the row. The on-disk file remains the SSOT; this
   * projection backs fast conflict-resolution reads so the UI does not
   * re-read base files on every render.
   *
   * When omitted, sync-base events only stamp `app_meta` — matching the
   * behaviour for other handled kinds without their specific repo.
   */
  syncBaseSnapshots?: SyncBaseSnapshotRepository;
  /**
   * Terminal-session index. When present, events under
   * `.vibomonitor/.sessions/<id>/*` drive writes to the
   * `terminal_sessions` cache so session durability survives a process
   * restart (AC 5). The files on disk are the SSOT; this is the
   * projection that the sidebar / terminal list renders without a
   * filesystem walk.
   *
   * Supported basenames:
   *   - `scrollback.raw` — serialized xterm buffer.
   *   - `history.json`   — JSON array of commands.
   *   - `meta.json`      — optional per-session metadata blob (owner,
   *                        shell, cwd, …). When a `meta.json` event
   *                        arrives for an unknown session id AND the
   *                        payload carries an owner field
   *                        (`tree_node_id` or `kanban_issue_id`), the
   *                        bridge inserts a new row. Without owner
   *                        info the insert is skipped (the repository
   *                        enforces the ownership invariant).
   *
   * Any other basename under `.sessions/<id>/` is ignored.
   */
  terminalSessions?: TerminalSessionsRepository;
}

/**
 * Resolve the project tree-node id that owns the manifest file
 * emitting an event. Used to support multi-project workspaces where a
 * single watcher serves several projects.
 */
export type ProjectIdResolver = (
  event: VibomonitorWatchEvent
) => string | null | undefined;

/**
 * Resolve the calendar date (`YYYY-MM-DD`) a `today.md` event should
 * be persisted under. Takes precedence over both the parsed
 * frontmatter and the clock-derived fallback. Returning `null` /
 * `undefined` falls back to the next resolution step.
 */
export type DailyNoteDateResolver = (
  event: VibomonitorWatchEvent | VibomonitorParsedWatchEvent
) => string | null | undefined;

export interface WatcherBridgeOptions {
  watcher: VibomonitorWatcherHandle;
  repositories: WatcherBridgeRepositories;
  /**
   * Project id / tree-node id owning the workspace root — the
   * `manifest.yml` update path stamps this node's `updated_at` and
   * keys manifest cache writes by this id. When absent the manifest
   * handler becomes a no-op for both the tree-node stamp and the
   * cache write so a brand-new workspace without seeded tree rows
   * does not throw.
   */
  projectTreeNodeId?: string;
  /**
   * Optional multi-project resolver. When provided, it takes
   * precedence over {@link projectTreeNodeId}. Returning `null` /
   * `undefined` signals the event does not map to a project this
   * bridge knows about and the manifest handler stays a no-op.
   */
  resolveProjectId?: ProjectIdResolver;
  /**
   * Optional resolver for the date a `today.md` event should be
   * persisted under. Overrides both the parsed frontmatter and the
   * clock-derived fallback. Returning `null` / `undefined` defers to
   * the next resolution step.
   */
  resolveDailyNoteDate?: DailyNoteDateResolver;
  /**
   * Optional clock used to derive today's date for `today.md` events
   * when neither the resolver nor the frontmatter supplied one.
   * Defaults to `() => new Date()`. Exposed primarily for tests so
   * they can make the midnight boundary deterministic.
   */
  now?: () => Date;
  /**
   * Optional logger — defaults to a silent no-op so the bridge is safe
   * to install in production without stderr noise.
   */
  logger?: (message: string, detail?: unknown) => void;
}

export interface ParsedWatcherBridgeOptions
  extends Omit<WatcherBridgeOptions, "watcher"> {
  watcher: VibomonitorParsedWatcherHandle;
}

export interface WatcherBridgeHandle {
  /** Unsubscribe the bridge from the watcher without closing it. */
  dispose(): void;
}

/** Filenames we sync to SQLite. Anything else is ignored. */
const HANDLED_BASENAMES = new Set([
  "manifest.yml",
  "today.md",
  "action-items.json",
  "challenges.json",
  "roadmap.yml",
]);

/** POSIX prefix (relative to `.vibomonitor/`) for terminal-session state. */
const SESSIONS_REL_PREFIX = "/.sessions/";

/** POSIX prefix (relative to `.vibomonitor/`) for 3-way-merge base snapshots. */
const SYNC_REL_PREFIX = "/.sync/";

/** Regex matching the `<entity_id>.base.md` convention used by the sync engine. */
const SYNC_BASE_BASENAME_RE = /\.base\.md$/i;

/**
 * `app_meta` key under which the serialised roadmap entries are cached.
 * Consumers can read this key for fast access without a filesystem
 * round-trip; the on-disk `roadmap.yml` remains the SSOT.
 */
const ROADMAP_ENTRIES_META_KEY = "watcher:roadmap.yml:entries";

/** Session file basenames the bridge knows how to project into SQLite. */
const HANDLED_SESSION_BASENAMES = new Set([
  "scrollback.raw",
  "history.json",
  "meta.json",
]);

/**
 * Translate a watcher basename + event type into the `app_meta` key
 * used as the canonical "last seen" timestamp slot for that file.
 *
 * We prefix every key with `watcher:` so diagnostics can see at a
 * glance which rows are owned by this bridge. Future indexers can
 * use a different prefix without colliding.
 */
function appMetaKeyForBasename(basename: string): string {
  return `watcher:${basename}`;
}

/**
 * `app_meta` key for session-file events. Includes the session id so
 * per-session stamps don't collide across the shared basename set
 * (every session has its own `scrollback.raw`).
 */
function appMetaKeyForSessionFile(
  basename: string,
  sessionId: string | null
): string {
  if (!sessionId) {
    return `watcher:.sessions/${basename}`;
  }
  return `watcher:.sessions/${sessionId}/${basename}`;
}

/**
 * `app_meta` key for sync-base snapshot events. Keyed by entity id so
 * each snapshot's last-seen timestamp stays independently addressable.
 */
function appMetaKeyForSyncBase(
  basename: string,
  entityId: string | null
): string {
  if (!entityId) {
    return `watcher:.sync/${basename}`;
  }
  return `watcher:.sync/${entityId}.base.md`;
}

/**
 * Derive the entity id from a `/.sync/<entity_id>.base.md` relative
 * path. Returns `null` when the basename does not carry the canonical
 * `.base.md` suffix — the bridge treats those as ignorable metadata
 * files that happen to live alongside the snapshots (e.g. `.keep` or a
 * transient editor swap file that slipped past the raw watcher's
 * filter).
 */
function extractSyncBaseEntityIdFromBasename(
  basename: string
): string | null {
  if (!SYNC_BASE_BASENAME_RE.test(basename)) return null;
  const stripped = basename.replace(SYNC_BASE_BASENAME_RE, "");
  return stripped.length > 0 ? stripped : null;
}

/**
 * Fallback entity-id extractor used when the parsed payload already
 * carries one. The parsed watcher sets `payload.entityId` on sync_base
 * events; when it is missing or blank we fall back to the basename.
 */
function extractSyncBaseEntityIdFromPayload(
  event: VibomonitorWatchEvent | VibomonitorParsedWatchEvent
): string | null {
  if (!isParsedEvent(event)) return null;
  const payload = event.payload;
  if (!payload || payload.kind !== "sync_base") return null;
  const candidate = (payload as { entityId?: unknown }).entityId;
  return typeof candidate === "string" && candidate.length > 0
    ? candidate
    : null;
}

/**
 * Pull the session id out of a `/.sessions/<id>/...` relative path.
 * Returns `null` when the path is missing the id segment (e.g. an
 * event for the `.sessions/` directory itself, which the bridge
 * ignores anyway).
 */
function extractSessionIdFromRelPath(relPath: string): string | null {
  if (!relPath.startsWith(SESSIONS_REL_PREFIX)) return null;
  const rest = relPath.slice(SESSIONS_REL_PREFIX.length);
  if (!rest) return null;
  const slashIdx = rest.indexOf("/");
  const segment = slashIdx === -1 ? rest : rest.slice(0, slashIdx);
  return segment.length > 0 ? segment : null;
}

/**
 * Apply one watcher event to the SQLite projection.
 *
 * The function is exported so the startup hook and tests can invoke
 * it directly without going through the chokidar event loop.
 *
 * Accepts either a raw watcher event or a parsed-payload event. When
 * a parsed manifest payload is provided on a `manifest.yml`
 * create/modify, the bridge upserts the cached manifest row (feeding
 * scope + roadmap by composition). Without a payload, only the
 * `app_meta` timestamp and tree-node stamp paths run — preserving the
 * legacy raw-watcher behaviour.
 */
export async function applyWatcherEventToRepositories(
  event: VibomonitorWatchEvent | VibomonitorParsedWatchEvent,
  repositories: WatcherBridgeRepositories,
  options: {
    projectTreeNodeId?: string;
    resolveProjectId?: ProjectIdResolver;
    resolveDailyNoteDate?: DailyNoteDateResolver;
    now?: () => Date;
    logger?: WatcherBridgeOptions["logger"];
  } = {}
): Promise<void> {
  const basename = event.basename;
  const isFlatMetafile = HANDLED_BASENAMES.has(basename);
  const isSessionFile =
    event.relPath.startsWith(SESSIONS_REL_PREFIX) &&
    HANDLED_SESSION_BASENAMES.has(basename);
  const isSyncBaseFile =
    event.relPath.startsWith(SYNC_REL_PREFIX) &&
    SYNC_BASE_BASENAME_RE.test(basename);

  if (!isFlatMetafile && !isSessionFile && !isSyncBaseFile) return;

  const logger = options.logger;
  const {
    appMeta,
    treeNodes,
    manifests,
    dailyNotes,
    syncBaseSnapshots,
    terminalSessions,
  } = repositories;
  const clock = options.now ?? (() => new Date());
  const stamp = clock().toISOString();
  const payload = JSON.stringify({
    event: event.type,
    relPath: event.relPath,
    basename,
    at: stamp,
  });

  try {
    // Every handled file writes a timestamp row so downstream surfaces
    // (UI "last-changed" badges, sync engine heuristics) can cheaply
    // read the latest observation. Session files key by session id so
    // per-session stamps don't collide; flat metafiles key by basename
    // for back-compat. `set()` is the native upsert path and avoids
    // the find/insert race a naive check-then-insert sequence would
    // have.
    const sessionIdFromPath = isSessionFile
      ? extractSessionIdFromRelPath(event.relPath)
      : null;
    const entityIdFromBasename = isSyncBaseFile
      ? extractSyncBaseEntityIdFromBasename(basename)
      : null;
    const metaKey = isSessionFile
      ? appMetaKeyForSessionFile(basename, sessionIdFromPath)
      : isSyncBaseFile
        ? appMetaKeyForSyncBase(basename, entityIdFromBasename)
        : appMetaKeyForBasename(basename);
    await appMeta.set(metaKey, payload, stamp);

    // `manifest.yml` events drive the project / scope / roadmap
    // projection. Project id resolution prefers the optional
    // multi-project resolver so future iterations can fan one bridge
    // out across a workspace with nested projects.
    if (basename === "manifest.yml") {
      const projectId =
        options.resolveProjectId?.(event) ?? options.projectTreeNodeId ?? null;

      if (projectId) {
        // Sidebar / breadcrumb surfaces key on `tree_nodes.updated_at`;
        // keep stamping it for every create/modify/delete so cache
        // invalidation stays deterministic.
        try {
          await treeNodes.update(projectId, { updated_at: stamp });
        } catch (err) {
          logger?.(
            `[watcher-bridge] tree_nodes.update failed for ${projectId}`,
            err
          );
        }

        // Scope + roadmap are both thin views over the `manifests`
        // cache (see `project-scope.repository.ts` /
        // `roadmap-milestone.repository.ts`). One upsert on
        // `manifests` transitively keeps both projections in step.
        if (manifests) {
          try {
            if (event.type === "delete") {
              await manifests.delete(projectId);
            } else if (isParsedEvent(event)) {
              const manifestPayload = extractManifestPayload(event.payload);
              if (manifestPayload) {
                await manifests.upsert({
                  project_tree_node_id: projectId,
                  data: manifestPayload.data,
                  updated_at: stamp,
                });
              } else if (event.parseError) {
                logger?.(
                  `[watcher-bridge] skipped manifest upsert for ${projectId} due to parse error`,
                  event.parseError
                );
              }
            }
            // Raw-event create/modify without a parsed payload: fall
            // through without touching the cache. The caller is
            // responsible for wiring the parsed watcher when scope /
            // roadmap mirroring is required.
          } catch (err) {
            logger?.(
              `[watcher-bridge] manifests write failed for ${projectId}`,
              err
            );
          }
        }
      }
    }

    // `today.md` events drive the daily-note cache projection. The
    // markdown file under `.vibomonitor/today.md` is the SSOT; this
    // branch keeps SQLite aligned so UI surfaces (daily-note page,
    // Cmd+K recent-notes, sidebar badges) can read without a fs walk.
    if (basename === "today.md" && dailyNotes) {
      try {
        const date = resolveDailyNoteDate(event, {
          resolver: options.resolveDailyNoteDate,
          clock,
        });
        if (!date) {
          logger?.(
            `[watcher-bridge] skipped today.md ${event.type} — could not resolve date`,
            { relPath: event.relPath }
          );
        } else if (event.type === "delete") {
          await dailyNotes.delete(date);
        } else if (isParsedEvent(event)) {
          const todayPayload = extractTodayPayload(event.payload);
          if (todayPayload) {
            // Use `update()` instead of `upsert()` so an existing
            // briefing line (produced by a separate AI path) is not
            // silently clobbered every time the markdown body changes.
            // `update()` seeds a fresh entry when none exists, giving
            // us the same write-or-update semantics an upsert would.
            await dailyNotes.update(date, {
              markdown: todayPayload.markdown,
              updated_at: stamp,
            });
          } else if (event.parseError) {
            logger?.(
              `[watcher-bridge] skipped daily_note upsert for ${date} due to parse error`,
              event.parseError
            );
          }
        }
        // Raw-event create/modify without a parsed payload: fall
        // through without touching the cache — we already recorded
        // the `app_meta` timestamp above so "last seen" surfaces stay
        // accurate, and the parsed watcher is the supported path for
        // markdown mirroring.
      } catch (err) {
        logger?.(
          `[watcher-bridge] daily_notes write failed for today.md`,
          err
        );
      }
    }

    // `roadmap.yml` events update the non-goal / deferred-feature cache.
    // The file is local-only (never mirrored to GitHub per CLAUDE.md) and
    // contains the project's roadmap of explicitly-tracked items. Parsed
    // `RoadmapPayload` entries are serialised into `app_meta` under a
    // well-known key so the scope/roadmap view can read them without a
    // filesystem round-trip. The on-disk file remains the SSOT.
    if (basename === "roadmap.yml") {
      try {
        if (event.type === "delete") {
          await appMeta.delete(ROADMAP_ENTRIES_META_KEY);
        } else if (isParsedEvent(event)) {
          const roadmapPayload = extractRoadmapPayload(event.payload);
          if (roadmapPayload) {
            await appMeta.set(
              ROADMAP_ENTRIES_META_KEY,
              JSON.stringify({
                version: roadmapPayload.version,
                entries: roadmapPayload.entries,
              }),
              stamp
            );
          } else if (event.parseError) {
            logger?.(
              `[watcher-bridge] skipped roadmap.yml entries cache due to parse error`,
              event.parseError
            );
          }
        }
        // Raw-event create/modify without a parsed payload: fall through;
        // only the `app_meta` timestamp stamp above runs. The parsed
        // watcher is the supported path for entries mirroring.
      } catch (err) {
        logger?.(`[watcher-bridge] roadmap.yml entries cache write failed`, err);
      }
    }

    // `.sync/<entity_id>.base.md` events drive the base-snapshot
    // index. The on-disk snapshot is the SSOT for 3-way merge
    // (resolver + conflict pipeline both re-read it when a resolve
    // lands), and this projection keeps a cached body so the UI and
    // resolver agents can read without a filesystem round-trip.
    // `create`/`modify` events with a parsed payload upsert the
    // snapshot row keyed by entity id; `delete` events drop the row.
    // Raw events (no parsed payload) only get the `app_meta` stamp
    // above — the parsed watcher is the supported path for mirroring
    // the markdown body.
    if (isSyncBaseFile && syncBaseSnapshots) {
      const entityId =
        entityIdFromBasename ?? extractSyncBaseEntityIdFromPayload(event);
      if (!entityId) {
        logger?.(
          `[watcher-bridge] skipped .sync/ ${event.type} — could not resolve entity id`,
          { relPath: event.relPath, basename }
        );
      } else {
        try {
          if (event.type === "delete") {
            const removed = await syncBaseSnapshots.delete(entityId);
            if (!removed) {
              logger?.(
                `[watcher-bridge] sync_base_snapshots.delete(${entityId}) — row absent (already gone)`
              );
            }
          } else if (isParsedEvent(event)) {
            const markdown = extractSyncBaseMarkdown(event.payload);
            if (markdown !== null) {
              await syncBaseSnapshots.upsert({
                entity_id: entityId,
                base_path: toBasePath(event.relPath),
                content: markdown,
                updated_at: stamp,
              });
            } else if (event.parseError) {
              logger?.(
                `[watcher-bridge] skipped sync_base upsert for ${entityId} due to parse error`,
                event.parseError
              );
            }
            // Parsed event without a usable markdown body and no parse
            // error: fall through without touching the cache. The
            // `app_meta` stamp above keeps "last seen" surfaces
            // accurate, and the SSOT file remains authoritative.
          }
          // Raw-event create/modify without a parsed payload: fall
          // through; the parsed watcher is the supported path for
          // mirroring snapshot bodies.
        } catch (err) {
          logger?.(
            `[watcher-bridge] sync_base_snapshots write failed for ${entityId}`,
            err
          );
        }
      }
    }

    // `.sessions/<id>/*` events drive the terminal-session index. The
    // scrollback + history files on disk are the SSOT for
    // vibocoding durability (AC 5); this branch projects their changes
    // into `terminal_sessions` so the sidebar / list surfaces and the
    // rehydrate path on startup see an accurate row without walking
    // the filesystem.
    if (isSessionFile && terminalSessions) {
      const sessionId =
        sessionIdFromPath ?? extractSessionIdFromPayload(event);
      if (!sessionId) {
        logger?.(
          `[watcher-bridge] skipped .sessions/ ${event.type} — could not resolve session id`,
          { relPath: event.relPath, basename }
        );
      } else {
        try {
          await applySessionEvent({
            event,
            basename,
            sessionId,
            stamp,
            terminalSessions,
            logger,
          });
        } catch (err) {
          logger?.(
            `[watcher-bridge] terminal_sessions write failed for ${sessionId}/${basename}`,
            err
          );
        }
      }
    }
  } catch (err) {
    logger?.(`[watcher-bridge] failed applying event for ${basename}`, err);
  }
}

/**
 * Apply one `.sessions/<id>/<file>` event to the terminal-session
 * index. Kept as a helper so the main dispatcher stays legible —
 * session handling has three basename branches and all three benefit
 * from the shared `sessionExists` / `ownership` preamble.
 */
async function applySessionEvent(args: {
  event: VibomonitorWatchEvent | VibomonitorParsedWatchEvent;
  basename: string;
  sessionId: string;
  stamp: string;
  terminalSessions: TerminalSessionsRepository;
  logger?: WatcherBridgeOptions["logger"];
}): Promise<void> {
  const { event, basename, sessionId, stamp, terminalSessions, logger } = args;

  if (event.type === "delete") {
    // Only `scrollback.raw` and `meta.json` deletes represent "session
    // went away" — history.json can be rotated independently without
    // implying the session itself is gone (e.g. user clears their
    // shell history but keeps the terminal open).
    if (basename === "scrollback.raw" || basename === "meta.json") {
      const removed = await terminalSessions.delete(sessionId);
      if (!removed) {
        logger?.(
          `[watcher-bridge] terminal_sessions delete(${sessionId}) — row absent (already gone)`
        );
      }
    }
    return;
  }

  const raw = isParsedEvent(event)
    ? extractSessionRawPayload(event.payload)
    : null;

  switch (basename) {
    case "scrollback.raw": {
      if (raw == null) {
        // Raw-event (no parsed payload) create/modify: we only have
        // the `app_meta` stamp. Without the file contents we cannot
        // project the scrollback; the parsed watcher is the supported
        // path for this branch.
        return;
      }
      const existing = await terminalSessions.findById(sessionId);
      if (!existing) {
        logger?.(
          `[watcher-bridge] scrollback.raw arrived for unknown session ${sessionId} — skipping projection (owner unknown)`
        );
        return;
      }
      await terminalSessions.update(sessionId, {
        scrollback_buffer: raw,
        scrollback_cursor: Buffer.byteLength(raw, "utf8"),
        updated_at: stamp,
        last_active_at: stamp,
      } satisfies TerminalSessionUpdateInput);
      return;
    }

    case "history.json": {
      if (raw == null) return;
      const history = parseHistoryJson(raw);
      if (!history) {
        logger?.(
          `[watcher-bridge] history.json for ${sessionId} is not a string array — ignoring`
        );
        return;
      }
      const existing = await terminalSessions.findById(sessionId);
      if (!existing) {
        logger?.(
          `[watcher-bridge] history.json arrived for unknown session ${sessionId} — skipping projection (owner unknown)`
        );
        return;
      }
      await terminalSessions.update(sessionId, {
        command_history: history,
        updated_at: stamp,
        last_active_at: stamp,
      } satisfies TerminalSessionUpdateInput);
      return;
    }

    case "meta.json": {
      if (raw == null) return;
      const parsed = parseSessionMeta(raw);
      if (!parsed) {
        logger?.(
          `[watcher-bridge] meta.json for ${sessionId} is not valid JSON or missing required fields — ignoring`
        );
        return;
      }
      const existing = await terminalSessions.findById(sessionId);
      if (existing) {
        const update = buildSessionUpdateFromMeta(parsed, stamp);
        await terminalSessions.update(sessionId, update);
        return;
      }
      // Row missing. Only insert when meta.json carries enough to
      // satisfy the repository's ownership invariant — otherwise the
      // insert would throw. When ownership cannot be resolved we skip
      // and log so diagnostics surface the skew rather than letting an
      // orphaned file quietly drift from the cache.
      const insert = buildSessionInsertFromMeta(sessionId, parsed, stamp);
      if (!insert) {
        logger?.(
          `[watcher-bridge] meta.json for ${sessionId} missing owner — cannot insert without tree_node_id or kanban_issue_id`
        );
        return;
      }
      await terminalSessions.insert(insert);
      return;
    }

    default:
      return;
  }
}

/**
 * Install the watcher → repository bridge. Returns a handle that lets
 * the caller detach the listener at shutdown. The watcher itself
 * remains owned by the caller.
 */
export function createWatcherBridge(
  options: WatcherBridgeOptions
): WatcherBridgeHandle {
  const {
    watcher,
    repositories,
    projectTreeNodeId,
    resolveProjectId,
    resolveDailyNoteDate: resolveDailyNoteDateOpt,
    now,
    logger,
  } = options;

  const unsubscribe = watcher.on((event) => {
    // Fire-and-forget: the watcher emits synchronously, and we want
    // the SQLite work to happen asynchronously so downstream listeners
    // aren't stalled by the DB round-trip. We still capture errors
    // inside `applyWatcherEventToRepositories` so rejections surface
    // through the logger without crashing the process.
    void applyWatcherEventToRepositories(event, repositories, {
      projectTreeNodeId,
      resolveProjectId,
      resolveDailyNoteDate: resolveDailyNoteDateOpt,
      now,
      logger,
    });
  });

  return {
    dispose() {
      unsubscribe();
    },
  };
}

/**
 * Parsed-event variant of {@link createWatcherBridge}. Wires a bridge
 * to a watcher that dispatches pre-parsed payloads (typically
 * `createVibomonitorMetafileWatcher` from `@vibonitor/runtime/watcher`).
 *
 * When the richer watcher is available this is the preferred path —
 * manifest.yml create/update events arrive with a validated
 * {@link ManifestData} payload, so the scope + roadmap projection
 * stays in sync with the SSOT without a redundant filesystem re-read.
 */
export function createParsedWatcherBridge(
  options: ParsedWatcherBridgeOptions
): WatcherBridgeHandle {
  const {
    watcher,
    repositories,
    projectTreeNodeId,
    resolveProjectId,
    resolveDailyNoteDate: resolveDailyNoteDateOpt,
    now,
    logger,
  } = options;

  const unsubscribe = watcher.on((event) => {
    void applyWatcherEventToRepositories(event, repositories, {
      projectTreeNodeId,
      resolveProjectId,
      resolveDailyNoteDate: resolveDailyNoteDateOpt,
      now,
      logger,
    });
  });

  return {
    dispose() {
      unsubscribe();
    },
  };
}

/** Narrow a generic watcher event to a parsed-payload event. */
function isParsedEvent(
  event: VibomonitorWatchEvent | VibomonitorParsedWatchEvent
): event is VibomonitorParsedWatchEvent {
  return (
    "payload" in event ||
    "parseError" in (event as VibomonitorParsedWatchEvent)
  );
}

/**
 * Narrow a generic parsed payload to the manifest shape. Returns
 * `null` when the payload is missing or belongs to a different
 * metafile kind, and also when the `data` field is structurally
 * incompatible with {@link ManifestData}.
 *
 * We validate conservatively: a manifest payload must carry
 * `version: 1` and the minimum set of scope fields. Anything else is
 * treated as "not a manifest payload we can cache" — the file SSOT is
 * the recovery path, so dropping a malformed payload is safer than
 * writing a corrupt cache row.
 */
function extractManifestPayload(
  payload: VibomonitorParsedPayload | null
): VibomonitorManifestPayload | null {
  if (!payload) return null;
  if (payload.kind !== "manifest") return null;
  const candidate = (payload as { data?: unknown }).data;
  if (!isManifestData(candidate)) return null;
  return { kind: "manifest", data: candidate };
}

function isManifestData(value: unknown): value is ManifestData {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  if (record.version !== 1) return false;
  if (typeof record.northStar !== "string") return false;
  if (!Array.isArray(record.principles)) return false;
  if (typeof record.currentFocus !== "string") return false;
  if (typeof record.successMetric !== "string") return false;
  if (!Array.isArray(record.milestones)) return false;
  return true;
}

/** `YYYY-MM-DD` — the canonical daily-note primary key format. */
const DAILY_NOTE_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Resolve the calendar date a `today.md` event should be persisted
 * under. Order of precedence:
 *   1. Caller-supplied resolver (multi-workspace / timezone-aware
 *      deployments override the default).
 *   2. `frontmatter.date` on a parsed event (the today.md editor may
 *      pin a date when the file is archived or rolled over).
 *   3. Today's UTC calendar day from the bridge clock.
 */
function resolveDailyNoteDate(
  event: VibomonitorWatchEvent | VibomonitorParsedWatchEvent,
  deps: {
    resolver: DailyNoteDateResolver | undefined;
    clock: () => Date;
  }
): string | null {
  const fromResolver = deps.resolver?.(event);
  if (isDateString(fromResolver)) return fromResolver;

  if (isParsedEvent(event)) {
    const fromFrontmatter = extractTodayFrontmatterDate(event.payload);
    if (fromFrontmatter) return fromFrontmatter;
  }

  return toUtcDateString(deps.clock());
}

/** Narrow a generic parsed payload to the today-markdown shape. */
function extractTodayPayload(
  payload: VibomonitorParsedPayload | null
): VibomonitorTodayPayload | null {
  if (!payload) return null;
  if (payload.kind !== "today") return null;
  const candidate = payload as { markdown?: unknown };
  if (typeof candidate.markdown !== "string") return null;
  const frontmatter = (payload as { frontmatter?: unknown }).frontmatter;
  return {
    kind: "today",
    markdown: candidate.markdown,
    frontmatter:
      frontmatter && typeof frontmatter === "object" && !Array.isArray(frontmatter)
        ? (frontmatter as Record<string, unknown>)
        : null,
  };
}

/** Pull a `YYYY-MM-DD` `date` field out of a today.md frontmatter payload. */
function extractTodayFrontmatterDate(
  payload: VibomonitorParsedPayload | null
): string | null {
  if (!payload || payload.kind !== "today") return null;
  const frontmatter = (payload as { frontmatter?: unknown }).frontmatter;
  if (!frontmatter || typeof frontmatter !== "object" || Array.isArray(frontmatter)) {
    return null;
  }
  const candidate = (frontmatter as Record<string, unknown>).date;
  return isDateString(candidate) ? candidate : null;
}

function isDateString(value: unknown): value is string {
  return typeof value === "string" && DAILY_NOTE_DATE_RE.test(value);
}

/** Format a `Date` as `YYYY-MM-DD` in UTC. */
function toUtcDateString(d: Date): string {
  const iso = d.toISOString();
  return iso.slice(0, 10);
}

/**
 * Narrow a generic parsed payload to the sync_base shape. Returns the
 * canonical markdown body, or `null` when the payload is missing,
 * belongs to a different metafile kind, or is missing the body.
 */
function extractSyncBaseMarkdown(
  payload: VibomonitorParsedPayload | null
): string | null {
  if (!payload) return null;
  if (payload.kind !== "sync_base") return null;
  const candidate = payload as { markdown?: unknown };
  return typeof candidate.markdown === "string" ? candidate.markdown : null;
}

/**
 * Translate a watcher `relPath` (workspace-relative, prefixed with `/`)
 * into the workspace-rooted `base_path` stored in
 * `sync_base_snapshots`. The watcher emits `/.sync/<id>.base.md`; the
 * repository expects `.vibomonitor/.sync/<id>.base.md` so downstream
 * readers can resolve the on-disk SSOT without re-deriving the prefix.
 */
function toBasePath(relPath: string): string {
  const trimmed = relPath.startsWith("/") ? relPath.slice(1) : relPath;
  return `.vibomonitor/${trimmed}`;
}

/** Narrow a generic parsed payload to the session shape. */
function extractSessionRawPayload(
  payload: VibomonitorParsedPayload | null
): string | null {
  if (!payload) return null;
  if (payload.kind !== "session") return null;
  const candidate = payload as { raw?: unknown };
  if (typeof candidate.raw !== "string") return null;
  return candidate.raw;
}

/**
 * Narrow a generic parsed payload to the roadmap shape. Returns the
 * version + entries, or `null` when the payload is missing, belongs to
 * a different metafile kind, or is structurally incompatible.
 */
function extractRoadmapPayload(
  payload: VibomonitorParsedPayload | null
): VibomonitorRoadmapPayload | null {
  if (!payload) return null;
  if (payload.kind !== "roadmap") return null;
  const candidate = payload as {
    version?: unknown;
    entries?: unknown;
  };
  if (typeof candidate.version !== "number") return null;
  if (!Array.isArray(candidate.entries)) return null;
  return {
    kind: "roadmap",
    version: candidate.version,
    entries: candidate.entries as Array<{
      id: string;
      title: string;
      [k: string]: unknown;
    }>,
  };
}

/**
 * Fallback session-id extractor used when the rel path did not carry a
 * parseable id — the parsed watcher sets `payload.sessionId` on session
 * events, and that value is the authoritative one when the path itself
 * is ambiguous.
 */
function extractSessionIdFromPayload(
  event: VibomonitorWatchEvent | VibomonitorParsedWatchEvent
): string | null {
  if (!isParsedEvent(event)) return null;
  const payload = event.payload;
  if (!payload || payload.kind !== "session") return null;
  const candidate = (payload as { sessionId?: unknown }).sessionId;
  return typeof candidate === "string" && candidate.length > 0
    ? candidate
    : null;
}

/**
 * Parse a `history.json` body into a string array. Returns `null`
 * when the payload is not a JSON string array (the schema is trivial
 * on purpose — history entries are raw command strings).
 */
function parseHistoryJson(raw: string): string[] | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    for (const entry of parsed) {
      if (typeof entry !== "string") return null;
    }
    return parsed as string[];
  } catch {
    return null;
  }
}

/**
 * Loose JSON shape for `.sessions/<id>/meta.json`. Every field is
 * optional because the bridge tolerates older or newer writers with
 * missing / unknown fields; only ownership (`tree_node_id` /
 * `kanban_issue_id`) is validated strictly because the repository
 * refuses inserts without it.
 */
interface SessionMetaJson {
  tree_node_id?: string | null;
  kanban_issue_id?: string | null;
  title?: string;
  shell?: string;
  cwd?: string;
  env?: Record<string, string>;
  status?: string;
  pid?: number | null;
  exit_code?: number | null;
  created_at?: string;
  updated_at?: string;
  last_active_at?: string;
}

/**
 * Parse + validate a `meta.json` body. Returns `null` when the body is
 * not a JSON object. Unknown fields are ignored; typed fields are
 * coerced conservatively.
 */
function parseSessionMeta(raw: string): SessionMetaJson | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return null;
  }
  const src = parsed as Record<string, unknown>;
  const result: SessionMetaJson = {};
  if (typeof src.tree_node_id === "string" || src.tree_node_id === null) {
    result.tree_node_id = src.tree_node_id as string | null;
  }
  if (
    typeof src.kanban_issue_id === "string" ||
    src.kanban_issue_id === null
  ) {
    result.kanban_issue_id = src.kanban_issue_id as string | null;
  }
  if (typeof src.title === "string") result.title = src.title;
  if (typeof src.shell === "string") result.shell = src.shell;
  if (typeof src.cwd === "string") result.cwd = src.cwd;
  if (src.env && typeof src.env === "object" && !Array.isArray(src.env)) {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(src.env as Record<string, unknown>)) {
      if (typeof v === "string") out[k] = v;
    }
    result.env = out;
  }
  if (typeof src.status === "string") result.status = src.status;
  if (typeof src.pid === "number" || src.pid === null) {
    result.pid = src.pid as number | null;
  }
  if (typeof src.exit_code === "number" || src.exit_code === null) {
    result.exit_code = src.exit_code as number | null;
  }
  if (typeof src.created_at === "string") result.created_at = src.created_at;
  if (typeof src.updated_at === "string") result.updated_at = src.updated_at;
  if (typeof src.last_active_at === "string") {
    result.last_active_at = src.last_active_at;
  }
  return result;
}

/** Build a repository patch from a parsed `meta.json`. */
function buildSessionUpdateFromMeta(
  meta: SessionMetaJson,
  stamp: string
): TerminalSessionUpdateInput {
  const update: TerminalSessionUpdateInput = {
    updated_at: meta.updated_at ?? stamp,
    last_active_at: meta.last_active_at ?? stamp,
  };
  if (meta.tree_node_id !== undefined) update.tree_node_id = meta.tree_node_id;
  if (meta.kanban_issue_id !== undefined) {
    update.kanban_issue_id = meta.kanban_issue_id;
  }
  if (meta.title !== undefined) update.title = meta.title;
  if (meta.shell !== undefined) update.shell = meta.shell;
  if (meta.cwd !== undefined) update.cwd = meta.cwd;
  if (meta.env !== undefined) update.env = meta.env;
  if (meta.status !== undefined) update.status = meta.status;
  if (meta.pid !== undefined) update.pid = meta.pid;
  if (meta.exit_code !== undefined) update.exit_code = meta.exit_code;
  return update;
}

/**
 * Build a repository insert from a parsed `meta.json`. Returns `null`
 * when ownership cannot be resolved — the repository enforces the
 * "at least one owner" invariant, so an insert without owner info
 * would throw.
 */
function buildSessionInsertFromMeta(
  sessionId: string,
  meta: SessionMetaJson,
  stamp: string
): TerminalSessionInsertInput | null {
  const treeNodeId = meta.tree_node_id ?? null;
  const kanbanIssueId = meta.kanban_issue_id ?? null;
  if (!treeNodeId && !kanbanIssueId) return null;
  return {
    id: sessionId,
    tree_node_id: treeNodeId,
    kanban_issue_id: kanbanIssueId,
    title: meta.title ?? sessionId,
    shell: meta.shell ?? "",
    cwd: meta.cwd ?? "",
    env: meta.env ?? {},
    command_history: [],
    scrollback_buffer: "",
    scrollback_cursor: 0,
    status: meta.status ?? "suspended",
    pid: meta.pid ?? null,
    exit_code: meta.exit_code ?? null,
    created_at: meta.created_at ?? stamp,
    updated_at: meta.updated_at ?? stamp,
    last_active_at: meta.last_active_at ?? stamp,
  };
}

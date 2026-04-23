/**
 * Unlink event handler — maps a classified `.vibomonitor/` delete event to
 * the matching repository delete call.
 *
 * The watcher module deliberately avoids a hard production dependency on
 * `@vibonitor/db` so that browser bundles importing the watcher barrel do
 * not pull in SQLite native bindings. The repository surface here is defined
 * as a minimal structural interface; callers that own a
 * `RepositoryRegistry` from `@vibonitor/db` pass in the relevant repos
 * directly — the shapes are structurally compatible.
 *
 * Only `type === "delete"` events are acted on; everything else is a no-op
 * so callers can safely forward any change event without pre-filtering.
 */

import {
  extractSyncBaseEntityId,
  extractSessionIdFromRelPath,
} from "./classify";
import type { VibomonitorMetafileChangeEvent } from "./types";

/**
 * Minimal repository surface for the unlink handler. Each field is optional
 * so callers wire only the repos they have available.
 *
 * The shapes are structurally compatible with the matching repositories from
 * `@vibonitor/db` — no import is needed in the runtime package.
 */
export interface UnlinkHandlerRepositories {
  /** manifest cache — cleared on `manifest.yml` delete */
  manifests?: {
    delete(projectTreeNodeId: string): Promise<boolean | void>;
  };
  /** daily-note cache — cleared on `today.md` delete */
  dailyNotes?: {
    delete(date: string): Promise<boolean | void>;
  };
  /** 3-way merge base snapshot index — cleared on `.sync/<id>.base.md` delete */
  syncBaseSnapshots?: {
    delete(entityId: string): Promise<boolean | void>;
  };
  /** terminal-session index — cleared on session file delete */
  terminalSessions?: {
    delete(sessionId: string): Promise<boolean | void>;
  };
}

export type UnlinkProjectIdResolver = (
  event: VibomonitorMetafileChangeEvent
) => string | null | undefined;

export type UnlinkDailyNoteDateResolver = (
  event: VibomonitorMetafileChangeEvent
) => string | null | undefined;

export interface UnlinkHandlerOptions {
  /**
   * Fixed project tree-node id used when `resolveProjectId` is absent or
   * returns nothing. Needed for `manifest.yml` deletes so the manifest cache
   * row for the owning project can be cleared.
   */
  projectTreeNodeId?: string;
  /**
   * Multi-project resolver — takes precedence over `projectTreeNodeId`.
   * Returning `null` / `undefined` signals "no project for this event".
   */
  resolveProjectId?: UnlinkProjectIdResolver;
  /**
   * Resolver for the calendar date (`YYYY-MM-DD`) under which a `today.md`
   * delete should clear its daily-note cache row. Falls back to today's UTC
   * calendar day from `now()` when absent or returning nothing.
   */
  resolveDailyNoteDate?: UnlinkDailyNoteDateResolver;
  /**
   * Clock used to derive the fallback daily-note date. Defaults to
   * `() => new Date()`. Exposed for tests so the midnight boundary can be
   * made deterministic.
   */
  now?: () => Date;
  /** Optional logger — silent no-op when absent. */
  logger?: (message: string, detail?: unknown) => void;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isDateString(value: unknown): value is string {
  return typeof value === "string" && DATE_RE.test(value);
}

function todayUtc(now: () => Date): string {
  return now().toISOString().slice(0, 10);
}

/** Session file basenames that represent "session gone" when deleted. */
const SESSION_TERMINAL_BASENAMES = new Set(["scrollback.raw", "meta.json"]);

/**
 * Process one delete event by dispatching to the matching repository delete
 * method based on the event's pre-classified `kind` field.
 *
 * Non-delete events are silently ignored so callers can forward any
 * `VibomonitorMetafileChangeEvent` without pre-filtering.
 */
export async function handleUnlinkEvent(
  event: VibomonitorMetafileChangeEvent,
  repos: UnlinkHandlerRepositories,
  options: UnlinkHandlerOptions = {}
): Promise<void> {
  if (event.type !== "delete") return;

  const { logger } = options;
  const clock = options.now ?? (() => new Date());

  switch (event.kind) {
    case "manifest": {
      if (!repos.manifests) break;
      const projectId =
        options.resolveProjectId?.(event) ?? options.projectTreeNodeId ?? null;
      if (!projectId) {
        logger?.(
          "[unlink-handler] manifest delete — no project id resolved; skipping manifests.delete",
          { relPath: event.relPath }
        );
        break;
      }
      try {
        await repos.manifests.delete(projectId);
      } catch (err) {
        logger?.("[unlink-handler] manifests.delete failed", err);
      }
      break;
    }

    case "today": {
      if (!repos.dailyNotes) break;
      const fromResolver = options.resolveDailyNoteDate?.(event);
      const date = isDateString(fromResolver) ? fromResolver : todayUtc(clock);
      try {
        await repos.dailyNotes.delete(date);
      } catch (err) {
        logger?.("[unlink-handler] dailyNotes.delete failed", err);
      }
      break;
    }

    case "sync_base": {
      if (!repos.syncBaseSnapshots) break;
      const entityId = extractSyncBaseEntityId(event.basename);
      if (!entityId || entityId === event.basename) {
        // extractSyncBaseEntityId returns the input unchanged when the
        // `.base.md` suffix is absent — guard against a misclassified event.
        logger?.(
          "[unlink-handler] sync_base delete — could not extract entity id from basename",
          { basename: event.basename }
        );
        break;
      }
      try {
        await repos.syncBaseSnapshots.delete(entityId);
      } catch (err) {
        logger?.("[unlink-handler] syncBaseSnapshots.delete failed", err);
      }
      break;
    }

    case "session": {
      if (!repos.terminalSessions) break;
      if (!SESSION_TERMINAL_BASENAMES.has(event.basename)) break;
      const sessionId = extractSessionIdFromRelPath(event.relPath);
      if (!sessionId) {
        logger?.(
          "[unlink-handler] session delete — could not extract session id from relPath",
          { relPath: event.relPath }
        );
        break;
      }
      try {
        await repos.terminalSessions.delete(sessionId);
      } catch (err) {
        logger?.("[unlink-handler] terminalSessions.delete failed", err);
      }
      break;
    }

    default:
      // action_items, challenges, briefing, unknown — no dedicated
      // repository cache to clear on delete.
      break;
  }
}

/**
 * Event shapes for the parsed-payload `.vibomonitor/**` watcher.
 *
 * The sibling raw watcher at `../node/vibomonitor-watcher` surfaces pure
 * file-change signals (create / modify / delete) with only path metadata.
 * This module defines the richer, semantic event model that higher-level
 * consumers (SQLite indexer, UI refresh hooks, sync engine) subscribe to —
 * every emission is classified by metafile kind and carries the parsed
 * payload so downstream code never re-reads the file itself.
 *
 * A `null` payload is valid for three reasons, distinguished via
 * `parseError`:
 *   - `type: "delete"` — the file is gone, there is nothing to parse.
 *   - parse failure  — `parseError` describes what broke.
 *   - unknown kind read failed — `parseError` describes what broke.
 *
 * Callers MUST branch on `kind` before reaching into `payload` because the
 * discriminated-union narrowing is what lets the type system catch
 * misroutes at compile time.
 */

import type { Manifest } from "@vibonitor/core/types/manifest";
import type { ActionItem, Challenge } from "@vibonitor/core/types/manifest";
import type { VibomonitorWatchEventType } from "../node/vibomonitor-watcher";

export type { VibomonitorWatchEventType };

export type VibomonitorMetafileKind =
  | "manifest"
  | "today"
  | "action_items"
  | "challenges"
  | "briefing"
  | "roadmap"
  | "sync_base"
  | "session"
  | "unknown";

export interface ManifestPayload {
  kind: "manifest";
  data: Manifest;
}

export interface TodayPayload {
  kind: "today";
  markdown: string;
  frontmatter: Record<string, unknown> | null;
}

export interface ActionItemsPayload {
  kind: "action_items";
  items: ActionItem[];
}

export interface ChallengesPayload {
  kind: "challenges";
  items: Challenge[];
}

export interface BriefingPayload {
  kind: "briefing";
  /** `YYYY-MM-DD` derived from basename; empty string if the basename doesn't match that pattern. */
  date: string;
  markdown: string;
}

/**
 * Roadmap entries stay loosely typed on purpose — the schema evolves faster
 * than the rest of the metafiles (new fields get added as MVP non-goals are
 * refined) and the watcher must keep surfacing events even when a new field
 * is introduced that this package has never seen.
 */
export interface RoadmapEntry {
  id: string;
  title: string;
  [k: string]: unknown;
}

export interface RoadmapPayload {
  kind: "roadmap";
  version: number;
  entries: RoadmapEntry[];
}

export interface SyncBasePayload {
  kind: "sync_base";
  /** Basename stripped of `.base.md` — matches the entity id written by the sync engine. */
  entityId: string;
  markdown: string;
}

export interface SessionPayload {
  kind: "session";
  /** First path segment under `.sessions/`. */
  sessionId: string;
  raw: string;
}

export interface UnknownPayload {
  kind: "unknown";
  raw: string | null;
}

export type VibomonitorMetafilePayload =
  | ManifestPayload
  | TodayPayload
  | ActionItemsPayload
  | ChallengesPayload
  | BriefingPayload
  | RoadmapPayload
  | SyncBasePayload
  | SessionPayload
  | UnknownPayload;

export interface VibomonitorMetafileParseError {
  message: string;
  cause?: unknown;
}

export interface VibomonitorMetafileChangeEvent {
  /** Logical change type forwarded from the underlying file watcher. */
  type: VibomonitorWatchEventType;
  /** Absolute OS path of the affected entry. */
  absPath: string;
  /** POSIX path relative to `.vibomonitor/`, prefixed with `/`. */
  relPath: string;
  /** Basename — for cheap routing without re-parsing the path. */
  basename: string;
  /** Classified metafile kind; `"unknown"` for anything else under `.vibomonitor/`. */
  kind: VibomonitorMetafileKind;
  /**
   * Parsed payload. `null` when the event is a delete, when the file could
   * not be read, or when parsing threw — `parseError` will be populated in
   * the latter two cases so callers can distinguish.
   */
  payload: VibomonitorMetafilePayload | null;
  /** `null` on success. Populated whenever parsing failed. */
  parseError: VibomonitorMetafileParseError | null;
}

export type VibomonitorMetafileChangeListener = (
  event: VibomonitorMetafileChangeEvent
) => void;

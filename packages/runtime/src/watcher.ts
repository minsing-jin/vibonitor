/**
 * packages/runtime/src/watcher.ts
 *
 * Top-level chokidar FSWatcher facade for `.vibomonitor/*` with an explicit
 * start / stop lifecycle. Consumers obtain a `WatcherHandle` via
 * `createWatcher()` and call `start()` when the process is ready to observe
 * the filesystem; `stop()` tears everything down cleanly.
 *
 * Design notes:
 *   - Watching is deferred — the underlying FSWatcher is not created until
 *     `start()` is called. This lets the caller bootstrap DI / configuration
 *     before any FS handles are open.
 *   - `.sync/` and `.sessions/` are excluded at the chokidar `ignored`
 *     predicate level so those paths never generate any internal allocations
 *     (no pending-event slots, no debounce timers).
 *   - The glob set is reused from `./watcher/globs` — the single source of
 *     truth for what constitutes a `.vibomonitor/` metafile in this codebase.
 *   - Per-path debouncing collapses editor burst-saves into one logical event.
 *   - `start()` is idempotent; `stop()` is idempotent and safe to call before
 *     `start()`.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { watch as chokidarWatch, type FSWatcher } from "chokidar";
import {
  VIBOMONITOR_METAFILE_IGNORE_GLOBS,
  resolveVibomonitorMetafileGlobs,
} from "./watcher/globs";

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

/** Logical change types — product vocabulary rather than chokidar's raw names. */
export type WatchEventType = "create" | "modify" | "delete";

export interface WatchEvent {
  type: WatchEventType;
  /** Absolute OS path of the changed entry. */
  absPath: string;
  /**
   * POSIX path relative to `.vibomonitor/`, prefixed with `/`.
   * The root itself is represented as `/`.
   */
  relPath: string;
  /** Basename of the entry — handy for quick routing without path parsing. */
  basename: string;
}

export type WatchListener = (event: WatchEvent) => void;

export interface WatcherOptions {
  /**
   * Absolute path to the workspace root. The watcher watches
   * `<workspaceRoot>/.vibomonitor/**`.
   */
  workspaceRoot: string;
  /**
   * Optional initial listener — equivalent to calling `.on(listener)`
   * immediately after construction.
   */
  onChange?: WatchListener;
  /**
   * Debounce window in milliseconds. Bursts of raw chokidar events on the
   * same path within this window are coalesced into one emission.
   * @default 120
   */
  debounceMs?: number;
  /**
   * `chokidar.awaitWriteFinish.stabilityThreshold` — how long (ms) chokidar
   * must observe a file's size as constant before emitting. `null` disables
   * `awaitWriteFinish` entirely (raw events go straight to the debouncer).
   * @default 90
   */
  stabilityThresholdMs?: number | null;
  /**
   * When `true`, `mkdirSync` is called for `.vibomonitor/` on `start()` so a
   * fresh workspace doesn't blow up chokidar with ENOENT.
   * @default true
   */
  ensureVibomonitorDir?: boolean;
}

export interface WatcherHandle {
  /**
   * Absolute OS path of the directory being watched
   * (`<workspaceRoot>/.vibomonitor`). Available before `start()` is called.
   */
  readonly watchRoot: string;
  /** `true` iff `start()` has been called and `stop()` has not yet resolved. */
  readonly running: boolean;
  /**
   * Begin watching. Creates the underlying FSWatcher and resolves once the
   * initial directory scan completes. Safe to call multiple times — subsequent
   * calls are no-ops while the watcher is already running.
   */
  start(): Promise<void>;
  /**
   * Stop watching, cancel pending debounce timers, close the FSWatcher, and
   * clear all registered listeners. Idempotent — safe to call before `start()`
   * or after a previous `stop()`.
   */
  stop(): Promise<void>;
  /**
   * Register a change listener. Returns an unsubscribe function.
   * Listeners added before `start()` will receive events once the watcher is
   * running; listeners added after `stop()` will not receive further events
   * (re-register after the next `start()` call).
   */
  on(listener: WatchListener): () => void;
}

// ---------------------------------------------------------------------------
// Internals
// ---------------------------------------------------------------------------

/**
 * Subdirectory names directly under `.vibomonitor/` that are Vibonitor
 * implementation directories and must never surface as user-facing change
 * events. These are excluded at the chokidar `ignored` predicate level.
 *
 *   .sync/      — 3-way merge base snapshots written by the sync engine
 *   .sessions/  — terminal scrollback + command history managed by the PTY backend
 */
const IGNORED_FIRST_SEGMENTS: ReadonlySet<string> = new Set([
  ".sync",
  ".sessions",
]);

function isIgnoredPath(absPath: string, watchRoot: string): boolean {
  const rel = path.relative(watchRoot, absPath);
  if (!rel || rel.startsWith("..")) return false;
  const firstSegment = rel.split(path.sep)[0];
  return IGNORED_FIRST_SEGMENTS.has(firstSegment);
}

interface PendingEntry {
  type: WatchEventType;
  absPath: string;
  relPath: string;
  basename: string;
  timer: NodeJS.Timeout;
}

function mergeEventType(
  existing: WatchEventType,
  incoming: WatchEventType
): WatchEventType | null {
  if (existing === incoming) return existing;
  if (existing === "create" && incoming === "modify") return "create";
  if (existing === "create" && incoming === "delete") return null;
  if (existing === "modify" && incoming === "delete") return "delete";
  if (existing === "modify" && incoming === "create") return "create";
  if (existing === "delete" && incoming === "create") return "modify";
  if (existing === "delete" && incoming === "modify") return "modify";
  return incoming;
}

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------

/**
 * Create a watcher handle for `<workspaceRoot>/.vibomonitor/**`.
 *
 * The handle is inert until `start()` is called. Example:
 *
 * ```ts
 * const watcher = createWatcher({ workspaceRoot: process.cwd() });
 * watcher.on((event) => console.log(event.type, event.relPath));
 * await watcher.start();
 * // ...later:
 * await watcher.stop();
 * ```
 */
// ---------------------------------------------------------------------------
// Backward-compat re-exports
//
// Creating `src/watcher.ts` shadows `src/watcher/` for TypeScript's module
// resolution when test files write `import { ... } from "../watcher"`. We
// re-export everything from the parsed-payload watcher barrel so those imports
// keep working without any test-file changes.
// ---------------------------------------------------------------------------
export * from "./watcher/index";

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------

export function createWatcher(options: WatcherOptions): WatcherHandle {
  const {
    workspaceRoot,
    onChange,
    debounceMs = 120,
    stabilityThresholdMs = 90,
    ensureVibomonitorDir = true,
  } = options;

  if (!path.isAbsolute(workspaceRoot)) {
    throw new Error(
      `[vibonitor-watcher] workspaceRoot must be an absolute path, got: ${workspaceRoot}`
    );
  }

  const watchRoot = path.join(workspaceRoot, ".vibomonitor");

  const listeners = new Set<WatchListener>();
  if (onChange) listeners.add(onChange);

  let fsWatcher: FSWatcher | null = null;
  let _running = false;
  const pending = new Map<string, PendingEntry>();

  // Reuse the canonical glob set and resolve them against the workspace root.
  // This gives chokidar absolute paths so the watcher works correctly regardless
  // of the process's cwd at call time.
  const watchedGlobs = resolveVibomonitorMetafileGlobs(workspaceRoot);

  function toRelPosix(absPath: string): string {
    const rel = path.relative(watchRoot, absPath);
    if (!rel || rel === ".") return "/";
    return "/" + (path.sep === "/" ? rel : rel.split(path.sep).join("/"));
  }

  function emit(event: WatchEvent): void {
    for (const listener of listeners) {
      try {
        listener(event);
      } catch (err) {
        if (process.env.NODE_ENV !== "production") {
          // eslint-disable-next-line no-console
          console.error("[vibonitor-watcher] listener threw", err);
        }
      }
    }
  }

  function enqueue(type: WatchEventType, absPath: string): void {
    // Path-level guard: excluded subdirectories should have been caught by the
    // chokidar `ignored` predicate, but apply a second check for defence in depth.
    if (isIgnoredPath(absPath, watchRoot)) return;

    const existing = pending.get(absPath);
    let nextType: WatchEventType = type;

    if (existing) {
      clearTimeout(existing.timer);
      const merged = mergeEventType(existing.type, type);
      if (merged === null) {
        // create + delete net out to nothing.
        pending.delete(absPath);
        return;
      }
      nextType = merged;
    }

    const relPath = toRelPosix(absPath);
    const basename = path.basename(absPath);

    const timer = setTimeout(() => {
      const entry = pending.get(absPath);
      if (!entry || entry.timer !== timer) return;
      pending.delete(absPath);
      emit({ type: entry.type, absPath: entry.absPath, relPath: entry.relPath, basename: entry.basename });
    }, debounceMs);

    // Don't block process exit while a debounce timer is pending.
    if (typeof timer.unref === "function") timer.unref();

    pending.set(absPath, { type: nextType, absPath, relPath, basename, timer });
  }

  return {
    get watchRoot(): string {
      return watchRoot;
    },

    get running(): boolean {
      return _running;
    },

    async start(): Promise<void> {
      if (_running) return;

      if (ensureVibomonitorDir) {
        fs.mkdirSync(watchRoot, { recursive: true });
      } else if (!fs.existsSync(watchRoot)) {
        throw new Error(
          `[vibonitor-watcher] watch root missing: ${watchRoot} (set ensureVibomonitorDir=true to auto-create)`
        );
      }

      // Combine the predicate-based path exclusion (for .sync/ and .sessions/)
      // with the transient-file glob strings into a single array. chokidar
      // accepts mixed arrays of strings, regex, and functions in `ignored`.
      const ignored: Array<string | ((p: string) => boolean)> = [
        // Subdirectory exclusions via predicate (path-relative, not glob-expressible
        // without a workspace-root prefix that changes per installation).
        (candidate: string) => isIgnoredPath(candidate, watchRoot),
        // Transient editor/OS files via glob strings from the canonical set.
        ...VIBOMONITOR_METAFILE_IGNORE_GLOBS,
      ];

      const watcher = chokidarWatch(watchedGlobs, {
        ignored,
        ignoreInitial: true,
        persistent: true,
        alwaysStat: false,
        atomic: 150,
        disableGlobbing: false,
        awaitWriteFinish:
          stabilityThresholdMs == null
            ? false
            : {
                stabilityThreshold: stabilityThresholdMs,
                pollInterval: Math.max(20, Math.floor(stabilityThresholdMs / 3)),
              },
      });

      fsWatcher = watcher;

      watcher.on("add", (p) => enqueue("create", p));
      watcher.on("change", (p) => enqueue("modify", p));
      watcher.on("unlink", (p) => enqueue("delete", p));

      _running = true;

      await new Promise<void>((resolve, reject) => {
        let settled = false;
        watcher.once("ready", () => {
          if (settled) return;
          settled = true;
          resolve();
        });
        watcher.once("error", (err) => {
          if (settled) return;
          settled = true;
          _running = false;
          reject(err);
        });
      });
    },

    async stop(): Promise<void> {
      if (!_running && !fsWatcher) return;
      _running = false;

      for (const { timer } of pending.values()) clearTimeout(timer);
      pending.clear();

      const w = fsWatcher;
      fsWatcher = null;

      try {
        if (w) await w.close();
      } finally {
        listeners.clear();
      }
    },

    on(listener: WatchListener): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/**
 * Chokidar-based watcher for the workspace's `.vibomonitor/**` metafile tree.
 *
 * The Vibonitor product treats `.vibomonitor/` as the Single Source of Truth
 * — every surface (sidebar, kanban, daily note, briefing) reads/writes these
 * files, and any index or GitHub mirror is derived from them. The watcher
 * is the piece that lets long-running processes (desktop main, Next.js dev
 * server, the sync engine) keep their derived state fresh when the user
 * edits a metafile directly or when another tool (git checkout, `vibo` CLI,
 * external editor) rewrites one behind our back.
 *
 * Design goals this module satisfies:
 *   1. **Cross-platform correctness.** We use chokidar — not `node:fs.watch`
 *      — because the latter's recursive mode is Linux-broken and its
 *      rename/change semantics are inconsistent across APFS / NTFS / ext4.
 *   2. **Editor swap-file blindness.** Vim, Emacs, gedit, JetBrains, and our
 *      own atomic tempfile writes all create short-lived files in the same
 *      directory. The watcher filters them by basename so downstream code
 *      never sees `.today.md.swp` as a real metafile change.
 *   3. **Per-path debouncing.** A single user save commonly fires multiple
 *      raw chokidar events (write, chmod, rename). We coalesce bursts per
 *      path into a single `create`/`modify`/`delete` event so consumers can
 *      treat the stream as "one logical change = one callback".
 *   4. **Node-only.** This module touches `node:fs` and `chokidar` directly
 *      and is intentionally surfaced only through the `./node/*` subpath
 *      export so it can never be pulled into a browser bundle.
 *
 * Consumers receive a `VibomonitorWatcherHandle`; the event payloads carry
 * an absolute OS path plus a POSIX `.vibomonitor/`-relative path so that
 * downstream code can pick whichever is more convenient.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { watch as chokidarWatch, type FSWatcher } from "chokidar";

/**
 * Logical event types the watcher surfaces. The strings intentionally
 * mirror product terminology ("create" / "modify" / "delete") rather than
 * chokidar's raw `add` / `change` / `unlink` so the rest of the app does
 * not leak library vocabulary.
 */
export type VibomonitorWatchEventType = "create" | "modify" | "delete";

export interface VibomonitorWatchEvent {
  type: VibomonitorWatchEventType;
  /** Absolute OS path of the affected entry. */
  absPath: string;
  /**
   * POSIX path relative to the workspace's `.vibomonitor/` directory,
   * always prefixed with `/` so the root itself renders as `/` and a child
   * renders as `/today.md` — matches the FS contract elsewhere.
   */
  relPath: string;
  /** Basename of the entry for cheap routing decisions (no path parsing). */
  basename: string;
}

export type VibomonitorWatchListener = (event: VibomonitorWatchEvent) => void;

export interface VibomonitorWatcherOptions {
  /**
   * Absolute workspace root that contains (or will contain) a `.vibomonitor`
   * directory. Must be an existing absolute path — the watcher itself
   * creates `.vibomonitor/` when `ensureVibomonitorDir` is true (default).
   */
  workspaceRoot: string;
  /**
   * Debounce window in milliseconds. Bursts of raw chokidar events on the
   * same path within this window collapse to a single emission fired
   * `debounceMs` after the last burst member. Tuned for typical editor
   * save patterns; tests override to ~50 for speed.
   * @default 120
   */
  debounceMs?: number;
  /**
   * `chokidar.awaitWriteFinish.stabilityThreshold` — how long chokidar must
   * observe a file's size stay constant before emitting. Set to `null` to
   * disable (raw events pass straight through to the debouncer).
   * @default 90
   */
  stabilityThresholdMs?: number | null;
  /**
   * Extra basename regexes that should be treated as transient editor /
   * OS noise and never surface as watcher events. Merged with the
   * built-in set below.
   */
  extraIgnoreBasenames?: readonly RegExp[];
  /**
   * When `true`, the watcher mkdirp's `.vibomonitor/` on construction so a
   * brand-new workspace does not blow up chokidar with ENOENT.
   * @default true
   */
  ensureVibomonitorDir?: boolean;
  /**
   * Optional initial listener; equivalent to calling `.on(listener)`
   * immediately after construction. Purely a convenience.
   */
  onEvent?: VibomonitorWatchListener;
}

export interface VibomonitorWatcherHandle {
  /** Absolute OS path of the directory being watched (i.e. `<root>/.vibomonitor`). */
  readonly watchRoot: string;

  /**
   * Register a new listener. Returns an `unsubscribe()` function.
   * Multiple listeners are supported — each receives a shared event
   * reference; treat the payload as read-only.
   */
  on(listener: VibomonitorWatchListener): () => void;

  /**
   * Resolves once chokidar's initial scan has completed. `ignoreInitial`
   * is always on, so this primarily lets callers gate writes on a ready
   * watcher — not for replaying existing files.
   */
  ready(): Promise<void>;

  /** Stop watching, clear pending debounced emissions, and release handles. */
  close(): Promise<void>;

  /**
   * Emit every pending debounced event synchronously (skipping the wait
   * window). Primarily used by tests; safe to call at any time.
   */
  flush(): void;
}

/**
 * Editor / OS transient filename patterns that must never surface as a
 * `.vibomonitor/` change. The patterns are checked against the *basename*
 * of the path, not the full path — that keeps the filter fast and lets
 * nested directories (e.g. `briefings/`) contain swap files without us
 * accidentally ignoring their real siblings.
 *
 * Inventory:
 *   - Vim: `.<name>.swp`, `.<name>.swo`, `.<name>.swx`, `4913` probe file
 *   - Emacs: `#<name>#` (autosave), `.#<name>` (lock)
 *   - gedit: `.goutputstream-xxxxxx`
 *   - JetBrains IDEs: `___jb_tmp___`, `___jb_old___` (plus our looser match)
 *   - Generic: `<name>~` trailing-tilde backups
 *   - macOS: `.DS_Store`, `.AppleDouble`, `.Spotlight-V100`, `.fseventsd`,
 *            `.TemporaryItems`, `.Trashes`
 *   - Partial downloads leaking into the tree: `.crdownload`, `.part`
 *   - Any `*.tmp` — covers our own atomic-write scratch files created by
 *     `apps/desktop/.../fs-handler.ts#writeAtomic` and by many other tools.
 */
const BUILTIN_TRANSIENT_BASENAME_PATTERNS: readonly RegExp[] = Object.freeze([
  /^\..+\.swp$/i,
  /^\..+\.swo$/i,
  /^\..+\.swx$/i,
  /^4913$/,
  /~$/,
  /^#.+#$/,
  /^\.#.+$/,
  /^\.goutputstream-/,
  /^___jb_.+___$/,
  /^\.DS_Store$/,
  /^\.AppleDouble$/,
  /^\.Spotlight-V100$/,
  /^\.fseventsd$/,
  /^\.TemporaryItems$/,
  /^\.Trashes$/,
  /\.crdownload$/i,
  /\.part$/i,
  /\.tmp$/i
]);

function isTransientBasename(
  basename: string,
  extra: readonly RegExp[]
): boolean {
  for (const rx of BUILTIN_TRANSIENT_BASENAME_PATTERNS) {
    if (rx.test(basename)) return true;
  }
  for (const rx of extra) {
    if (rx.test(basename)) return true;
  }
  return false;
}

/**
 * Per-path pending-event slot. We keep the winning event *type* after the
 * merge rules in `mergeEventType`, plus the most recent absolute path (so
 * when a rename collapses to "modify" the user still sees the new path),
 * and the Node timer that will fire the coalesced emission.
 */
interface PendingEntry {
  type: VibomonitorWatchEventType;
  absPath: string;
  relPath: string;
  basename: string;
  timer: NodeJS.Timeout;
}

/**
 * Collapse a pending event's type against an incoming one. The goal is to
 * pick the *net logical effect* so downstream code can act idempotently:
 *
 *   - existing=create + incoming=modify → create (net: still a new file)
 *   - existing=create + incoming=delete → (drop, no net change)
 *   - existing=modify + incoming=delete → delete
 *   - existing=modify + incoming=create → create (rare; treat as fresh)
 *   - existing=delete + incoming=create → modify (unlink+add rename pair)
 *   - existing=delete + incoming=modify → modify (defensive — shouldn't happen)
 *   - any + same type → keep existing
 */
function mergeEventType(
  existing: VibomonitorWatchEventType,
  incoming: VibomonitorWatchEventType
): VibomonitorWatchEventType | null {
  if (existing === incoming) return existing;
  if (existing === "create" && incoming === "modify") return "create";
  if (existing === "create" && incoming === "delete") return null;
  if (existing === "modify" && incoming === "delete") return "delete";
  if (existing === "modify" && incoming === "create") return "create";
  if (existing === "delete" && incoming === "create") return "modify";
  if (existing === "delete" && incoming === "modify") return "modify";
  // Exhaustive by construction — fall back to incoming if a future type is added.
  return incoming;
}

/**
 * Build a watcher handle rooted at `<workspaceRoot>/.vibomonitor/`. The
 * handle is hot — chokidar starts immediately — but listeners can be
 * attached at any time and the watcher becomes event-emitting once the
 * returned `ready()` promise resolves.
 */
export function createVibomonitorWatcher(
  options: VibomonitorWatcherOptions
): VibomonitorWatcherHandle {
  const {
    workspaceRoot,
    debounceMs = 120,
    stabilityThresholdMs = 90,
    extraIgnoreBasenames = [],
    ensureVibomonitorDir = true
  } = options;

  if (typeof workspaceRoot !== "string" || workspaceRoot.length === 0) {
    throw new Error(
      "[vibomonitor-watcher] workspaceRoot is required (absolute path)."
    );
  }
  if (!path.isAbsolute(workspaceRoot)) {
    throw new Error(
      `[vibomonitor-watcher] workspaceRoot must be absolute, got: ${workspaceRoot}`
    );
  }
  if (debounceMs < 0) {
    throw new Error(
      `[vibomonitor-watcher] debounceMs must be >= 0, got: ${debounceMs}`
    );
  }

  const watchRoot = path.join(workspaceRoot, ".vibomonitor");
  if (ensureVibomonitorDir) {
    fs.mkdirSync(watchRoot, { recursive: true });
  } else if (!fs.existsSync(watchRoot)) {
    throw new Error(
      `[vibomonitor-watcher] watch root missing: ${watchRoot} (set ensureVibomonitorDir=true to auto-create)`
    );
  }

  const listeners = new Set<VibomonitorWatchListener>();
  if (options.onEvent) listeners.add(options.onEvent);

  const pending = new Map<string, PendingEntry>();

  // chokidar's `ignored` accepts either a glob string/array or a predicate.
  // We use a predicate so the filter runs on every raw filesystem event
  // regardless of which editor or tool produced it. The root itself is
  // never ignored — otherwise chokidar would refuse to enumerate it.
  const watcher: FSWatcher = chokidarWatch(watchRoot, {
    ignored: (candidate: string) => {
      if (!candidate) return false;
      if (candidate === watchRoot) return false;
      return isTransientBasename(path.basename(candidate), extraIgnoreBasenames);
    },
    ignoreInitial: true,
    persistent: true,
    alwaysStat: false,
    atomic: 150,
    disableGlobbing: true,
    awaitWriteFinish:
      stabilityThresholdMs == null
        ? false
        : {
            stabilityThreshold: stabilityThresholdMs,
            pollInterval: Math.max(20, Math.floor(stabilityThresholdMs / 3))
          }
  });

  function emit(event: VibomonitorWatchEvent): void {
    for (const listener of listeners) {
      try {
        listener(event);
      } catch (err) {
        // A misbehaving subscriber must never break the watcher for everyone
        // else. Log in dev to aid debugging; stay silent in production to
        // avoid noisy stderr in packaged builds.
        if (process.env.NODE_ENV !== "production") {
          // eslint-disable-next-line no-console
          console.error("[vibomonitor-watcher] listener threw", err);
        }
      }
    }
  }

  function toRelPosix(absPath: string): string {
    const rel = path.relative(watchRoot, absPath);
    if (rel === "" || rel === ".") return "/";
    const posix = path.sep === "/" ? rel : rel.split(path.sep).join("/");
    return `/${posix}`;
  }

  function enqueue(
    incomingType: VibomonitorWatchEventType,
    absPath: string
  ): void {
    const basename = path.basename(absPath);
    // Defence-in-depth: chokidar's `ignored` predicate should already have
    // suppressed these, but a dir-level rename can sneak a transient name
    // through. Re-check here before we allocate a timer.
    if (isTransientBasename(basename, extraIgnoreBasenames)) return;

    const existing = pending.get(absPath);
    let nextType: VibomonitorWatchEventType = incomingType;
    if (existing) {
      clearTimeout(existing.timer);
      const merged = mergeEventType(existing.type, incomingType);
      if (merged === null) {
        // create+delete pair cancels out — drop silently.
        pending.delete(absPath);
        return;
      }
      nextType = merged;
    }

    const relPath = toRelPosix(absPath);
    const timer = setTimeout(() => {
      const entry = pending.get(absPath);
      if (!entry || entry.timer !== timer) return;
      pending.delete(absPath);
      emit({
        type: entry.type,
        absPath: entry.absPath,
        relPath: entry.relPath,
        basename: entry.basename
      });
    }, debounceMs);
    // Don't let pending debounce timers block process exit — the watcher's
    // explicit close() path is the authoritative shutdown.
    if (typeof timer.unref === "function") timer.unref();

    pending.set(absPath, {
      type: nextType,
      absPath,
      relPath,
      basename,
      timer
    });
  }

  watcher.on("add", (p) => enqueue("create", p));
  watcher.on("change", (p) => enqueue("modify", p));
  watcher.on("unlink", (p) => enqueue("delete", p));
  // Directory add/unlink events are intentionally NOT forwarded: the MVP
  // treats metafile CRUD as the only meaningful .vibomonitor signal, and
  // chokidar re-emits per-file events for every child when a directory is
  // created or removed anyway.

  const readyPromise = new Promise<void>((resolve, reject) => {
    let settled = false;
    watcher.once("ready", () => {
      if (settled) return;
      settled = true;
      resolve();
    });
    watcher.once("error", (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });

  // Suppress unhandled-rejection spam when the caller never awaits ready().
  readyPromise.catch(() => undefined);

  return {
    watchRoot,
    on(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    ready() {
      return readyPromise;
    },
    flush() {
      if (pending.size === 0) return;
      const drained = Array.from(pending.values());
      pending.clear();
      for (const entry of drained) {
        clearTimeout(entry.timer);
        emit({
          type: entry.type,
          absPath: entry.absPath,
          relPath: entry.relPath,
          basename: entry.basename
        });
      }
    },
    async close() {
      for (const entry of pending.values()) clearTimeout(entry.timer);
      pending.clear();
      try {
        await watcher.close();
      } finally {
        listeners.clear();
      }
    }
  };
}

/**
 * Exported for tests and for downstream code that wants to share the exact
 * same swap-file heuristic (e.g. the SQLite indexer deciding whether to
 * re-scan a path reported via a different channel).
 */
export function isTransientVibomonitorBasename(
  basename: string,
  extra: readonly RegExp[] = []
): boolean {
  return isTransientBasename(basename, extra);
}

export { BUILTIN_TRANSIENT_BASENAME_PATTERNS };

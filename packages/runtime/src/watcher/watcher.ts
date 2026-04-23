/**
 * `createVibomonitorMetafileWatcher` — a chokidar-backed watcher that
 * surfaces parsed-payload change events for every file under
 * `.vibomonitor/`. It composes on top of the raw file-change watcher at
 * `../node/vibomonitor-watcher` (which handles debouncing, swap-file
 * filtering, and chokidar lifecycle) by:
 *
 *   1. Classifying every raw event into a product metafile kind.
 *   2. Running the kind-specific parser asynchronously (file read +
 *      YAML / JSON / Markdown frontmatter split).
 *   3. Dispatching a richer `VibomonitorMetafileChangeEvent` that carries
 *      both the file-change metadata and the parsed payload.
 *
 * This file is deliberately Node-only (pulls in `chokidar` via the raw
 * watcher and `js-yaml` via the parsers). It is subpath-exported as
 * `@vibonitor/runtime/watcher` so browser bundles cannot accidentally
 * import it.
 */

import {
  createVibomonitorWatcher,
  type VibomonitorWatcherOptions,
} from "../node/vibomonitor-watcher";

import { classifyVibomonitorPath } from "./classify";
import { parseMetafile } from "./parsers";
import type {
  VibomonitorMetafileChangeEvent,
  VibomonitorMetafileChangeListener,
} from "./types";

export interface VibomonitorMetafileWatcherOptions
  extends Pick<
    VibomonitorWatcherOptions,
    | "workspaceRoot"
    | "debounceMs"
    | "stabilityThresholdMs"
    | "extraIgnoreBasenames"
    | "ensureVibomonitorDir"
  > {
  /**
   * Optional initial listener. Equivalent to calling `.on(onChange)`
   * immediately after construction. Included for parity with the raw
   * watcher's `onEvent` option.
   */
  onChange?: VibomonitorMetafileChangeListener;
  /**
   * When `false`, events whose classified kind is `"unknown"` are dropped
   * before dispatch. Defaults to `true` so the watcher remains a complete
   * observation of `.vibomonitor/` by default; indexers that only care
   * about known metafiles can turn this off to skip the extra read.
   * @default true
   */
  includeUnknown?: boolean;
}

export interface VibomonitorMetafileWatcherHandle {
  /** Absolute OS path of the watched `.vibomonitor/` directory. */
  readonly watchRoot: string;

  /**
   * Register a parsed-payload change listener. Returns an unsubscribe
   * function. Listeners are invoked in registration order with a shared
   * event reference; treat the payload as read-only.
   */
  on(listener: VibomonitorMetafileChangeListener): () => void;

  /** Resolves once the underlying chokidar watcher has finished its initial scan. */
  ready(): Promise<void>;

  /** Tear down the watcher and release all resources. */
  close(): Promise<void>;

  /**
   * Flush the raw watcher's pending debounced events synchronously. This
   * kicks off any associated async parses; callers who need to assert on
   * dispatched events should `await waitForIdle()` afterwards.
   */
  flush(): void;

  /**
   * Resolves once every in-flight parse triggered by a raw event has
   * finished and its corresponding change event has been dispatched.
   * Intended primarily for tests; production consumers can rely on the
   * regular event stream.
   */
  waitForIdle(): Promise<void>;
}

export function createVibomonitorMetafileWatcher(
  options: VibomonitorMetafileWatcherOptions
): VibomonitorMetafileWatcherHandle {
  const {
    workspaceRoot,
    debounceMs,
    stabilityThresholdMs,
    extraIgnoreBasenames,
    ensureVibomonitorDir,
    onChange,
    includeUnknown = true,
  } = options;

  const listeners = new Set<VibomonitorMetafileChangeListener>();
  if (onChange) listeners.add(onChange);

  // Track every in-flight parse so `waitForIdle()` can drain the queue.
  // Using promise identities (added on kickoff, removed in finally) keeps
  // this thread-safe against concurrent raw events — chokidar is
  // single-threaded but the parses themselves race on fs.
  const inFlight = new Set<Promise<void>>();

  function emit(event: VibomonitorMetafileChangeEvent): void {
    for (const listener of listeners) {
      try {
        listener(event);
      } catch (err) {
        // A misbehaving subscriber must never break the watcher for
        // everyone else. Match the raw watcher's behaviour: noisy in dev,
        // silent in production so packaged builds stay clean.
        if (process.env.NODE_ENV !== "production") {
          // eslint-disable-next-line no-console
          console.error("[vibomonitor-metafile-watcher] listener threw", err);
        }
      }
    }
  }

  const raw = createVibomonitorWatcher({
    workspaceRoot,
    debounceMs,
    stabilityThresholdMs,
    extraIgnoreBasenames,
    ensureVibomonitorDir,
    onEvent: (rawEvent) => {
      const kind = classifyVibomonitorPath(rawEvent.relPath, rawEvent.basename);

      if (kind === "unknown" && !includeUnknown) return;

      // Deletes can (and must) dispatch synchronously — there's no file
      // to read, so nothing to parse.
      if (rawEvent.type === "delete") {
        emit({
          type: rawEvent.type,
          absPath: rawEvent.absPath,
          relPath: rawEvent.relPath,
          basename: rawEvent.basename,
          kind,
          payload: null,
          parseError: null,
        });
        return;
      }

      const parsePromise: Promise<void> = parseMetafile(
        kind,
        rawEvent.absPath,
        rawEvent.relPath,
        rawEvent.basename
      ).then(
        ({ payload, parseError }) => {
          emit({
            type: rawEvent.type,
            absPath: rawEvent.absPath,
            relPath: rawEvent.relPath,
            basename: rawEvent.basename,
            kind,
            payload,
            parseError,
          });
        },
        (err) => {
          // `parseMetafile` is contracted to never throw, but guard
          // anyway — we'd rather surface a synthetic error event than
          // leak an unhandled rejection into the host process.
          emit({
            type: rawEvent.type,
            absPath: rawEvent.absPath,
            relPath: rawEvent.relPath,
            basename: rawEvent.basename,
            kind,
            payload: null,
            parseError: {
              message: err instanceof Error ? err.message : String(err),
              cause: err,
            },
          });
        }
      );
      inFlight.add(parsePromise);
      void parsePromise.finally(() => {
        inFlight.delete(parsePromise);
      });
    },
  });

  return {
    watchRoot: raw.watchRoot,
    on(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    ready() {
      return raw.ready();
    },
    flush() {
      raw.flush();
    },
    async waitForIdle() {
      // Drain repeatedly — a completing parse should not add new work,
      // but a listener that writes to disk could surface more events
      // between polls. The raw watcher's debouncer ensures these
      // settle quickly; the loop terminates once a snapshot is empty.
      while (inFlight.size > 0) {
        const snapshot = Array.from(inFlight);
        await Promise.allSettled(snapshot);
      }
    },
    async close() {
      await raw.close();
      listeners.clear();
      // Don't wait on in-flight parses here — close() is a hard stop, and
      // the parses only emit events that will now go to an empty
      // listener set. Letting them resolve in the background is fine.
    },
  };
}

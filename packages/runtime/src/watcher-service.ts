/**
 * `createWatcherService` — a lifecycle-managed façade that combines the
 * parsed-payload watcher (`createVibomonitorMetafileWatcher`) with the
 * unlink event handler so consumers get a single object with `start()` /
 * `stop()` semantics.
 *
 * Design notes:
 *  - Watching is lazy: the underlying chokidar instance is not created until
 *    `start()` is called, so the service can be constructed during DI
 *    container setup before the filesystem is ready.
 *  - `start()` and `stop()` are both idempotent.
 *  - On every `type === "delete"` event the service calls `handleUnlinkEvent`
 *    (fire-and-forget, errors captured via the optional logger) so each
 *    repository gets notified without the caller having to register a
 *    separate listener.
 *  - The service also forwards every event to any listeners registered via
 *    `on()`, so callers that need the full event stream (e.g. the scope /
 *    roadmap view) can subscribe without interfering with the delete path.
 *  - `registerWithProcessSignals()` wires `SIGTERM` + `SIGINT` so the
 *    watcher shuts down before the Node process exits. This is the
 *    "starts with the process and shuts down cleanly" contract.
 */

import * as nodePath from "node:path";

import {
  createVibomonitorMetafileWatcher,
  type VibomonitorMetafileWatcherOptions,
  type VibomonitorMetafileWatcherHandle,
} from "./watcher/watcher";
import {
  handleUnlinkEvent,
  type UnlinkHandlerRepositories,
  type UnlinkHandlerOptions,
} from "./watcher/unlink-handler";
import type {
  VibomonitorMetafileChangeEvent,
  VibomonitorMetafileChangeListener,
} from "./watcher/types";

export type { UnlinkHandlerRepositories } from "./watcher/unlink-handler";
export type {
  VibomonitorMetafileChangeEvent,
  VibomonitorMetafileChangeListener,
} from "./watcher/types";

export interface WatcherServiceOptions
  extends Pick<
    VibomonitorMetafileWatcherOptions,
    | "workspaceRoot"
    | "debounceMs"
    | "stabilityThresholdMs"
    | "extraIgnoreBasenames"
    | "ensureVibomonitorDir"
    | "includeUnknown"
  > {
  /**
   * Repository surface for unlink-event handling. When provided, every
   * `type === "delete"` event triggers the appropriate repository delete
   * call. When absent, delete events are still dispatched to listeners but
   * no repository is touched.
   */
  repositories?: UnlinkHandlerRepositories;
  /**
   * Unlink-handler options forwarded verbatim. projectTreeNodeId and
   * resolveProjectId are the most commonly needed fields.
   */
  unlinkOptions?: Omit<UnlinkHandlerOptions, "logger">;
  /** Optional logger — silent no-op when absent. */
  logger?: (message: string, detail?: unknown) => void;
  /** Optional initial listener — equivalent to calling `.on(listener)` immediately. */
  onEvent?: VibomonitorMetafileChangeListener;
}

export interface WatcherServiceHandle {
  /**
   * Absolute OS path of the watched `.vibomonitor/` directory. Available
   * before `start()` is called.
   */
  readonly watchRoot: string;

  /**
   * `true` iff `start()` has been called and `stop()` has not yet resolved.
   */
  readonly running: boolean;

  /**
   * Begin watching. Creates the underlying chokidar watcher and resolves
   * once the initial directory scan completes. Idempotent — safe to call
   * multiple times while the service is already running.
   */
  start(): Promise<void>;

  /**
   * Stop watching, cancel pending debounced events, close the chokidar
   * watcher, and clear all registered listeners. Idempotent — safe to call
   * before `start()` or after a previous `stop()`.
   */
  stop(): Promise<void>;

  /**
   * Register a change listener. Returns an unsubscribe function. Listeners
   * registered before `start()` will receive events once the service is
   * running; listeners registered after `stop()` will not receive further
   * events.
   */
  on(listener: VibomonitorMetafileChangeListener): () => void;

  /**
   * Install `SIGTERM` + `SIGINT` handlers that call `stop()` before
   * allowing the process to exit. Returns an unregister function so tests
   * and hot-reload scenarios can detach them cleanly.
   *
   * This is the "starts with the process and shuts down cleanly" contract
   * for long-lived daemon processes (desktop main, Next.js server startup
   * hook). Web deployments that use serverless functions should call
   * `stop()` in their teardown instead.
   */
  registerWithProcessSignals(): () => void;
}

/**
 * Create a lifecycle-managed watcher service for `<workspaceRoot>/.vibomonitor/**`.
 *
 * The handle is inert until `start()` is called. Example:
 *
 * ```ts
 * const service = createWatcherService({
 *   workspaceRoot: process.cwd(),
 *   repositories: { manifests, dailyNotes, syncBaseSnapshots, terminalSessions },
 *   unlinkOptions: { projectTreeNodeId: "proj-1" },
 * });
 * service.on((event) => console.log(event.type, event.kind, event.relPath));
 * await service.start();
 * service.registerWithProcessSignals();
 * ```
 */
export function createWatcherService(
  options: WatcherServiceOptions
): WatcherServiceHandle {
  const {
    workspaceRoot,
    debounceMs,
    stabilityThresholdMs,
    extraIgnoreBasenames,
    ensureVibomonitorDir,
    includeUnknown,
    repositories,
    unlinkOptions = {},
    logger,
    onEvent,
  } = options;

  const watchRoot = nodePath.join(workspaceRoot, ".vibomonitor");
  const listeners = new Set<VibomonitorMetafileChangeListener>();
  if (onEvent) listeners.add(onEvent);

  let inner: VibomonitorMetafileWatcherHandle | null = null;
  let _running = false;

  function dispatch(event: VibomonitorMetafileChangeEvent): void {
    if (event.type === "delete" && repositories) {
      // Fire-and-forget so listener dispatch is never stalled by a DB
      // round-trip. Errors are captured inside handleUnlinkEvent via the
      // logger and never escape as unhandled rejections.
      void handleUnlinkEvent(event, repositories, {
        ...unlinkOptions,
        logger,
      });
    }
    for (const listener of listeners) {
      try {
        listener(event);
      } catch (err) {
        if (process.env.NODE_ENV !== "production") {
          // eslint-disable-next-line no-console
          console.error("[watcher-service] listener threw", err);
        }
      }
    }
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
      _running = true;
      inner = createVibomonitorMetafileWatcher({
        workspaceRoot,
        debounceMs,
        stabilityThresholdMs,
        extraIgnoreBasenames,
        ensureVibomonitorDir,
        includeUnknown,
        onChange: dispatch,
      });
      try {
        await inner.ready();
      } catch (err) {
        _running = false;
        inner = null;
        throw err;
      }
    },

    async stop(): Promise<void> {
      if (!_running && !inner) return;
      _running = false;
      const h = inner;
      inner = null;
      listeners.clear();
      if (h) {
        try {
          await h.close();
        } catch (err) {
          logger?.("[watcher-service] error during close", err);
        }
      }
    },

    on(listener: VibomonitorMetafileChangeListener): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    registerWithProcessSignals(): () => void {
      const self = this;
      let exiting = false;

      async function onSignal(signal: string): Promise<void> {
        if (exiting) return;
        exiting = true;
        logger?.(`[watcher-service] received ${signal}; stopping watcher`);
        try {
          await self.stop();
        } catch (err) {
          logger?.("[watcher-service] stop failed during signal handler", err);
        }
      }

      const termHandler = () => { void onSignal("SIGTERM"); };
      const intHandler  = () => { void onSignal("SIGINT"); };

      process.on("SIGTERM", termHandler);
      process.on("SIGINT",  intHandler);

      return () => {
        process.off("SIGTERM", termHandler);
        process.off("SIGINT", intHandler);
      };
    },
  };
}

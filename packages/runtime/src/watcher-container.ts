/**
 * Dependency-injection container for the Vibonitor watcher service.
 *
 * Mirrors the shape of `container.ts` (RuntimePlatform DI) so the two
 * singletons can be managed independently while following the same lifecycle
 * discipline:
 *
 *   1. `registerWatcherService(factory)` — called once during app bootstrap
 *      (server startup hook, Electron main-process entry, or test harness).
 *   2. `getWatcherService()` — awaited by any consumer; lazily starts the
 *      underlying chokidar instance on first call.
 *   3. `resetWatcherService()` — stops the watcher, calls `stop()` on the
 *      current instance, and clears the slot. Used by tests and hot-reload.
 *
 * The "starts with the process and shuts down cleanly" contract is fulfilled
 * in two complementary ways:
 *
 *   - `getWatcherService()` calls `start()` on the resolved handle so any
 *     caller that awaits it gets a live, ready watcher.
 *   - `registerWithProcessSignals()` (on the `WatcherServiceHandle`) wires
 *     SIGTERM + SIGINT → `stop()`. Bootstrap code should call it immediately
 *     after `await getWatcherService()` so the process always exits cleanly
 *     without leaving stale chokidar fd handles behind.
 *
 * The globalThis symbol protects against the module being duplicated by a
 * bundler (Next.js dual server/client graphs) — same technique as the
 * RuntimePlatform container.
 */

import type { WatcherServiceHandle } from "./watcher-service";

export type WatcherServiceFactory = () =>
  | WatcherServiceHandle
  | Promise<WatcherServiceHandle>;

export interface WatcherRegisterOptions {
  /**
   * When `true`, silently replaces an existing registration instead of
   * throwing. For hot-reload in dev; leave `false` in production.
   */
  force?: boolean;
}

type WatcherContainerState = {
  factory: WatcherServiceFactory | null;
  /** Resolved + started instance (after first `getWatcherService()` resolves). */
  instance: WatcherServiceHandle | null;
  /** In-flight resolution shared across concurrent callers. */
  pending: Promise<WatcherServiceHandle> | null;
};

const WATCHER_KEY = Symbol.for("vibonitor.runtime.watcher.container");

type GlobalWithWatcher = typeof globalThis & {
  [WATCHER_KEY]?: WatcherContainerState;
};

function getWatcherState(): WatcherContainerState {
  const g = globalThis as GlobalWithWatcher;
  if (!g[WATCHER_KEY]) {
    g[WATCHER_KEY] = { factory: null, instance: null, pending: null };
  }
  return g[WATCHER_KEY];
}

/**
 * Install the factory that builds the active `WatcherServiceHandle`. Must be
 * called before any consumer awaits `getWatcherService()`.
 *
 * @throws `WatcherAlreadyRegisteredError` if a factory is already installed
 *   and `options.force` is not `true`.
 */
export function registerWatcherService(
  factory: WatcherServiceFactory,
  options: WatcherRegisterOptions = {}
): void {
  const state = getWatcherState();
  if (state.factory && !options.force) {
    throw new WatcherAlreadyRegisteredError();
  }
  state.factory = factory;
  state.instance = null;
  state.pending = null;
}

/**
 * Resolve and start the active watcher service. Throws
 * `WatcherNotRegisteredError` if no factory has been installed.
 *
 * The first call creates the handle via the factory and calls `start()` on
 * it; subsequent calls return the same instance. Concurrent callers share a
 * single factory invocation and a single `start()` call.
 */
export async function getWatcherService(): Promise<WatcherServiceHandle> {
  const state = getWatcherState();
  if (state.instance) return state.instance;
  if (state.pending) return state.pending;
  if (!state.factory) throw new WatcherNotRegisteredError();

  const pending = Promise.resolve(state.factory()).then(async (handle) => {
    await handle.start();
    state.instance = handle;
    state.pending = null;
    return handle;
  });
  state.pending = pending;
  return pending;
}

/**
 * Synchronous accessor for hot paths that know the watcher is already
 * resolved (e.g. after `await getWatcherService()` during bootstrap).
 * Returns `null` when the service has not yet been resolved.
 */
export function peekWatcherService(): WatcherServiceHandle | null {
  return getWatcherState().instance;
}

/** `true` iff a factory or a resolved instance is present in the slot. */
export function hasWatcherService(): boolean {
  const state = getWatcherState();
  return Boolean(state.instance || state.factory);
}

/**
 * Stop the active watcher, call `stop()` on it, and clear the slot.
 * Intended for tests and hot-reload teardown; production watchers live for
 * the lifetime of the process.
 */
export async function resetWatcherService(): Promise<void> {
  const state = getWatcherState();
  // Wait out any in-flight start before stopping, so we never call stop()
  // on a watcher that has not finished its initial chokidar scan.
  if (state.pending) {
    try {
      await state.pending;
    } catch {
      // start() failed — the slot is already being cleaned up; proceed.
    }
  }
  const instance = state.instance;
  state.factory = null;
  state.instance = null;
  state.pending = null;
  if (instance) {
    await instance.stop();
  }
}

// ---------------------------------------------------------------------------
// Error types
// ---------------------------------------------------------------------------

export class WatcherNotRegisteredError extends Error {
  readonly code = "WATCHER_NOT_REGISTERED" as const;
  constructor() {
    super(
      "No watcher service factory has been registered. " +
        "Call registerWatcherService() before getWatcherService()."
    );
    this.name = "WatcherNotRegisteredError";
  }
}

export class WatcherAlreadyRegisteredError extends Error {
  readonly code = "WATCHER_ALREADY_REGISTERED" as const;
  constructor() {
    super(
      "A watcher service factory is already registered. " +
        "Pass { force: true } to registerWatcherService() to replace it."
    );
    this.name = "WatcherAlreadyRegisteredError";
  }
}

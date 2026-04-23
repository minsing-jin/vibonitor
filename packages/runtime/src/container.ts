/**
 * Dependency-injection container for the Vibonitor runtime-abstraction layer.
 *
 * The container is deliberately tiny: a single module-level slot that holds
 * the *factory* (not the instance) for the active `RuntimePlatform`. UI code
 * calls `getRuntimePlatform()` lazily, which ensures no platform-specific
 * work happens at import time — important for Next.js which runs modules
 * both on the server (SSR) and in the browser, and for the Electron
 * renderer which loads the same bundle but with a richer `window`.
 *
 * The API is shaped around three lifecycles:
 *   - `registerRuntimePlatform(factory)` — called once during app bootstrap.
 *   - `getRuntimePlatform()` — awaited by any consumer (hooks, services).
 *   - `resetRuntimePlatform()` — used by tests and hot-reload teardown.
 *
 * Double registration is a hard error: the DI slot represents a process-wide
 * singleton, so silent replacement would mask bugs (e.g. two adapters racing
 * to register on the same page).
 */

import type { RuntimePlatform } from "./contracts/platform";
import {
  RuntimeAlreadyRegisteredError,
  RuntimeNotRegisteredError
} from "./errors";

export type RuntimePlatformFactory = () =>
  | RuntimePlatform
  | Promise<RuntimePlatform>;

type ContainerState = {
  factory: RuntimePlatformFactory | null;
  /** Cached resolved instance (after first getRuntimePlatform resolves). */
  instance: RuntimePlatform | null;
  /** In-flight resolution so concurrent callers share a single factory call. */
  pending: Promise<RuntimePlatform> | null;
};

// Using a symbol on globalThis protects against the module being duplicated by
// a bundler (e.g. Next.js dual server/client graphs).
const CONTAINER_KEY = Symbol.for("vibonitor.runtime.container");

type GlobalWithContainer = typeof globalThis & {
  [CONTAINER_KEY]?: ContainerState;
};

function getState(): ContainerState {
  const g = globalThis as GlobalWithContainer;
  if (!g[CONTAINER_KEY]) {
    g[CONTAINER_KEY] = { factory: null, instance: null, pending: null };
  }
  return g[CONTAINER_KEY];
}

export interface RegisterOptions {
  /**
   * When true, silently replace an existing registration instead of throwing.
   * Intended for hot-reload in dev; production code should leave this false.
   */
  force?: boolean;
}

/**
 * Install the factory that builds the active runtime platform. Must be called
 * before any consumer awaits `getRuntimePlatform()`.
 */
export function registerRuntimePlatform(
  factory: RuntimePlatformFactory,
  options: RegisterOptions = {}
): void {
  const state = getState();
  if (state.factory && !options.force) {
    throw new RuntimeAlreadyRegisteredError();
  }
  state.factory = factory;
  state.instance = null;
  state.pending = null;
}

/**
 * Resolve the active runtime platform. Throws
 * `RuntimeNotRegisteredError` if no factory has been installed.
 */
export async function getRuntimePlatform(): Promise<RuntimePlatform> {
  const state = getState();
  if (state.instance) return state.instance;
  if (state.pending) return state.pending;
  if (!state.factory) throw new RuntimeNotRegisteredError();

  const pending = Promise.resolve(state.factory()).then((instance) => {
    state.instance = instance;
    state.pending = null;
    return instance;
  });
  state.pending = pending;
  return pending;
}

/**
 * Synchronous accessor for hot paths that *know* the runtime is already
 * resolved (e.g. after an initial `await getRuntimePlatform()`).
 */
export function peekRuntimePlatform(): RuntimePlatform | null {
  return getState().instance;
}

export function hasRuntimePlatform(): boolean {
  const state = getState();
  return Boolean(state.instance || state.factory);
}

/**
 * Release the active runtime, calling its optional `dispose()` hook. Intended
 * for tests and teardown; production runtimes live for the lifetime of the
 * process.
 */
export async function resetRuntimePlatform(): Promise<void> {
  const state = getState();
  const instance = state.instance;
  state.factory = null;
  state.instance = null;
  state.pending = null;
  if (instance?.dispose) {
    await instance.dispose();
  }
}

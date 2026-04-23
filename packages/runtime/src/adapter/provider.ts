/**
 * Runtime provider / factory facade.
 *
 * `getRuntime()` is the high-level entry point the shared UI bundle calls to
 * obtain a capability-wrapped `RuntimeAdapter` without caring whether the
 * process is the browser, an Electron renderer, a Next.js SSR host or the
 * Node test harness. It layers three behaviours on top of the existing
 * `container.ts` (platform DI) and `buildRuntimeAdapter` (capability wrapper):
 *
 *   1. Auto-detection via {@link detectRuntime} — picks the right adapter
 *      factory (`createDesktopRuntimePlatform` vs `createWebRuntimePlatform`)
 *      when the caller does not specify one.
 *   2. Dependency-injection overrides — tests and feature-specific bootstraps
 *      can hand in a pre-built `RuntimeAdapter`, a `RuntimePlatform`, or a
 *      factory, and they win over auto-detection in that order.
 *   3. Singleton caching — repeated `getRuntime()` calls return the same
 *      adapter instance; `resetRuntime()` disposes it and clears every
 *      override so the next call re-detects cleanly.
 *
 * The provider deliberately delegates platform lifecycle to the existing
 * `container.ts` slot so legacy code that still calls `getRuntimePlatform()`
 * sees the same resolved instance (see `apps/web/lib/runtime.ts`).
 */

import {
  createDesktopRuntimePlatform,
  type DesktopRuntimeOptions
} from "../adapters/desktop";
import { createMemoryIpcBus } from "../adapters/memory-ipc";
import {
  createWebRuntimePlatform,
  type WebRuntimeOptions
} from "../adapters/web";
import {
  getRuntimePlatform,
  hasRuntimePlatform,
  registerRuntimePlatform,
  resetRuntimePlatform
} from "../container";
import type { RuntimeKind, RuntimePlatform } from "../contracts/platform";
import { detectRuntime, type DetectedRuntime } from "./detect";
import {
  buildRuntimeAdapter,
  type RuntimeAdapter,
  type RuntimeAdapterOverrides
} from "./types";

export interface GetRuntimeOptions {
  /** Skip auto-detection and build an adapter for this kind instead. */
  forceKind?: RuntimeKind;
  /**
   * DI: return this pre-built adapter verbatim. Does NOT populate the cache
   * so callers retain full lifecycle control — useful when a feature test
   * wants a one-off adapter without polluting module state.
   */
  adapter?: RuntimeAdapter;
  /**
   * DI: wrap this pre-built platform through `buildRuntimeAdapter` and
   * return it. Also bypasses the cache, for the same reason as `adapter`.
   */
  platform?: RuntimePlatform;
  /** Passed to `createWebRuntimePlatform` when a web adapter is auto-built. */
  web?: WebRuntimeOptions;
  /** Passed to `createDesktopRuntimePlatform` when a desktop adapter is auto-built. */
  desktop?: DesktopRuntimeOptions;
  /** Capability-level overrides applied after the adapter is built. */
  capabilities?: RuntimeAdapterOverrides;
}

type ProviderFactory = () => RuntimeAdapter | Promise<RuntimeAdapter>;

interface ProviderState {
  /** Cached adapter after the first successful auto-detect / factory run. */
  adapter: RuntimeAdapter | null;
  /** In-flight adapter resolution; shared between concurrent callers. */
  pending: Promise<RuntimeAdapter> | null;
  /** Adapter installed via {@link setRuntime}. Wins over auto-detection. */
  overrideAdapter: RuntimeAdapter | null;
  /** Factory installed via {@link setRuntimeFactory}. Wins over auto-detection. */
  overrideFactory: ProviderFactory | null;
  /** Last {@link detectRuntime} result — surfaced for telemetry / dev logs. */
  lastDetection: DetectedRuntime | null;
}

// Symbol on `globalThis` so Next.js' dual server/client module graphs share
// the same provider state (mirrors the approach in `container.ts`).
const PROVIDER_KEY = Symbol.for("vibonitor.runtime.provider");

type GlobalWithProvider = typeof globalThis & {
  [PROVIDER_KEY]?: ProviderState;
};

function state(): ProviderState {
  const g = globalThis as GlobalWithProvider;
  if (!g[PROVIDER_KEY]) {
    g[PROVIDER_KEY] = {
      adapter: null,
      pending: null,
      overrideAdapter: null,
      overrideFactory: null,
      lastDetection: null
    };
  }
  return g[PROVIDER_KEY]!;
}

function buildPlatformForKind(
  kind: RuntimeKind,
  options: GetRuntimeOptions
): RuntimePlatform {
  if (kind === "desktop") {
    return createDesktopRuntimePlatform(options.desktop);
  }
  if (kind === "test") {
    // Reuse the web adapter machinery but hand it a deterministic in-memory
    // bus and a "test" mode label, so the shape of the returned contract is
    // identical to the browser path (critical for API-parity assertions).
    const base = createWebRuntimePlatform({
      ...options.web,
      mode: "test",
      ipc: options.web?.ipc ?? createMemoryIpcBus({ label: "test" })
    });
    return {
      ...base,
      info: { ...base.info, kind: "test", adapter: "test:memory" }
    };
  }
  return createWebRuntimePlatform(options.web);
}

/**
 * Install a pre-built adapter. Subsequent `getRuntime()` calls without DI
 * options return this instance until `resetRuntime()` is invoked.
 */
export function setRuntime(adapter: RuntimeAdapter): void {
  const s = state();
  s.overrideAdapter = adapter;
  s.overrideFactory = null;
  s.adapter = null;
  s.pending = null;
}

/**
 * Install a factory that produces the adapter lazily on the first call.
 * Clears any previously-cached adapter so the factory runs once on next use.
 */
export function setRuntimeFactory(factory: ProviderFactory): void {
  const s = state();
  s.overrideFactory = factory;
  s.overrideAdapter = null;
  s.adapter = null;
  s.pending = null;
}

/** Synchronous peek at the cached adapter, or null if none resolved yet. */
export function peekRuntime(): RuntimeAdapter | null {
  return state().adapter;
}

/** True when an adapter is either cached, overridden, or resolvable. */
export function hasRuntime(): boolean {
  const s = state();
  return Boolean(
    s.adapter || s.overrideAdapter || s.overrideFactory || hasRuntimePlatform()
  );
}

/** The last auto-detection result, or null if no detection has run yet. */
export function getLastDetection(): DetectedRuntime | null {
  return state().lastDetection;
}

/**
 * Dispose the cached adapter (if any), clear all overrides, and reset the
 * underlying container slot. Intended for tests and hot-reload teardown.
 */
export async function resetRuntime(): Promise<void> {
  const s = state();
  const cached = s.adapter;
  s.adapter = null;
  s.pending = null;
  s.overrideAdapter = null;
  s.overrideFactory = null;
  s.lastDetection = null;
  if (cached?.dispose) {
    try {
      await cached.dispose();
    } catch {
      // Reset is best-effort — a misbehaving dispose must not break teardown.
    }
  }
  await resetRuntimePlatform();
}

/**
 * Resolve (and cache) the active `RuntimeAdapter`.
 *
 * Precedence:
 *   1. `options.adapter`  — verbatim, not cached
 *   2. `options.platform` — wrapped and returned, not cached
 *   3. `setRuntime(...)`  — cached
 *   4. `setRuntimeFactory(...)` — invoked once, cached
 *   5. Existing container registration (legacy `registerRuntimePlatform`)
 *   6. Auto-detection via `detectRuntime()` + appropriate factory
 */
export async function getRuntime(
  options: GetRuntimeOptions = {}
): Promise<RuntimeAdapter> {
  const s = state();

  if (options.adapter) {
    return options.adapter;
  }
  if (options.platform) {
    return buildRuntimeAdapter(options.platform, options.capabilities);
  }

  if (s.adapter) return s.adapter;
  if (s.pending) return s.pending;

  const pending = (async (): Promise<RuntimeAdapter> => {
    if (s.overrideAdapter) {
      return s.overrideAdapter;
    }
    if (s.overrideFactory) {
      return Promise.resolve(s.overrideFactory());
    }

    if (hasRuntimePlatform()) {
      const platform = await getRuntimePlatform();
      return buildRuntimeAdapter(platform, options.capabilities);
    }

    const detection = detectRuntime();
    s.lastDetection = detection;
    const kind = options.forceKind ?? detection.kind;
    const platform = buildPlatformForKind(kind, options);

    // Register through the container (force=true to survive prior test state)
    // so legacy callers that still use `getRuntimePlatform()` see the same
    // instance the provider hands out.
    registerRuntimePlatform(() => platform, { force: true });
    await getRuntimePlatform();

    return buildRuntimeAdapter(platform, options.capabilities);
  })().then((adapter) => {
    s.adapter = adapter;
    s.pending = null;
    return adapter;
  });

  s.pending = pending;
  return pending;
}

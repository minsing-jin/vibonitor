/**
 * Runtime-detection helper.
 *
 * App bootstrap has to decide whether to call `createDesktopRuntimePlatform`
 * or `createWebRuntimePlatform` (see `../adapters/*`). The detection here
 * inspects runtime globals — never imports platform-specific modules — so it
 * is safe to call from any bundle (browser, Electron renderer, Node SSR, the
 * tsx smoke tests).
 *
 * The function is deliberately conservative: when signals are ambiguous it
 * falls back to `"web"` because the web adapter gracefully degrades (fetch
 * bus missing → fs/terminal contracts reject with explicit errors), whereas
 * the desktop adapter hard-requires `window.vibonitor` to be present.
 */

import type { RuntimeKind } from "../contracts/platform";
import type { VibonitorDesktopWindowBridge } from "../adapters/desktop";

export type ElectronProcessKind = "main" | "renderer";

export interface DetectedRuntime {
  /** Best-effort mapping to the `RuntimeKind` used by `RuntimePlatform.info`. */
  kind: RuntimeKind;
  /** Running inside the Electron renderer with the preload bridge exposed. */
  isDesktop: boolean;
  /** Running inside a plain browser window (no Electron bridge). */
  isBrowser: boolean;
  /** Running inside a Node host (SSR, Electron main, smoke tests). */
  isNode: boolean;
  /** Running inside a test harness (Vitest / tsx smoke / NODE_ENV=test). */
  isTest: boolean;
  /** When inside Electron, which process we are on. */
  electronProcess: ElectronProcessKind | null;
  /** Reasoning trace — included in telemetry / dev logs, never rendered. */
  reason: string;
}

type GlobalLike = typeof globalThis & {
  window?: {
    vibonitor?: VibonitorDesktopWindowBridge;
    document?: unknown;
    navigator?: unknown;
  };
  document?: unknown;
  process?: NodeJS.Process & {
    versions?: NodeJS.ProcessVersions & { electron?: string };
    type?: string;
    env?: Record<string, string | undefined>;
  };
};

function hasElectronVersions(g: GlobalLike): boolean {
  return Boolean(g.process?.versions?.electron);
}

/** Heuristic — Electron main process has `process.type === undefined | "browser"`. */
function detectElectronProcess(g: GlobalLike): ElectronProcessKind | null {
  if (!hasElectronVersions(g)) return null;
  const hasWindow = typeof g.window !== "undefined";
  return hasWindow ? "renderer" : "main";
}

function detectIsTest(g: GlobalLike): boolean {
  const env = g.process?.env;
  if (!env) return false;
  return (
    env.NODE_ENV === "test" ||
    env.VITEST === "true" ||
    env.VITEST_WORKER_ID !== undefined ||
    env.VIBO_RUNTIME_KIND === "test"
  );
}

/**
 * Detect the runtime we are currently executing in. Safe to call repeatedly —
 * the result is derived from globals and does not mutate anything.
 */
export function detectRuntime(): DetectedRuntime {
  const g = globalThis as GlobalLike;
  const electronProcess = detectElectronProcess(g);
  const hasBridge = Boolean(g.window?.vibonitor);
  const hasWindow = typeof g.window !== "undefined";
  const hasDocument =
    typeof g.document !== "undefined" || typeof g.window?.document !== "undefined";
  const isNode =
    typeof g.process !== "undefined" &&
    typeof g.process.versions?.node === "string";
  const isTest = detectIsTest(g);

  const forcedKind = g.process?.env?.VIBO_RUNTIME_KIND as RuntimeKind | undefined;
  if (forcedKind === "web" || forcedKind === "desktop" || forcedKind === "test") {
    return {
      kind: forcedKind,
      isDesktop: forcedKind === "desktop",
      isBrowser: forcedKind === "web" && hasWindow,
      isNode,
      isTest: forcedKind === "test" || isTest,
      electronProcess,
      reason: `forced by env VIBO_RUNTIME_KIND="${forcedKind}"`
    };
  }

  if (electronProcess === "renderer" || hasBridge) {
    return {
      kind: "desktop",
      isDesktop: true,
      isBrowser: false,
      isNode,
      isTest,
      electronProcess,
      reason: hasBridge
        ? "window.vibonitor bridge present"
        : "process.versions.electron present in renderer"
    };
  }

  if (electronProcess === "main") {
    return {
      kind: "desktop",
      isDesktop: true,
      isBrowser: false,
      isNode: true,
      isTest,
      electronProcess,
      reason: "process.versions.electron present without window"
    };
  }

  if (hasWindow && hasDocument) {
    return {
      kind: "web",
      isDesktop: false,
      isBrowser: true,
      isNode,
      isTest,
      electronProcess: null,
      reason: "window + document globals (browser)"
    };
  }

  if (isTest) {
    return {
      kind: "test",
      isDesktop: false,
      isBrowser: false,
      isNode,
      isTest: true,
      electronProcess: null,
      reason: "NODE_ENV=test or Vitest globals"
    };
  }

  return {
    kind: "web",
    isDesktop: false,
    isBrowser: false,
    isNode,
    isTest,
    electronProcess: null,
    reason: "fallback — no desktop or browser signals, defaulting to web"
  };
}

/** Shorthand for callers that only need the `RuntimeKind` discriminator. */
export function detectRuntimeKind(): RuntimeKind {
  return detectRuntime().kind;
}

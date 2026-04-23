/**
 * Runtime DI bootstrap for the shared Next.js UI bundle.
 *
 * The same bundle is shipped to two hosts:
 *   1. The browser, where `apps/web` serves the bundle and platform
 *      capabilities are routed to Next.js route handlers.
 *   2. The Electron renderer, where `apps/desktop` loads the same bundle
 *      but exposes a richer `window.vibonitor` bridge from the preload.
 *
 * This module is the single dependency-injection seam that chooses between
 * the two adapters. Feature code (hooks, pages, services) never imports an
 * adapter directly — it calls `getRuntimePlatform()` from
 * `@vibonitor/runtime` and gets whichever platform was registered here.
 *
 * `ensureRuntimeBootstrapped()` is idempotent and safe to call from any
 * component or server module; it short-circuits after the first call.
 */

// Import from per-capability subpaths only — the top-level `@vibonitor/runtime`
// barrel transitively pulls in the node-only watcher service (chokidar,
// `node:fs`, `node:path`) which webpack cannot bundle for the browser. The
// subpaths below are browser-safe.
import {
  hasRuntimePlatform,
  registerRuntimePlatform,
} from "@vibonitor/runtime/container";
import type { RuntimePlatform } from "@vibonitor/runtime/contracts";
import { createWebRuntimePlatform } from "@vibonitor/runtime/adapters/web";
import { createDesktopRuntimePlatform } from "@vibonitor/runtime/adapters/desktop";

type GlobalWithBridge = typeof globalThis & {
  window?: {
    vibonitor?: { runtime?: string };
  };
};

function detectDesktop(): boolean {
  const g = globalThis as GlobalWithBridge;
  return g.window?.vibonitor?.runtime === "desktop";
}

function buildPlatform(): RuntimePlatform {
  if (detectDesktop()) {
    return createDesktopRuntimePlatform();
  }
  return createWebRuntimePlatform();
}

/**
 * Install the runtime platform factory exactly once per process. The factory
 * is lazy — the adapter is only constructed the first time UI code awaits
 * `getRuntimePlatform()`, so SSR rendering never reaches `window.*`.
 */
export function ensureRuntimeBootstrapped(): void {
  if (hasRuntimePlatform()) return;
  registerRuntimePlatform(buildPlatform);
}

// Kick the bootstrap as a side effect of importing this module so any client
// entrypoint that imports it picks up the DI wiring for free. Importers that
// want finer control can skip this module and call
// `registerRuntimePlatform(...)` themselves.
ensureRuntimeBootstrapped();

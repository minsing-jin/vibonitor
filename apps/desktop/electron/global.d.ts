/**
 * Ambient declaration that makes `window.vibonitor` type-safe inside the
 * shared Next.js UI bundle once the desktop preload has attached it.
 *
 * The web runtime deliberately leaves `window.vibonitor` undefined — UI code
 * that wants to branch on runtime should do
 *
 *     const runtime = globalThis.window?.vibonitor?.runtime ?? "web";
 *
 * rather than importing Electron APIs directly. This declaration is
 * re-exported from `apps/web`'s ambient-types include path so the desktop
 * shell remains the single source of truth for the preload bridge shape.
 */

import type {
  VibonitorDesktopBridge,
  VibonitorDesktopIpcBridge
} from "./types";

declare global {
  interface Window {
    /**
     * Present only in the Electron renderer. Injected by the desktop
     * preload (`apps/desktop/electron/preload.ts`). Undefined in the web
     * runtime; feature-detect before use.
     */
    vibonitor?: VibonitorDesktopBridge;
  }
}

// Re-exported so downstream code can grab the bridge type without depending
// on the desktop workspace directly — the shared runtime package has its own
// structural `VibonitorDesktopIpcBridge` that stays compatible with this one.
export type { VibonitorDesktopIpcBridge };

export {};

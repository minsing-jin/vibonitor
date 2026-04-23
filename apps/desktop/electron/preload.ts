/**
 * Vibonitor desktop shell — preload bridge.
 *
 * Runs in an isolated world with `contextIsolation: true`. The preload's
 * surface is intentionally tiny:
 *   - `window.vibonitor` — read-only metadata so the shared UI bundle can
 *     feature-detect desktop mode without importing Electron APIs.
 *   - `window.vibonitor.ipc` — a typed invoke/subscribe bridge that routes
 *     traffic to the main-process IPC router installed in `main.ts`.
 *
 * Every call on `ipc.invoke` / `ipc.subscribe` must match the desktop
 * channel allow-list (`runtime/fs.*`, `runtime/terminal.*`). The preload
 * is the one place where renderer-origin channels are validated before
 * they reach the main process, so adding a new capability is deliberately
 * a two-step change (allow-list here + handler on the main side).
 */

import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";

import { isAllowedDesktopIpcChannel } from "./ipc/router";
import type {
  VibonitorDesktopBridge,
  VibonitorDesktopIpcBridge
} from "./types";

/**
 * Narrow, renderer-safe assertion helper. Throwing here surfaces as a
 * `RuntimeError("IPC_INVOKE_FAILED")` on the renderer adapter because the
 * runtime layer wraps every rejected invoke in a typed error.
 */
function assertAllowedChannel(channel: unknown): asserts channel is string {
  if (typeof channel !== "string" || !isAllowedDesktopIpcChannel(channel)) {
    throw new Error(
      `[vibonitor/desktop] renderer attempted to reach non-allowed IPC channel "${String(
        channel
      )}"`
    );
  }
}

/**
 * Thin IPC bridge consumed by the renderer-side `@vibonitor/runtime` desktop
 * adapter. Every invoke is guarded by the channel allow-list, every
 * subscribe is wrapped so a misbehaving listener cannot take down the
 * bridge.
 */
const ipcBridge: VibonitorDesktopIpcBridge = {
  invoke(channel, payload) {
    assertAllowedChannel(channel);
    return ipcRenderer.invoke(channel, payload);
  },
  subscribe(channel, handler) {
    assertAllowedChannel(channel);
    const listener = (_event: IpcRendererEvent, payload: unknown) => {
      try {
        handler(payload as never);
      } catch (err) {
        // Misbehaving renderer subscribers must not take down the bridge.
        // eslint-disable-next-line no-console
        console.error(
          `[vibonitor/desktop] subscriber for "${channel}" threw`,
          err
        );
      }
    };
    ipcRenderer.on(channel, listener);
    return () => {
      ipcRenderer.removeListener(channel, listener);
    };
  }
};

const bridge: VibonitorDesktopBridge = Object.freeze({
  runtime: "desktop",
  platform: process.platform,
  arch: process.arch,
  mode:
    (process.env.VIBONITOR_DESKTOP_MODE?.toLowerCase() === "production"
      ? "production"
      : "development"),
  versions: Object.freeze({
    electron: process.versions.electron ?? "",
    chrome: process.versions.chrome ?? "",
    node: process.versions.node ?? ""
  }),
  ipc: Object.freeze(ipcBridge)
});

try {
  contextBridge.exposeInMainWorld("vibonitor", bridge);
} catch (err) {
  // Failing loudly in preload would leave a blank renderer; log instead so the
  // dev can see the trace in Electron's terminal output while still letting
  // the Next.js bundle boot.
  // eslint-disable-next-line no-console
  console.error("[vibonitor/desktop] failed to expose preload bridge", err);
}

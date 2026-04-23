/**
 * Desktop adapter for the Vibonitor runtime layer.
 *
 * The desktop shell (Electron) loads the same Next.js UI bundle as `apps/web`,
 * so this adapter also runs in the renderer — it just talks to a richer IPC
 * bridge exposed by the preload (`window.vibonitor.ipc`) instead of making
 * HTTP requests to a Next.js route handler.
 *
 * The adapter intentionally does NOT import `electron`. It only reaches for
 * the contextBridge-exposed object shape, so the shared UI bundle stays
 * usable in environments where the bridge is absent (tests, SSR, dev).
 */

import type { Unsubscribe } from "../contracts/common";
import type { IpcContract, IpcSubscriber } from "../contracts/ipc";
import type { RuntimeMode, RuntimePlatform } from "../contracts/platform";
import { RuntimeError } from "../errors";
import { createFsOverIpc } from "./fs-over-ipc";
import { createTerminalOverIpc } from "./terminal-over-ipc";

/**
 * Public shape of the IPC bridge the Electron preload exposes to the
 * renderer. Keeping this interface inside the runtime package means
 * `apps/desktop/electron/preload.ts` can implement it against the same
 * contract the renderer consumes.
 *
 * The bridge is the same bidirectional shape every renderer-side `IpcContract`
 * exposes, minus `handle()` — only the main process is allowed to register
 * handlers, so the bridge never surfaces that API.
 */
export interface VibonitorDesktopIpcBridge {
  invoke<Req = unknown, Res = unknown>(
    channel: string,
    payload: Req
  ): Promise<Res>;
  subscribe<T = unknown>(
    channel: string,
    handler: (event: T) => void
  ): Unsubscribe;
  close?(): Promise<void>;
}

export interface VibonitorDesktopWindowBridge {
  runtime: "desktop";
  platform: NodeJS.Platform;
  arch: string;
  mode: "development" | "production";
  /** Optional IPC bridge — populated once the preload has IPC plumbing. */
  ipc?: VibonitorDesktopIpcBridge;
}

export interface DesktopRuntimeOptions {
  mode?: RuntimeMode;
  /**
   * Injected bridge, primarily for tests. When omitted the adapter reads
   * `window.vibonitor` at call-time. Throwing is deferred until an operation
   * is actually attempted so importing the adapter never crashes SSR.
   */
  bridge?: VibonitorDesktopWindowBridge;
  terminalSupported?: boolean;
}

type GlobalWithBridge = typeof globalThis & {
  window?: {
    vibonitor?: VibonitorDesktopWindowBridge;
  };
};

function resolveBridge(
  injected?: VibonitorDesktopWindowBridge
): VibonitorDesktopWindowBridge | null {
  if (injected) return injected;
  const g = globalThis as GlobalWithBridge;
  const bridge = g.window?.vibonitor;
  return bridge ?? null;
}

/**
 * Lift the preload-exposed bridge to an `IpcContract`. If the bridge has no
 * `ipc` object (preload still on the MVP scaffold), every invoke rejects
 * with `IPC_BRIDGE_MISSING`, which is more actionable than a silent stub.
 */
export function createDesktopIpcBus(
  bridge: VibonitorDesktopWindowBridge | null
): IpcContract {
  const ipc = bridge?.ipc;
  const subscribers = new Map<string, Set<IpcSubscriber>>();

  function subscribe<T>(channel: string, handler: IpcSubscriber<T>): Unsubscribe {
    if (!ipc) {
      // Return a disposer that is a no-op so callers do not have to special
      // case the "no bridge yet" state — the payload events will simply
      // never fire.
      return () => {};
    }
    let set = subscribers.get(channel);
    if (!set) {
      set = new Set();
      subscribers.set(channel, set);
      ipc.subscribe(channel, (event) => {
        const listeners = subscribers.get(channel);
        if (!listeners) return;
        for (const l of listeners) l(event);
      });
    }
    set.add(handler as IpcSubscriber);
    return () => {
      const listeners = subscribers.get(channel);
      if (!listeners) return;
      listeners.delete(handler as IpcSubscriber);
      if (listeners.size === 0) subscribers.delete(channel);
    };
  }

  const bus: IpcContract = {
    mode: "renderer",
    async invoke<Req, Res>(channel: string, payload: Req): Promise<Res> {
      if (!ipc) {
        throw new RuntimeError(
          "IPC_BRIDGE_MISSING",
          `Desktop IPC bridge is not available — cannot invoke "${channel}". Make sure the preload exposed window.vibonitor.ipc.`
        );
      }
      return ipc.invoke<Req, Res>(channel, payload);
    },
    subscribe,
    async close() {
      subscribers.clear();
      await ipc?.close?.();
    }
  };
  return bus;
}

export function createDesktopRuntimePlatform(
  options: DesktopRuntimeOptions = {}
): RuntimePlatform {
  const bridge = resolveBridge(options.bridge);
  const mode: RuntimeMode =
    options.mode ??
    (bridge?.mode === "production" ? "production" : "development");

  const ipc = createDesktopIpcBus(bridge);
  const fs = createFsOverIpc(ipc);
  const terminal = createTerminalOverIpc(ipc, {
    supported: options.terminalSupported ?? Boolean(bridge?.ipc)
  });

  return {
    info: {
      kind: "desktop",
      mode,
      platform: bridge?.platform ?? "browser",
      adapter: `desktop:${ipc.mode}`
    },
    fs,
    terminal,
    ipc,
    async dispose() {
      await ipc.close?.();
    }
  };
}

/**
 * Web adapter for the Vibonitor runtime layer.
 *
 * In the MVP the browser cannot reach the filesystem or spawn a PTY directly,
 * so the web adapter's job is twofold:
 *   1. Provide an `IpcContract` that routes `invoke()` over HTTP to Next.js
 *      route handlers under `/api/runtime/*`. The route handlers themselves
 *      are owned by the `apps/web` app; this package ships only the client
 *      side of that contract.
 *   2. Build the fs / terminal contracts on top of that IPC using the
 *      shared `fs-over-ipc` and `terminal-over-ipc` forwarders, so the
 *      on-the-wire channel names are identical to the desktop runtime.
 *
 * Subscribe/push channels use an injectable transport (`EventSource` by
 * default when running in the browser); callers can supply a custom one for
 * tests or for a Storybook environment with no backend.
 */

import type { Unsubscribe } from "../contracts/common";
import type { IpcContract, IpcSubscriber } from "../contracts/ipc";
import type { RuntimeMode, RuntimePlatform } from "../contracts/platform";
import { RuntimeError } from "../errors";
import { createFsOverIpc } from "./fs-over-ipc";
import { createMemoryIpcBus, type MemoryIpcBus } from "./memory-ipc";
import { createTerminalOverIpc } from "./terminal-over-ipc";

export interface WebRuntimeOptions {
  mode?: RuntimeMode;
  /**
   * Base URL of the server-side runtime router. Defaults to `/api/runtime`,
   * which matches the Next.js conventions used by `apps/web`.
   */
  baseUrl?: string;
  /**
   * Inject a pre-built IPC transport (tests, offline Storybook). When
   * omitted, a browser-side fetch transport is built automatically if
   * `window` exists, else a zero-handler in-memory bus is returned so
   * imports never throw.
   */
  ipc?: IpcContract;
  /** Whether terminals are supported — defaults to false in the web runtime. */
  terminalSupported?: boolean;
}

interface WebFetchIpcOptions {
  baseUrl: string;
}

function encodeChannelForUrl(channel: string): string {
  return channel.split("/").map(encodeURIComponent).join("/");
}

/**
 * IPC transport that POSTs every invoke to `<baseUrl>/<channel>` and consumes
 * subscriptions over Server-Sent Events. Kept in this module because its
 * semantics are web-specific; the desktop adapter never uses it.
 */
export function createFetchIpcBus(options: WebFetchIpcOptions): IpcContract {
  const { baseUrl } = options;
  const subscribers = new Map<string, Set<IpcSubscriber>>();
  const streams = new Map<string, EventSource>();

  async function invoke<Req, Res>(channel: string, payload: Req): Promise<Res> {
    if (typeof fetch !== "function") {
      throw new RuntimeError(
        "IPC_BRIDGE_MISSING",
        "Web runtime has no fetch() — cannot reach the server-side IPC router."
      );
    }
    const url = `${baseUrl}/${encodeChannelForUrl(channel)}`;
    let response: Response;
    try {
      response = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload ?? null)
      });
    } catch (err) {
      throw new RuntimeError(
        "IPC_INVOKE_FAILED",
        `Fetch to "${channel}" failed: ${
          err instanceof Error ? err.message : String(err)
        }`,
        err
      );
    }
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      throw new RuntimeError(
        "IPC_INVOKE_FAILED",
        `Channel "${channel}" returned HTTP ${response.status}: ${text || response.statusText}`
      );
    }
    if (response.status === 204) return undefined as Res;
    const contentType = response.headers.get("content-type") ?? "";
    if (contentType.includes("application/json")) {
      return (await response.json()) as Res;
    }
    return (await response.text()) as unknown as Res;
  }

  function subscribe<T>(channel: string, handler: IpcSubscriber<T>): Unsubscribe {
    let set = subscribers.get(channel);
    if (!set) {
      set = new Set();
      subscribers.set(channel, set);
    }
    set.add(handler as IpcSubscriber);

    // Lazily open one EventSource per channel and fan out to every listener.
    if (!streams.has(channel) && typeof EventSource !== "undefined") {
      const source = new EventSource(
        `${baseUrl}/${encodeChannelForUrl(channel)}?stream=1`
      );
      source.onmessage = (event: MessageEvent<string>) => {
        let parsed: unknown;
        try {
          parsed = JSON.parse(event.data);
        } catch {
          parsed = event.data;
        }
        const listeners = subscribers.get(channel);
        if (!listeners) return;
        for (const l of listeners) l(parsed);
      };
      source.onerror = () => {
        // Fall through silently — a reconnect will reopen the stream when
        // the next subscriber is added. We deliberately do not rethrow.
      };
      streams.set(channel, source);
    }

    return () => {
      const listeners = subscribers.get(channel);
      if (!listeners) return;
      listeners.delete(handler as IpcSubscriber);
      if (listeners.size === 0) {
        subscribers.delete(channel);
        const source = streams.get(channel);
        if (source) {
          source.close();
          streams.delete(channel);
        }
      }
    };
  }

  const bus: IpcContract = {
    mode: "web",
    invoke,
    subscribe,
    async close() {
      for (const source of streams.values()) source.close();
      streams.clear();
      subscribers.clear();
    }
  };

  return bus;
}

/**
 * Build a `RuntimePlatform` suitable for the Next.js browser runtime. The
 * returned object is consumed by `registerRuntimePlatform(() => ...)` during
 * app bootstrap.
 */
export function createWebRuntimePlatform(
  options: WebRuntimeOptions = {}
): RuntimePlatform {
  const mode: RuntimeMode =
    options.mode ??
    (typeof process !== "undefined" && process.env?.NODE_ENV === "production"
      ? "production"
      : "development");

  const ipc: IpcContract =
    options.ipc ??
    (typeof window !== "undefined"
      ? createFetchIpcBus({
          baseUrl: options.baseUrl ?? "/api/runtime"
        })
      : createMemoryIpcBus({ label: "web-ssr" }));

  const fs = createFsOverIpc(ipc);
  const terminal = createTerminalOverIpc(ipc, {
    supported: options.terminalSupported ?? false
  });

  return {
    info: {
      kind: "web",
      mode,
      platform: "browser",
      adapter: `web:${ipc.mode}`
    },
    fs,
    terminal,
    ipc,
    async dispose() {
      await ipc.close?.();
    }
  };
}

// Re-export the memory bus factory so tests and Storybook can wire the web
// runtime against a zero-dependency in-memory bus without importing two
// modules.
export { createMemoryIpcBus, type MemoryIpcBus };

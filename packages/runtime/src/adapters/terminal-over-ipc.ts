/**
 * Generic `TerminalContract` implementation that forwards every operation
 * over an injected `IpcContract`. The desktop adapter uses this with the
 * Electron preload bridge; the web adapter will swap in a WebSocket-backed
 * IPC once the server-hosted PTY lands.
 *
 * Session handles are built on the renderer side: we subscribe to data /
 * exit push events and filter them by `sessionId` so multiple open
 * terminals share a single IPC stream without interleaving.
 */

import type { Unsubscribe } from "../contracts/common";
import type { IpcContract } from "../contracts/ipc";
import {
  TerminalIpcChannels,
  type TerminalContract,
  type TerminalDataEvent,
  type TerminalExitEvent,
  type TerminalSessionHandle,
  type TerminalSessionMeta,
  type TerminalSpawnOptions
} from "../contracts/terminal";
import { RuntimeError } from "../errors";

export interface TerminalOverIpcOptions {
  /** Whether the adapter should advertise `isSupported()`. Defaults to true. */
  supported?: boolean;
  /** Channel overrides for tests that run against a scoped bus. */
  channels?: Partial<typeof TerminalIpcChannels>;
}

export function createTerminalOverIpc(
  ipc: IpcContract,
  options: TerminalOverIpcOptions = {}
): TerminalContract {
  const supported = options.supported ?? true;
  const channels = { ...TerminalIpcChannels, ...options.channels };

  function buildHandle(meta: TerminalSessionMeta): TerminalSessionHandle {
    const dataListeners = new Set<(event: TerminalDataEvent) => void>();
    const exitListeners = new Set<(event: TerminalExitEvent) => void>();

    const dataUnsub: Unsubscribe = ipc.subscribe<TerminalDataEvent>(
      channels.dataEvent,
      (event) => {
        if (event.sessionId !== meta.id) return;
        for (const l of dataListeners) l(event);
      }
    );

    const exitUnsub: Unsubscribe = ipc.subscribe<TerminalExitEvent>(
      channels.exitEvent,
      (event) => {
        if (event.sessionId !== meta.id) return;
        for (const l of exitListeners) l(event);
      }
    );

    const handle: TerminalSessionHandle = {
      id: meta.id,
      meta,
      async write(data) {
        await ipc.invoke<{ sessionId: string; data: string }, void>(
          channels.write,
          { sessionId: meta.id, data }
        );
      },
      async resize(cols, rows) {
        await ipc.invoke<
          { sessionId: string; cols: number; rows: number },
          void
        >(channels.resize, { sessionId: meta.id, cols, rows });
      },
      async kill(signal) {
        await ipc.invoke<{ sessionId: string; signal?: string }, void>(
          channels.kill,
          { sessionId: meta.id, signal }
        );
      },
      onData(listener) {
        dataListeners.add(listener);
        return () => dataListeners.delete(listener);
      },
      onExit(listener) {
        exitListeners.add(listener);
        return () => exitListeners.delete(listener);
      },
      async scrollback(limit) {
        return ipc.invoke<
          { sessionId: string; limit?: number },
          string
        >(channels.scrollback, { sessionId: meta.id, limit });
      },
      async detach() {
        dataUnsub();
        exitUnsub();
        dataListeners.clear();
        exitListeners.clear();
        await ipc.invoke<{ sessionId: string }, void>(channels.detach, {
          sessionId: meta.id
        });
      }
    };
    return handle;
  }

  const terminal: TerminalContract = {
    isSupported() {
      return supported;
    },
    async spawn(spawnOptions: TerminalSpawnOptions) {
      if (!supported) {
        throw new RuntimeError(
          "FEATURE_UNAVAILABLE",
          "Terminal spawn is not supported in this runtime."
        );
      }
      const meta = await ipc.invoke<
        TerminalSpawnOptions,
        TerminalSessionMeta
      >(channels.spawn, spawnOptions);
      return buildHandle(meta);
    },
    async listSessions() {
      if (!supported) return [];
      return ipc.invoke<void, TerminalSessionMeta[]>(channels.list, undefined);
    },
    async attach(sessionId) {
      const meta = await ipc.invoke<
        { sessionId: string },
        TerminalSessionMeta
      >(channels.attach, { sessionId });
      if (!meta) {
        throw new RuntimeError(
          "SESSION_NOT_FOUND",
          `Terminal session "${sessionId}" does not exist or has already exited.`
        );
      }
      return buildHandle(meta);
    },
    async destroy(sessionId) {
      await ipc.invoke<{ sessionId: string }, void>(channels.destroy, {
        sessionId
      });
    }
  };
  return terminal;
}

/**
 * Generic `FsContract` implementation that forwards every operation over an
 * injected `IpcContract`. Used by both the web adapter (IPC = fetch bridge
 * to Next.js route handlers) and the desktop adapter (IPC = Electron
 * ipcRenderer bridge), which is why it lives alongside the contracts rather
 * than inside a specific runtime package.
 *
 * Keeping the forwarder generic means there is exactly one place to audit
 * when the FS contract changes — adapters only swap the transport, not the
 * plumbing.
 */

import type { Unsubscribe } from "../contracts/common";
import {
  FsIpcChannels,
  type FsContract,
  type FsDirEntry,
  type FsPath,
  type FsReadOptions,
  type FsStatResult,
  type FsWatchEvent,
  type FsWatchOptions,
  type FsWatcherHandle,
  type FsWriteOptions
} from "../contracts/fs";
import type { IpcContract } from "../contracts/ipc";

interface WatchStartRequest {
  path: FsPath;
  options: FsWatchOptions;
}
interface WatchStartResponse {
  watchId: string;
}
interface WatchStopRequest {
  watchId: string;
}
interface WatchEventEnvelope extends FsWatchEvent {
  watchId: string;
}

export interface FsOverIpcOptions {
  /**
   * Optional channel-name overrides. Tests use this to route traffic through
   * a scoped bus; production adapters rely on the canonical `FsIpcChannels`.
   */
  channels?: Partial<typeof FsIpcChannels>;
}

export function createFsOverIpc(
  ipc: IpcContract,
  options: FsOverIpcOptions = {}
): FsContract {
  const channels = { ...FsIpcChannels, ...options.channels };

  async function watch(
    path: FsPath,
    onEvent: (event: FsWatchEvent) => void,
    watchOptions: FsWatchOptions = {}
  ): Promise<FsWatcherHandle> {
    const { watchId } = await ipc.invoke<WatchStartRequest, WatchStartResponse>(
      channels.watchStart,
      { path, options: watchOptions }
    );

    const unsubscribe: Unsubscribe = ipc.subscribe<WatchEventEnvelope>(
      channels.watchEvent,
      (event) => {
        if (event.watchId !== watchId) return;
        onEvent({ type: event.type, path: event.path });
      }
    );

    let closed = false;
    return {
      async close() {
        if (closed) return;
        closed = true;
        unsubscribe();
        await ipc.invoke<WatchStopRequest, void>(channels.watchStop, {
          watchId
        });
      }
    };
  }

  const fs: FsContract = {
    async workspaceRoot() {
      return ipc.invoke<void, string>(channels.workspaceRoot, undefined);
    },
    async readFile(path, readOptions?: FsReadOptions) {
      return ipc.invoke<
        { path: FsPath; options?: FsReadOptions },
        string
      >(channels.readFile, { path, options: readOptions });
    },
    async readFileBytes(path) {
      return ipc.invoke<{ path: FsPath }, Uint8Array>(channels.readFileBytes, {
        path
      });
    },
    async writeFile(path, data, writeOptions?: FsWriteOptions) {
      await ipc.invoke<
        {
          path: FsPath;
          data: string | Uint8Array;
          options?: FsWriteOptions;
        },
        void
      >(channels.writeFile, { path, data, options: writeOptions });
    },
    async exists(path) {
      return ipc.invoke<{ path: FsPath }, boolean>(channels.exists, { path });
    },
    async stat(path) {
      return ipc.invoke<{ path: FsPath }, FsStatResult>(channels.stat, {
        path
      });
    },
    async readDir(path) {
      return ipc.invoke<{ path: FsPath }, FsDirEntry[]>(channels.readDir, {
        path
      });
    },
    async mkdirp(path) {
      await ipc.invoke<{ path: FsPath }, void>(channels.mkdirp, { path });
    },
    async remove(path, removeOptions?: { recursive?: boolean }) {
      await ipc.invoke<
        { path: FsPath; options?: { recursive?: boolean } },
        void
      >(channels.remove, { path, options: removeOptions });
    },
    async move(from, to) {
      await ipc.invoke<{ from: FsPath; to: FsPath }, void>(channels.move, {
        from,
        to
      });
    },
    watch
  };
  return fs;
}

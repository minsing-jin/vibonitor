/**
 * Filesystem contract for the Vibonitor runtime-abstraction layer.
 *
 * The contract treats paths as opaque strings, interpreted relative to the
 * workspace root resolved by the underlying adapter. Adapters in the web
 * runtime proxy these operations to a server route (since the browser has no
 * direct FS), while desktop adapters forward them to the Electron main
 * process over IPC. The important property is that the *shape* of the API is
 * identical, so UI code reads/writes `.vibomonitor/*` metafiles without
 * caring which runtime it is hosted in.
 *
 * The contract deliberately limits itself to the operations the product
 * actually needs (read, write, stat, list, move, watch) — richer POSIX
 * semantics (chmod, symlinks, xattr) are not part of the MVP surface.
 */

import type { Unsubscribe } from "./common";

/**
 * POSIX-style path (forward slashes). Adapters MUST normalize platform
 * separators so the UI can use a single path vocabulary across runtimes.
 */
export type FsPath = string;

export interface FsReadOptions {
  /** Defaults to "utf8" for string reads; use `readFileBytes` for raw data. */
  encoding?: "utf8";
}

export interface FsWriteOptions {
  encoding?: "utf8";
  /** When true, missing parent directories are created before writing. */
  mkdirp?: boolean;
  /**
   * When true, the adapter must persist the write atomically (tempfile +
   * rename) so partial writes cannot corrupt an SSOT metafile.
   */
  atomic?: boolean;
}

export interface FsStatResult {
  path: FsPath;
  size: number;
  mtimeMs: number;
  ctimeMs: number;
  isFile: boolean;
  isDirectory: boolean;
}

export interface FsDirEntry {
  name: string;
  path: FsPath;
  isFile: boolean;
  isDirectory: boolean;
}

export type FsWatchEventType = "add" | "change" | "unlink";

export interface FsWatchEvent {
  type: FsWatchEventType;
  path: FsPath;
}

export interface FsWatcherHandle {
  /** Stop the watcher and release all underlying handles. */
  close(): Promise<void>;
}

export interface FsWatchOptions {
  /** Emit events recursively for the given directory. Defaults to false. */
  recursive?: boolean;
  /** Ignore dotfiles (".git", ".DS_Store", …) — true by default. */
  ignoreDotfiles?: boolean;
}

export interface FsContract {
  /** Resolve the workspace root the runtime is scoped to (absolute path). */
  workspaceRoot(): Promise<FsPath>;

  readFile(path: FsPath, options?: FsReadOptions): Promise<string>;
  readFileBytes(path: FsPath): Promise<Uint8Array>;

  writeFile(
    path: FsPath,
    data: string | Uint8Array,
    options?: FsWriteOptions
  ): Promise<void>;

  exists(path: FsPath): Promise<boolean>;
  stat(path: FsPath): Promise<FsStatResult>;

  readDir(path: FsPath): Promise<FsDirEntry[]>;
  mkdirp(path: FsPath): Promise<void>;

  remove(path: FsPath, options?: { recursive?: boolean }): Promise<void>;
  move(from: FsPath, to: FsPath): Promise<void>;

  watch(
    path: FsPath,
    onEvent: (event: FsWatchEvent) => void,
    options?: FsWatchOptions
  ): Promise<FsWatcherHandle>;

  /** Optional: hook to release internal caches (e.g. dir listing memoization). */
  dispose?(): Promise<void>;
}

/**
 * Canonical IPC channel names the fs-over-ipc adapter uses when forwarding
 * calls to a main-side implementation. They are published from the runtime
 * package so server / preload code can reuse the exact same strings via
 * `FsIpcChannels` instead of duplicating the constants.
 */
export const FsIpcChannels = Object.freeze({
  workspaceRoot: "runtime/fs.workspaceRoot",
  readFile: "runtime/fs.readFile",
  readFileBytes: "runtime/fs.readFileBytes",
  writeFile: "runtime/fs.writeFile",
  exists: "runtime/fs.exists",
  stat: "runtime/fs.stat",
  readDir: "runtime/fs.readDir",
  mkdirp: "runtime/fs.mkdirp",
  remove: "runtime/fs.remove",
  move: "runtime/fs.move",
  watchStart: "runtime/fs.watchStart",
  watchStop: "runtime/fs.watchStop",
  watchEvent: "runtime/fs.watchEvent"
} as const);

export type FsIpcChannelName = (typeof FsIpcChannels)[keyof typeof FsIpcChannels];

// Re-export Unsubscribe through this module so feature packages can import a
// single "fs" path without reaching into `common` for the disposer type.
export type { Unsubscribe };

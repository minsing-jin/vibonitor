/**
 * Main-process mirror of the request/response shapes declared in
 * `@vibonitor/runtime/contracts`.
 *
 * Like `./contract-channels.ts`, this file exists purely to keep the
 * main-process compilation unit free of a runtime dependency on the
 * ESM TypeScript sources in `@vibonitor/runtime`. TypeScript's structural
 * typing means the types here are exchange-compatible with the canonical
 * ones — the renderer's `fs-over-ipc` / `terminal-over-ipc` forwarders
 * still consume the contract types directly, so there is exactly one
 * source of truth at the IPC boundary.
 *
 * ⚠️ SYNC DISCIPLINE: any change to the contract shapes in
 *    `packages/runtime/src/contracts/{fs,terminal}.ts` must be reflected
 *    here in the same commit.
 */

// ── fs ────────────────────────────────────────────────────────────────────

export type FsPath = string;

export interface FsReadOptions {
  encoding?: "utf8";
}

export interface FsWriteOptions {
  encoding?: "utf8";
  mkdirp?: boolean;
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

export interface FsWatchOptions {
  recursive?: boolean;
  ignoreDotfiles?: boolean;
}

// ── terminal ──────────────────────────────────────────────────────────────

export interface TerminalSpawnOptions {
  cwd: string;
  shell?: string;
  args?: readonly string[];
  env?: Readonly<Record<string, string>>;
  cols?: number;
  rows?: number;
  sessionKey?: string;
}

export type TerminalSessionStatus =
  | "starting"
  | "running"
  | "exited"
  | "detached";

export interface TerminalSessionMeta {
  id: string;
  cwd: string;
  shell: string;
  cols: number;
  rows: number;
  status: TerminalSessionStatus;
  createdAt: number;
  lastActivityAt: number;
  sessionKey?: string;
}

export interface TerminalDataEvent {
  sessionId: string;
  chunk: string;
}

export interface TerminalExitEvent {
  sessionId: string;
  exitCode: number | null;
  signal: string | null;
}

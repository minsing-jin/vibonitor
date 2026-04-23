/**
 * Terminal contract for the Vibonitor runtime-abstraction layer.
 *
 * The product opens PTYs from two surfaces — project nodes ("free work") and
 * kanban cards ("per-issue HITL") — and must restore cwd + history +
 * scrollback across app restarts. The contract therefore exposes session
 * *handles* (not raw streams) that can be detached and re-attached by id.
 *
 * Adapters ship two flavours:
 *   - Desktop: spawns a real PTY (node-pty / conpty) in the Electron main
 *     process and ferries data chunks over IPC.
 *   - Web: routes through a server-hosted PTY via WebSocket / SSE. For the
 *     MVP scaffold the web adapter may advertise `isSupported() === false`;
 *     the interface stays identical so UI code does not branch.
 *
 * The surface is kept narrow (spawn / write / resize / kill / scrollback)
 * on purpose. Higher-level concerns — history search, collaborative
 * sharing, replay — will compose on top of this contract, not inside it.
 */

import type { Unsubscribe } from "./common";

export interface TerminalSpawnOptions {
  cwd: string;
  /** Shell binary — defaults to the user's login shell when omitted. */
  shell?: string;
  /** Argv passed to the shell (overrides the adapter's default). */
  args?: readonly string[];
  /** Environment overrides merged on top of the host env. */
  env?: Readonly<Record<string, string>>;
  cols?: number;
  rows?: number;
  /**
   * Correlation id used by the runtime to stitch a resumed session back to
   * its durable cwd / history / scrollback snapshot. Opaque to the adapter.
   */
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
  /** UNIX ms; set at `spawn()` time and preserved across detach/attach. */
  createdAt: number;
  /** UNIX ms; updated whenever the session last emitted data. */
  lastActivityAt: number;
  /** Opaque correlation id (see `TerminalSpawnOptions.sessionKey`). */
  sessionKey?: string;
}

export interface TerminalDataEvent {
  sessionId: string;
  /** Raw (typically VT100) chunk, decoded as UTF-8. */
  chunk: string;
}

export interface TerminalExitEvent {
  sessionId: string;
  exitCode: number | null;
  signal: string | null;
}

export interface TerminalSessionHandle {
  readonly id: string;
  readonly meta: TerminalSessionMeta;

  write(data: string): Promise<void>;
  resize(cols: number, rows: number): Promise<void>;
  kill(signal?: string): Promise<void>;

  onData(listener: (event: TerminalDataEvent) => void): Unsubscribe;
  onExit(listener: (event: TerminalExitEvent) => void): Unsubscribe;

  /**
   * Return the durable scrollback buffer so a restarted UI can replay it.
   * Implementations may truncate to `limit` most-recent bytes.
   */
  scrollback(limit?: number): Promise<string>;

  /** Detach this client from the session without killing the PTY. */
  detach(): Promise<void>;
}

export interface TerminalContract {
  /** Whether the underlying runtime can actually host a PTY right now. */
  isSupported(): boolean;

  spawn(options: TerminalSpawnOptions): Promise<TerminalSessionHandle>;

  /** Enumerate sessions owned by the current workspace (including detached). */
  listSessions(): Promise<TerminalSessionMeta[]>;

  /** Re-attach to a session previously spawned (possibly in a prior process). */
  attach(sessionId: string): Promise<TerminalSessionHandle>;

  /** Terminate and forget a session by id. */
  destroy(sessionId: string): Promise<void>;

  /** Optional: flush cached state before shutdown. */
  dispose?(): Promise<void>;
}

/**
 * Canonical channel names used when the terminal contract is carried over
 * IPC. Published from the runtime package so the main-process implementation
 * and the renderer adapter stay in lockstep.
 */
export const TerminalIpcChannels = Object.freeze({
  spawn: "runtime/terminal.spawn",
  list: "runtime/terminal.list",
  attach: "runtime/terminal.attach",
  destroy: "runtime/terminal.destroy",
  write: "runtime/terminal.write",
  resize: "runtime/terminal.resize",
  kill: "runtime/terminal.kill",
  scrollback: "runtime/terminal.scrollback",
  detach: "runtime/terminal.detach",
  dataEvent: "runtime/terminal.data",
  exitEvent: "runtime/terminal.exit"
} as const);

export type TerminalIpcChannelName =
  (typeof TerminalIpcChannels)[keyof typeof TerminalIpcChannels];

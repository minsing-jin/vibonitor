/**
 * Wire-format types shared between the terminal UI, the `useTerminalSessions`
 * hook, and the adapter that speaks to the host (desktop IPC or Next.js
 * HTTP + SSE).
 */

export type TerminalScopeKind = "project" | "kanban_card";

export interface TerminalScope {
  kind: TerminalScopeKind;
  id: string;
}

export interface TerminalSessionSummary {
  id: string;
  shell: string;
  cwd: string;
  cols: number;
  rows: number;
  status: "starting" | "running" | "suspended" | "exited";
  pid: number | null | undefined;
  exitCode: number | null;
  signal: string | null;
  createdAt: number;
  lastActivityAt: number;
  title: string;
  treeNodeId: string | null;
  kanbanIssueId: string | null;
}

export interface TerminalStreamDataMessage {
  type: "data";
  sessionId: string;
  chunk: string;
}

export interface TerminalStreamExitMessage {
  type: "exit";
  sessionId: string;
  exitCode: number | null;
  signal: string | null;
}

export interface TerminalStreamSnapshotMessage {
  type: "snapshot";
  sessionId: string;
  scrollback: string;
}

export type TerminalStreamMessage =
  | TerminalStreamDataMessage
  | TerminalStreamExitMessage
  | TerminalStreamSnapshotMessage;

export interface TerminalAdapter {
  /**
   * Whether this adapter reports that a full PTY is available.
   * Used by the UI to render a warning banner when running on a
   * host that fell back to pipe-based I/O.
   */
  isSupported(): boolean;

  create(init: {
    scope: TerminalScope;
    cwd?: string;
    shell?: string;
  }): Promise<TerminalSessionSummary>;

  list(scope: TerminalScope): Promise<TerminalSessionSummary[]>;

  destroy(sessionId: string, serialized?: string): Promise<void>;

  /**
   * Suspend a session without killing its PTY. Persists scrollback + command
   * history server-side and flips the DB row's `status` to `"suspended"` so
   * the next mount can rehydrate. Unlike `destroy`, the backing shell stays
   * alive — a route change or component re-key must never lose the session.
   *
   * On the desktop adapter we still try a dedicated `runtime/terminal.detach`
   * IPC channel first; if the host does not yet implement it we fall back to
   * a snapshot-style persistence call that leaves the PTY untouched.
   */
  detach(
    sessionId: string,
    snapshot: { scrollback?: string; history?: string[] }
  ): Promise<void>;

  write(sessionId: string, data: string): Promise<void>;

  resize(sessionId: string, cols: number, rows: number): Promise<void>;

  snapshot(sessionId: string): Promise<{ scrollback: string; history: string[] }>;

  /**
   * Subscribe to live output for one session. Returns an unsubscribe
   * callback that tears down the underlying SSE / IPC connection.
   */
  subscribe(
    sessionId: string,
    onEvent: (event: TerminalStreamMessage) => void
  ): () => void;
}

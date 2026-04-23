/**
 * In-process terminal session pool used by the web API routes.
 *
 * This module owns:
 *   - the `Session` map keyed by session id
 *   - each session's PTY backend (created via `getDefaultPtyFactory()`)
 *   - a capped in-memory scrollback buffer per session, so a reconnecting
 *     UI can replay recent output without asking the shell to re-emit
 *   - fan-out of `data` / `exit` events to every attached SSE or
 *     WebSocket listener
 *
 * Durability across process restart is handled by the caller: the web
 * API persists session metadata + the last serialized scrollback to
 * SQLite and disk under `.vibomonitor/.sessions/<id>/`. On restart the
 * caller rehydrates only the metadata and spawns a fresh PTY at the
 * last-known cwd; this module intentionally does not touch disk.
 *
 * A singleton is exported via `getTerminalSessionManager()` so every
 * route handler on one Node.js worker shares the same pool. Next.js
 * route handlers run on demand, so a module-level singleton is the
 * simplest way to survive hot reloads during dev.
 */

import { randomUUID } from "node:crypto";
import * as path from "node:path";

import {
  defaultShell,
  getDefaultPtyFactory,
  type PtyBackendHandle,
  type PtyFactory,
} from "./pty-backend";

export interface TerminalSessionInit {
  id?: string;
  shell?: string;
  args?: readonly string[];
  cwd: string;
  env?: Readonly<Record<string, string>>;
  cols?: number;
  rows?: number;
  /** Tree-node owner (project-owned session). */
  treeNodeId?: string | null;
  /** Kanban-card owner. */
  kanbanIssueId?: string | null;
  /** Display title; defaults to the shell basename. */
  title?: string;
}

export interface TerminalSessionSnapshot {
  id: string;
  shell: string;
  cwd: string;
  cols: number;
  rows: number;
  status: "starting" | "running" | "exited";
  pid: number | undefined;
  exitCode: number | null;
  signal: string | null;
  createdAt: number;
  lastActivityAt: number;
  title: string;
  treeNodeId: string | null;
  kanbanIssueId: string | null;
}

export interface TerminalSessionDataEvent {
  type: "data";
  sessionId: string;
  chunk: string;
}

export interface TerminalSessionExitEvent {
  type: "exit";
  sessionId: string;
  exitCode: number | null;
  signal: string | null;
}

export type TerminalSessionEvent =
  | TerminalSessionDataEvent
  | TerminalSessionExitEvent;

type SessionListener = (event: TerminalSessionEvent) => void;

interface InternalSession {
  snapshot: TerminalSessionSnapshot;
  backend: PtyBackendHandle;
  scrollback: string[];
  scrollbackBytes: number;
  scrollbackLimit: number;
  commandHistory: string[];
  /** Collected bytes of the current input line (for history parsing). */
  currentInputLine: string;
  listeners: Set<SessionListener>;
}

export interface TerminalSessionManagerOptions {
  /** Upper bound on retained scrollback bytes per session. Default 1 MiB. */
  scrollbackLimit?: number;
  /** Max stored command-history entries per session. Default 500. */
  commandHistoryLimit?: number;
  /** Factory override — mostly for tests. */
  ptyFactory?: PtyFactory;
}

export interface TerminalSessionManager {
  create(init: TerminalSessionInit): TerminalSessionSnapshot;
  list(filter?: {
    treeNodeId?: string;
    kanbanIssueId?: string;
  }): TerminalSessionSnapshot[];
  get(id: string): TerminalSessionSnapshot | undefined;
  /** Pull the whole scrollback (optionally limited to last N bytes). */
  scrollback(id: string, limit?: number): string;
  /** Pull the last-N commands in order. */
  commandHistory(id: string): string[];
  /** Write stdin data. Throws if the session does not exist. */
  write(id: string, data: string): void;
  resize(id: string, cols: number, rows: number): void;
  destroy(id: string): void;
  /** Subscribe to `data` + `exit` events. Returns an unsubscribe fn. */
  subscribe(id: string, listener: SessionListener): () => void;
  /**
   * Replace the cached scrollback with a client-serialized blob. Used
   * when the browser pushes xterm-addon-serialize output on unload so
   * the next hydrate has an exact replay.
   */
  replaceScrollback(id: string, serialized: string): void;
  /** Replace cwd metadata after a `cd` — used by persistence helpers. */
  updateCwd(id: string, cwd: string): void;
  /** Drop ALL sessions. Primarily for tests. */
  dispose(): void;
}

function clampInt(value: number | undefined, fallback: number): number {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return Math.floor(value);
  }
  return fallback;
}

function parseCommandFromLine(line: string): string | null {
  const trimmed = line.trim();
  if (!trimmed) return null;
  return trimmed;
}

export function createTerminalSessionManager(
  options: TerminalSessionManagerOptions = {}
): TerminalSessionManager {
  const scrollbackLimit = options.scrollbackLimit ?? 1024 * 1024;
  const commandHistoryLimit = options.commandHistoryLimit ?? 500;
  const factory: PtyFactory = options.ptyFactory ?? getDefaultPtyFactory();

  const sessions = new Map<string, InternalSession>();

  function appendScrollback(session: InternalSession, chunk: string): void {
    session.scrollback.push(chunk);
    session.scrollbackBytes += Buffer.byteLength(chunk, "utf8");
    while (
      session.scrollbackBytes > session.scrollbackLimit &&
      session.scrollback.length > 1
    ) {
      const dropped = session.scrollback.shift();
      if (!dropped) break;
      session.scrollbackBytes -= Buffer.byteLength(dropped, "utf8");
    }
  }

  function broadcast(
    session: InternalSession,
    event: TerminalSessionEvent
  ): void {
    for (const listener of session.listeners) {
      try {
        listener(event);
      } catch {
        /* listener threw — ignore so one bad consumer cannot break others */
      }
    }
  }

  function recordInput(session: InternalSession, data: string): void {
    // Best-effort command-history capture. A user types characters and
    // terminates with CR; the shell echoes them back via stdout which is
    // what the terminal actually displays. We observe the stdin stream
    // to avoid duplicating control sequences that the shell emits.
    for (const ch of data) {
      if (ch === "\r" || ch === "\n") {
        const cmd = parseCommandFromLine(session.currentInputLine);
        session.currentInputLine = "";
        if (!cmd) continue;
        session.commandHistory.push(cmd);
        if (session.commandHistory.length > commandHistoryLimit) {
          session.commandHistory.splice(
            0,
            session.commandHistory.length - commandHistoryLimit
          );
        }
      } else if (ch === "\x7f" || ch === "\b") {
        // Backspace — chop the last char.
        session.currentInputLine = session.currentInputLine.slice(0, -1);
      } else if (ch >= " " || ch === "\t") {
        session.currentInputLine += ch;
      }
      // Ignore other control chars (escape sequences, arrow keys, ...).
    }
  }

  function wire(session: InternalSession): void {
    session.backend.onData((chunk) => {
      session.snapshot.lastActivityAt = Date.now();
      if (session.snapshot.status === "starting") {
        session.snapshot.status = "running";
      }
      appendScrollback(session, chunk);
      broadcast(session, {
        type: "data",
        sessionId: session.snapshot.id,
        chunk,
      });
    });
    session.backend.onExit((code, signal) => {
      session.snapshot.status = "exited";
      session.snapshot.exitCode = code;
      session.snapshot.signal = signal;
      session.snapshot.lastActivityAt = Date.now();
      broadcast(session, {
        type: "exit",
        sessionId: session.snapshot.id,
        exitCode: code,
        signal,
      });
    });
  }

  function create(init: TerminalSessionInit): TerminalSessionSnapshot {
    const id = init.id ?? `t-${randomUUID()}`;
    const shell = init.shell ?? defaultShell();
    const args = init.args ?? [];
    const cwd = path.resolve(init.cwd || process.cwd());
    const cols = clampInt(init.cols, 80);
    const rows = clampInt(init.rows, 24);

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      ...(init.env ?? {}),
      COLUMNS: String(cols),
      LINES: String(rows),
      TERM: init.env?.TERM ?? process.env.TERM ?? "xterm-256color",
    };

    const backend = factory({ shell, args, cwd, env, cols, rows });
    const now = Date.now();
    const title = init.title ?? path.basename(shell);

    const session: InternalSession = {
      snapshot: {
        id,
        shell,
        cwd,
        cols,
        rows,
        status: "starting",
        pid: backend.pid,
        exitCode: null,
        signal: null,
        createdAt: now,
        lastActivityAt: now,
        title,
        treeNodeId: init.treeNodeId ?? null,
        kanbanIssueId: init.kanbanIssueId ?? null,
      },
      backend,
      scrollback: [],
      scrollbackBytes: 0,
      scrollbackLimit,
      commandHistory: [],
      currentInputLine: "",
      listeners: new Set(),
    };
    sessions.set(id, session);
    wire(session);

    // Eagerly bump to running so listers reflect the active state even
    // if the shell has not emitted its first prompt yet.
    session.snapshot.status = "running";

    return { ...session.snapshot };
  }

  function list(filter: {
    treeNodeId?: string;
    kanbanIssueId?: string;
  } = {}): TerminalSessionSnapshot[] {
    const out: TerminalSessionSnapshot[] = [];
    for (const session of sessions.values()) {
      if (
        filter.kanbanIssueId &&
        session.snapshot.kanbanIssueId !== filter.kanbanIssueId
      ) {
        continue;
      }
      if (
        filter.treeNodeId &&
        session.snapshot.treeNodeId !== filter.treeNodeId
      ) {
        continue;
      }
      out.push({ ...session.snapshot });
    }
    out.sort((a, b) => b.lastActivityAt - a.lastActivityAt);
    return out;
  }

  function get(id: string): TerminalSessionSnapshot | undefined {
    const session = sessions.get(id);
    return session ? { ...session.snapshot } : undefined;
  }

  function scrollback(id: string, limit?: number): string {
    const session = sessions.get(id);
    if (!session) return "";
    const joined = session.scrollback.join("");
    if (!limit || limit <= 0 || limit >= joined.length) return joined;
    return joined.slice(joined.length - limit);
  }

  function commandHistory(id: string): string[] {
    const session = sessions.get(id);
    if (!session) return [];
    return session.commandHistory.slice();
  }

  function write(id: string, data: string): void {
    const session = sessions.get(id);
    if (!session) {
      throw new Error(`terminal session "${id}" not found`);
    }
    session.snapshot.lastActivityAt = Date.now();
    recordInput(session, data);
    session.backend.write(data);
  }

  function resize(id: string, cols: number, rows: number): void {
    const session = sessions.get(id);
    if (!session) return;
    session.snapshot.cols = cols;
    session.snapshot.rows = rows;
    session.backend.resize(cols, rows);
  }

  function destroy(id: string): void {
    const session = sessions.get(id);
    if (!session) return;
    try {
      session.backend.kill();
    } catch {
      /* ignore */
    }
    sessions.delete(id);
  }

  function subscribe(id: string, listener: SessionListener): () => void {
    const session = sessions.get(id);
    if (!session) {
      // Session may have been destroyed; return a no-op unsubscribe so
      // the caller can treat the subscription uniformly.
      return () => {};
    }
    session.listeners.add(listener);
    return () => {
      session.listeners.delete(listener);
    };
  }

  function replaceScrollback(id: string, serialized: string): void {
    const session = sessions.get(id);
    if (!session) return;
    session.scrollback = [serialized];
    session.scrollbackBytes = Buffer.byteLength(serialized, "utf8");
  }

  function updateCwd(id: string, cwd: string): void {
    const session = sessions.get(id);
    if (!session) return;
    session.snapshot.cwd = cwd;
  }

  function dispose(): void {
    for (const id of Array.from(sessions.keys())) {
      destroy(id);
    }
  }

  return {
    create,
    list,
    get,
    scrollback,
    commandHistory,
    write,
    resize,
    destroy,
    subscribe,
    replaceScrollback,
    updateCwd,
    dispose,
  };
}

// ─── Process-wide singleton ─────────────────────────────────────────────
// Next.js route handlers all run on the same Node.js worker; a module-
// level singleton therefore survives across requests. We attach the
// manager to `globalThis` so Next dev's module hot-reload does not spawn
// duplicate pools.
const GLOBAL_KEY = "__vibonitor_terminal_session_manager__";

export function getTerminalSessionManager(): TerminalSessionManager {
  const g = globalThis as unknown as {
    [GLOBAL_KEY]?: TerminalSessionManager;
  };
  if (!g[GLOBAL_KEY]) {
    g[GLOBAL_KEY] = createTerminalSessionManager();
  }
  return g[GLOBAL_KEY];
}

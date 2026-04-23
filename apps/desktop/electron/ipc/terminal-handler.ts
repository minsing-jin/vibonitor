/**
 * Main-process handlers for the `runtime/terminal.*` IPC channels.
 *
 * The product opens PTYs from two surfaces — project nodes ("free work")
 * and kanban cards ("per-issue HITL"). This module is the Electron-side
 * *adapter* that wires those channels to the shared PTY API that also
 * powers the web runtime:
 *
 *   `@vibonitor/runtime/node/terminal-session-manager`
 *     └─ createTerminalSessionManager()
 *           ├─ @vibonitor/runtime/node/pty-backend
 *           │     └─ node-pty (when present) or child_process.spawn fallback
 *           ├─ capped scrollback buffer + command-history capture
 *           └─ data / exit event fan-out
 *
 * Keeping the PTY logic on the runtime side of the repo means the desktop
 * shell and the Next.js web API share one implementation — there is only
 * ever one place to fix a PTY bug, add an env, or change scrollback caps.
 * This file is a thin adapter that:
 *
 *   1. Receives IPC payloads shaped by the runtime contract
 *      (`TerminalSessionMeta`, `TerminalSpawnOptions`) and lowers them into
 *      `TerminalSessionInit` for the session manager.
 *   2. Maps the manager's richer `TerminalSessionSnapshot` back to the IPC
 *      contract's `TerminalSessionMeta` — the desktop preserves the
 *      `sessionKey` correlation token and a `detached` status layer that
 *      the manager itself does not track (it is purely IPC bookkeeping).
 *   3. Subscribes to each session's data / exit stream via the manager's
 *      `subscribe()` API and forwards the events onto
 *      `TerminalIpcChannels.dataEvent` / `.exitEvent` via the injected
 *      `TerminalEventSink`.
 *
 * Cross-process durability (replaying scrollback after the Electron
 * process itself restarts) is a later sub-AC's concern — it requires
 * persisting buffers to `.vibomonitor/.sessions/*` on disk and re-spawning
 * the PTY on boot. This module exposes the hooks that persistence will
 * need (`sessionKey`, scrollback accessor) but stops short of touching
 * disk so the surface stays focused.
 */

import * as path from "node:path";
import * as os from "node:os";

import type { IpcMain } from "electron";

import {
  createTerminalSessionManager,
  type TerminalSessionManager,
  type TerminalSessionSnapshot
} from "@vibonitor/runtime/node/terminal-session-manager";
import {
  defaultShell,
  describeActivePtyKind,
  type PtyFactory
} from "@vibonitor/runtime/node/pty-backend";

import { TerminalIpcChannels } from "./contract-channels";
import type {
  TerminalDataEvent,
  TerminalExitEvent,
  TerminalSessionMeta,
  TerminalSessionStatus,
  TerminalSpawnOptions
} from "./contract-types";

import { resolveSafePath } from "./path-guard";

// ─── sink + deps ──────────────────────────────────────────────────────────

export interface TerminalEventSink {
  broadcast(channel: string, payload: unknown): void;
  hasRenderer(): boolean;
}

export interface TerminalHandlerDeps {
  workspaceRoot: string;
  ipcMain: IpcMain;
  sink: TerminalEventSink;
  /** Upper bound on retained scrollback bytes per session (defaults to 1 MiB). */
  scrollbackLimit?: number;
  /** Allow tests to inject a pre-built pty backend. */
  ptyFactory?: PtyFactory;
  /** Allow tests to inject a pre-built session manager. */
  sessionManager?: TerminalSessionManager;
}

export interface TerminalHandlerRegistration {
  dispose(): Promise<void>;
  /** Snapshot of all sessions the pool currently tracks (tests / diagnostics). */
  inspect(): ReadonlyArray<TerminalSessionMeta>;
}

// ─── IPC-level bookkeeping ────────────────────────────────────────────────
//
// The runtime session manager tracks `starting | running | exited`. The IPC
// contract also surfaces a `detached` state used by the renderer to show
// "session is alive but we aren't attached right now". That concept is a
// pure client/server negotiation — no PTY signal — so we layer it on top of
// the manager here rather than polluting the shared code.
interface IpcBookkeeping {
  sessionKey: string | undefined;
  detached: boolean;
  /** Active listener handle so we can clean up on destroy/detach. */
  unsubscribe: () => void;
}

// ─── payload helpers ──────────────────────────────────────────────────────

function asRecord(value: unknown, channel: string): Record<string, unknown> {
  if (value === null || value === undefined) {
    throw new Error(`[${channel}] missing payload`);
  }
  if (typeof value !== "object") {
    throw new Error(`[${channel}] expected object payload, got ${typeof value}`);
  }
  return value as Record<string, unknown>;
}

function stringFrom(
  record: Record<string, unknown>,
  key: string,
  channel: string
): string {
  const v = record[key];
  if (typeof v !== "string") {
    throw new Error(`[${channel}] expected string ${key}`);
  }
  return v;
}

function numberFrom(
  record: Record<string, unknown>,
  key: string,
  channel: string,
  fallback?: number
): number {
  const v = record[key];
  if (typeof v === "number" && Number.isFinite(v)) return Math.floor(v);
  if (fallback !== undefined) return fallback;
  throw new Error(`[${channel}] expected number ${key}`);
}

// ─── registration ─────────────────────────────────────────────────────────

export function createTerminalHandlerRegistration(
  deps: TerminalHandlerDeps
): TerminalHandlerRegistration {
  const { workspaceRoot, ipcMain, sink } = deps;
  const scrollbackLimit = deps.scrollbackLimit ?? 1024 * 1024; // 1 MiB
  const manager: TerminalSessionManager =
    deps.sessionManager
    ?? createTerminalSessionManager({
      scrollbackLimit,
      ptyFactory: deps.ptyFactory
    });

  const bookkeeping = new Map<string, IpcBookkeeping>();
  const installed: string[] = [];

  function handle<Req, Res>(
    channel: string,
    fn: (payload: Req) => Promise<Res> | Res
  ): void {
    ipcMain.handle(channel, async (_event, payload: Req) => fn(payload));
    installed.push(channel);
  }

  function emit(channel: string, payload: unknown): void {
    if (!sink.hasRenderer()) return;
    sink.broadcast(channel, payload);
  }

  /**
   * Lift a manager snapshot to the IPC contract meta shape. The IPC
   * contract preserves a `detached` pseudo-status (see `IpcBookkeeping`).
   */
  function toMeta(snapshot: TerminalSessionSnapshot): TerminalSessionMeta {
    const bk = bookkeeping.get(snapshot.id);
    let status: TerminalSessionStatus;
    if (snapshot.status === "exited") {
      status = "exited";
    } else if (snapshot.status === "starting") {
      status = "starting";
    } else if (bk?.detached) {
      status = "detached";
    } else {
      status = "running";
    }
    return {
      id: snapshot.id,
      cwd: snapshot.cwd,
      shell: snapshot.shell,
      cols: snapshot.cols,
      rows: snapshot.rows,
      status,
      createdAt: snapshot.createdAt,
      lastActivityAt: snapshot.lastActivityAt,
      sessionKey: bk?.sessionKey
    };
  }

  function resolveCwd(input: string): string {
    // An empty or "." cwd means "the workspace root".
    if (!input || input === ".") return path.resolve(workspaceRoot);
    try {
      return resolveSafePath(workspaceRoot, input);
    } catch {
      // Spawning outside the workspace is allowed for vibecoding flexibility
      // (users often want to open a terminal in a sibling repo). We still
      // normalise the path for clarity.
      return path.resolve(input);
    }
  }

  function wireEvents(sessionId: string): () => void {
    // The session manager fans out per-session events; we filter + lift to
    // the IPC contract events here so the renderer sees one stream per
    // channel, not per-session.
    return manager.subscribe(sessionId, (event) => {
      if (event.type === "data") {
        const payload: TerminalDataEvent = {
          sessionId: event.sessionId,
          chunk: event.chunk
        };
        emit(TerminalIpcChannels.dataEvent, payload);
      } else {
        const payload: TerminalExitEvent = {
          sessionId: event.sessionId,
          exitCode: event.exitCode,
          signal: event.signal
        };
        emit(TerminalIpcChannels.exitEvent, payload);
      }
    });
  }

  // ---- spawn --------------------------------------------------------------

  handle<TerminalSpawnOptions, TerminalSessionMeta>(
    TerminalIpcChannels.spawn,
    async (payload) => {
      const req = asRecord(payload, TerminalIpcChannels.spawn);
      const cwd = resolveCwd(stringFrom(req, "cwd", TerminalIpcChannels.spawn));
      const shell = (req.shell as string | undefined) ?? defaultShell();
      const args = Array.isArray(req.args) ? (req.args as readonly string[]) : [];
      const cols = numberFrom(req, "cols", TerminalIpcChannels.spawn, 80);
      const rows = numberFrom(req, "rows", TerminalIpcChannels.spawn, 24);
      const sessionKey =
        typeof req.sessionKey === "string" ? req.sessionKey : undefined;
      const envOverrides =
        (req.env as Record<string, string> | undefined) ?? {};

      const snapshot = manager.create({
        shell,
        args,
        cwd,
        env: envOverrides,
        cols,
        rows
      });

      const unsubscribe = wireEvents(snapshot.id);
      bookkeeping.set(snapshot.id, {
        sessionKey,
        detached: false,
        unsubscribe
      });

      return toMeta(snapshot);
    }
  );

  // ---- list ---------------------------------------------------------------

  handle<void, TerminalSessionMeta[]>(TerminalIpcChannels.list, () => {
    return manager.list().map(toMeta);
  });

  // ---- attach -------------------------------------------------------------

  handle<{ sessionId: string }, TerminalSessionMeta | null>(
    TerminalIpcChannels.attach,
    (payload) => {
      const req = asRecord(payload, TerminalIpcChannels.attach);
      const id = stringFrom(req, "sessionId", TerminalIpcChannels.attach);
      const snapshot = manager.get(id);
      if (!snapshot) return null;
      // Flip any stale "detached" marker back to attached. Re-subscribe the
      // event stream only if we let it lapse during detach.
      let bk = bookkeeping.get(id);
      if (!bk) {
        bk = {
          sessionKey: undefined,
          detached: false,
          unsubscribe: wireEvents(id)
        };
        bookkeeping.set(id, bk);
      } else if (bk.detached) {
        try {
          bk.unsubscribe();
        } catch {
          /* listener may already be gone */
        }
        bk.unsubscribe = wireEvents(id);
        bk.detached = false;
      }
      return toMeta(snapshot);
    }
  );

  // ---- destroy ------------------------------------------------------------

  handle<{ sessionId: string }, void>(
    TerminalIpcChannels.destroy,
    (payload) => {
      const req = asRecord(payload, TerminalIpcChannels.destroy);
      const id = stringFrom(req, "sessionId", TerminalIpcChannels.destroy);
      const bk = bookkeeping.get(id);
      if (bk) {
        try {
          bk.unsubscribe();
        } catch {
          /* ignore */
        }
        bookkeeping.delete(id);
      }
      manager.destroy(id);
    }
  );

  // ---- write --------------------------------------------------------------

  handle<{ sessionId: string; data: string }, void>(
    TerminalIpcChannels.write,
    (payload) => {
      const req = asRecord(payload, TerminalIpcChannels.write);
      const id = stringFrom(req, "sessionId", TerminalIpcChannels.write);
      const data = stringFrom(req, "data", TerminalIpcChannels.write);
      // `write` throws if the session is gone; let the error surface so the
      // renderer adapter can wrap it in a typed RuntimeError.
      manager.write(id, data);
    }
  );

  // ---- resize -------------------------------------------------------------

  handle<{ sessionId: string; cols: number; rows: number }, void>(
    TerminalIpcChannels.resize,
    (payload) => {
      const req = asRecord(payload, TerminalIpcChannels.resize);
      const id = stringFrom(req, "sessionId", TerminalIpcChannels.resize);
      const cols = numberFrom(req, "cols", TerminalIpcChannels.resize);
      const rows = numberFrom(req, "rows", TerminalIpcChannels.resize);
      manager.resize(id, cols, rows);
    }
  );

  // ---- kill ---------------------------------------------------------------

  handle<{ sessionId: string; signal?: string }, void>(
    TerminalIpcChannels.kill,
    (payload) => {
      const req = asRecord(payload, TerminalIpcChannels.kill);
      const id = stringFrom(req, "sessionId", TerminalIpcChannels.kill);
      // The manager has no signal-specific kill; destroy is graceful +
      // idempotent and matches the renderer's "kill" semantics (terminate
      // the process, free the slot). When a specific signal is requested
      // we still route it through destroy — custom signals are a
      // follow-up once per-session persistence lands.
      void (req.signal as unknown);
      manager.destroy(id);
      const bk = bookkeeping.get(id);
      if (bk) {
        try {
          bk.unsubscribe();
        } catch {
          /* ignore */
        }
        bookkeeping.delete(id);
      }
    }
  );

  // ---- scrollback --------------------------------------------------------

  handle<{ sessionId: string; limit?: number }, string>(
    TerminalIpcChannels.scrollback,
    (payload) => {
      const req = asRecord(payload, TerminalIpcChannels.scrollback);
      const id = stringFrom(req, "sessionId", TerminalIpcChannels.scrollback);
      const limit = typeof req.limit === "number" ? req.limit : undefined;
      return manager.scrollback(id, limit);
    }
  );

  // ---- detach -------------------------------------------------------------

  handle<{ sessionId: string }, void>(
    TerminalIpcChannels.detach,
    (payload) => {
      const req = asRecord(payload, TerminalIpcChannels.detach);
      const id = stringFrom(req, "sessionId", TerminalIpcChannels.detach);
      // Detach does NOT kill the PTY — the session lives on in the pool so
      // a later `attach` can reconnect. We mark IPC-side state and keep
      // the event subscription alive so scrollback keeps accumulating.
      const bk = bookkeeping.get(id);
      if (!bk) return;
      bk.detached = true;
    }
  );

  return {
    async dispose() {
      for (const channel of installed) {
        try {
          ipcMain.removeHandler(channel);
        } catch {
          /* ignore */
        }
      }
      for (const bk of bookkeeping.values()) {
        try {
          bk.unsubscribe();
        } catch {
          /* ignore */
        }
      }
      bookkeeping.clear();
      manager.dispose();
    },
    inspect() {
      return manager.list().map(toMeta);
    }
  };
}

/**
 * Human-readable backend name for diagnostics (used by the main-process
 * startup log so developers can tell whether node-pty loaded).
 */
export function describeTerminalBackend(deps?: {
  ptyFactory?: PtyFactory;
}): string {
  if (deps?.ptyFactory) return "injected";
  return describeActivePtyKind();
}

// Re-exported for tests that want to build their own sink without booting
// an Electron window.
export function describeHostShell(): string {
  return `${defaultShell()} on ${os.platform()}`;
}

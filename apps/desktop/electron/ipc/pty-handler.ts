/**
 * Main-process adapter for the dedicated `pty:*` IPC channels.
 *
 * This module shares a `TerminalSessionManager` instance with the existing
 * `runtime/terminal.*` handlers, so it must never own or dispose the manager
 * lifecycle itself.
 */

import type { IpcMain } from "electron";

import type {
  TerminalSessionManager,
  TerminalSessionSnapshot
} from "@vibonitor/runtime/node/terminal-session-manager";

import { PtyIpcChannels } from "./contract-channels";

export interface PtyEventSink {
  broadcast(channel: string, payload: unknown): void;
  hasRenderer(): boolean;
}

export interface PtyHandlerDeps {
  ipcMain: IpcMain;
  sink: PtyEventSink;
  manager: TerminalSessionManager;
}

export interface PtyHandlerRegistration {
  dispose(): Promise<void>;
}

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

function optionalStringFrom(
  record: Record<string, unknown>,
  key: string,
  channel: string
): string | undefined {
  const value = record[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string") {
    throw new Error(`[${channel}] expected string ${key}`);
  }
  return value;
}

function stringArrayFrom(
  record: Record<string, unknown>,
  key: string,
  channel: string
): string[] {
  const value = record[key];
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string")) {
    throw new Error(`[${channel}] expected string[] ${key}`);
  }
  return value.slice();
}

function stringRecordFrom(
  record: Record<string, unknown>,
  key: string,
  channel: string
): Record<string, string> {
  const value = record[key];
  if (value === undefined) return {};
  const payload = asRecord(value, channel);
  const out: Record<string, string> = {};
  for (const [entryKey, entryValue] of Object.entries(payload)) {
    if (typeof entryValue !== "string") {
      throw new Error(`[${channel}] expected string env.${entryKey}`);
    }
    out[entryKey] = entryValue;
  }
  return out;
}

function toCreateResponse(snapshot: TerminalSessionSnapshot): {
  sessionId: string;
  pid: number | undefined;
  shell: string;
  cwd: string;
  cols: number;
  rows: number;
} {
  return {
    sessionId: snapshot.id,
    pid: snapshot.pid,
    shell: snapshot.shell,
    cwd: snapshot.cwd,
    cols: snapshot.cols,
    rows: snapshot.rows
  };
}

export function createPtyHandlerRegistration(
  deps: PtyHandlerDeps
): PtyHandlerRegistration {
  const { ipcMain, sink, manager } = deps;
  const installed: string[] = [];
  const subscriptions = new Map<string, () => void>();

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

  function wireEvents(sessionId: string): () => void {
    return manager.subscribe(sessionId, (event) => {
      if (event.type === "data") {
        emit(PtyIpcChannels.dataEvent, {
          sessionId,
          chunk: event.chunk
        });
      } else {
        emit(PtyIpcChannels.exitEvent, {
          sessionId,
          exitCode: event.exitCode,
          signal: event.signal
        });
      }
    });
  }

  handle<
    {
      cwd: string;
      shell?: string;
      args?: string[];
      env?: Record<string, string>;
      cols?: number;
      rows?: number;
    },
    {
      sessionId: string;
      pid: number | undefined;
      shell: string;
      cwd: string;
      cols: number;
      rows: number;
    }
  >(PtyIpcChannels.create, (payload) => {
    const req = asRecord(payload, PtyIpcChannels.create);
    const cwd = stringFrom(req, "cwd", PtyIpcChannels.create);
    const shell = optionalStringFrom(req, "shell", PtyIpcChannels.create);
    const args = stringArrayFrom(req, "args", PtyIpcChannels.create);
    const env = stringRecordFrom(req, "env", PtyIpcChannels.create);
    const cols = numberFrom(req, "cols", PtyIpcChannels.create, 80);
    const rows = numberFrom(req, "rows", PtyIpcChannels.create, 24);

    const snapshot = manager.create({
      cwd,
      ...(shell === undefined ? {} : { shell }),
      args,
      env,
      cols,
      rows
    });

    const unsubscribe = wireEvents(snapshot.id);
    subscriptions.set(snapshot.id, unsubscribe);

    return toCreateResponse(snapshot);
  });

  handle<{ sessionId: string; data: string }, void>(
    PtyIpcChannels.write,
    (payload) => {
      const req = asRecord(payload, PtyIpcChannels.write);
      const sessionId = stringFrom(req, "sessionId", PtyIpcChannels.write);
      const data = stringFrom(req, "data", PtyIpcChannels.write);
      manager.write(sessionId, data);
    }
  );

  handle<{ sessionId: string; cols: number; rows: number }, void>(
    PtyIpcChannels.resize,
    (payload) => {
      const req = asRecord(payload, PtyIpcChannels.resize);
      const sessionId = stringFrom(req, "sessionId", PtyIpcChannels.resize);
      const cols = numberFrom(req, "cols", PtyIpcChannels.resize);
      const rows = numberFrom(req, "rows", PtyIpcChannels.resize);
      manager.resize(sessionId, cols, rows);
    }
  );

  handle<{ sessionId: string; signal?: string }, void>(
    PtyIpcChannels.kill,
    (payload) => {
      const req = asRecord(payload, PtyIpcChannels.kill);
      const sessionId = stringFrom(req, "sessionId", PtyIpcChannels.kill);
      void optionalStringFrom(req, "signal", PtyIpcChannels.kill);
      manager.destroy(sessionId);
      const unsubscribe = subscriptions.get(sessionId);
      if (!unsubscribe) return;
      try {
        unsubscribe();
      } catch {
        /* ignore */
      }
      subscriptions.delete(sessionId);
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
      for (const unsubscribe of subscriptions.values()) {
        try {
          unsubscribe();
        } catch {
          /* ignore */
        }
      }
      subscriptions.clear();
    }
  };
}

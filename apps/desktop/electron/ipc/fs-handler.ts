/**
 * Main-process handlers for the `runtime/fs.*` IPC channels.
 *
 * The renderer-side `fs-over-ipc` adapter calls these channels through the
 * preload bridge. Each handler:
 *   1. Validates the payload shape (paths, booleans, small options bags).
 *   2. Anchors caller-supplied paths to the workspace root via
 *      `resolveSafePath` — requests that try to escape are rejected with a
 *      `WorkspacePathError`.
 *   3. Performs the operation with `node:fs/promises` (or `node:fs.watch`
 *      for the streaming watcher), returning a payload whose shape matches
 *      the renderer-side contract 1:1.
 *
 * The file also owns the small watcher registry so that `watchStart` /
 * `watchStop` can be paired by a generated `watchId` and `watchEvent`
 * messages fan out to the renderer over `webContents.send`.
 */

import * as fs from "node:fs";
import * as fsp from "node:fs/promises";
import * as path from "node:path";
import * as os from "node:os";
import { randomUUID } from "node:crypto";

import type { IpcMain } from "electron";

import { FsIpcChannels } from "./contract-channels";
import type {
  FsDirEntry,
  FsPath,
  FsReadOptions,
  FsStatResult,
  FsWatchEvent,
  FsWatchEventType,
  FsWatchOptions,
  FsWriteOptions
} from "./contract-types";

import {
  resolveSafePath,
  toPosixPath,
  toWorkspaceRelative,
  WorkspacePathError
} from "./path-guard";

/**
 * Minimal shape that the handler needs for broadcasting watch events back
 * to the renderer. Accepting an interface (not a `BrowserWindow`) keeps the
 * handler unit-testable without booting Electron.
 */
export interface FsEventSink {
  /** Send a push event to every currently-attached renderer. */
  broadcast(channel: string, payload: unknown): void;
  /** True when at least one renderer is available to receive events. */
  hasRenderer(): boolean;
}

export interface FsHandlerDeps {
  workspaceRoot: string;
  ipcMain: IpcMain;
  sink: FsEventSink;
}

interface FsHandlerRegistration {
  /** Release every registered ipcMain handler and close all active watchers. */
  dispose(): Promise<void>;
}

interface ActiveWatcher {
  watchId: string;
  nativePath: string;
  fsWatcher: fs.FSWatcher;
  options: FsWatchOptions;
}

// ─── payload shape helpers ────────────────────────────────────────────────

function asRecord(value: unknown, channel: string): Record<string, unknown> {
  if (value === null || value === undefined) {
    throw new Error(`[${channel}] missing payload`);
  }
  if (typeof value !== "object") {
    throw new Error(`[${channel}] expected object payload, got ${typeof value}`);
  }
  return value as Record<string, unknown>;
}

function stringFrom(record: Record<string, unknown>, key: string, channel: string): string {
  const v = record[key];
  if (typeof v !== "string") {
    throw new Error(`[${channel}] expected string ${key}`);
  }
  return v;
}

// ─── filesystem primitives ────────────────────────────────────────────────

async function statToResult(abs: string, root: string): Promise<FsStatResult> {
  const s = await fsp.stat(abs);
  return {
    path: toWorkspaceRelative(root, abs),
    size: s.size,
    mtimeMs: s.mtimeMs,
    ctimeMs: s.ctimeMs,
    isFile: s.isFile(),
    isDirectory: s.isDirectory()
  };
}

async function readDirEntries(abs: string, root: string): Promise<FsDirEntry[]> {
  const entries = await fsp.readdir(abs, { withFileTypes: true });
  return entries.map((entry) => {
    const childAbs = path.join(abs, entry.name);
    return {
      name: entry.name,
      path: toWorkspaceRelative(root, childAbs),
      isFile: entry.isFile(),
      isDirectory: entry.isDirectory()
    } satisfies FsDirEntry;
  });
}

async function writeAtomic(
  abs: string,
  data: string | Uint8Array,
  encoding: BufferEncoding | undefined
): Promise<void> {
  const dir = path.dirname(abs);
  const base = path.basename(abs);
  const tmpName = `.${base}.${process.pid}.${Date.now().toString(36)}.${randomUUID()}.tmp`;
  const tmp = path.join(dir, tmpName);
  try {
    if (typeof data === "string") {
      await fsp.writeFile(tmp, data, { encoding: encoding ?? "utf8" });
    } else {
      await fsp.writeFile(tmp, data);
    }
    await fsp.rename(tmp, abs);
  } catch (err) {
    // Best-effort cleanup — do not shadow the original failure.
    try {
      await fsp.unlink(tmp);
    } catch {
      /* ignore */
    }
    throw err;
  }
}

function coerceWriteData(value: unknown): string | Uint8Array {
  if (typeof value === "string") return value;
  if (value instanceof Uint8Array) return value;
  // Electron serialises Buffer / typed arrays through the structured clone
  // algorithm, which can surface them as `{ type: "Buffer", data: [...] }`
  // when the renderer was the sender. Accept that legacy shape too.
  if (
    value
    && typeof value === "object"
    && (value as { type?: string }).type === "Buffer"
    && Array.isArray((value as { data?: unknown }).data)
  ) {
    return Uint8Array.from((value as { data: number[] }).data);
  }
  if (Array.isArray(value) && value.every((v) => typeof v === "number")) {
    return Uint8Array.from(value as number[]);
  }
  throw new Error("Unsupported writeFile data payload");
}

// ─── watch registry ───────────────────────────────────────────────────────

function toWatchEventType(raw: fs.WatchEventType): FsWatchEventType {
  // Node's fs.watch returns "rename" | "change". There is no reliable cross-
  // platform way to distinguish "add" vs "unlink", so we conservatively map
  // "rename" → "change" and let higher-level code stat() if it wants more
  // detail. Specialised adapters (chokidar, FSEvents) can upgrade this later.
  if (raw === "rename") return "change";
  return "change";
}

export function createFsHandlerRegistration(
  deps: FsHandlerDeps
): FsHandlerRegistration {
  const { workspaceRoot, ipcMain, sink } = deps;
  const watchers = new Map<string, ActiveWatcher>();

  // Promisified handlers installed via ipcMain.handle. Using a local bag so
  // `dispose()` can tear them all down in one shot.
  const installed: string[] = [];

  function handle<Req, Res>(
    channel: string,
    fn: (payload: Req) => Promise<Res> | Res
  ): void {
    ipcMain.handle(channel, async (_event, payload: Req) => {
      try {
        return await fn(payload);
      } catch (err) {
        // Re-surface `WorkspacePathError` as a plain Error so Electron's
        // IPC serialiser preserves the message without mangling the class.
        if (err instanceof WorkspacePathError) {
          const wrap = new Error(err.message);
          (wrap as Error & { code?: string }).code = err.code;
          throw wrap;
        }
        throw err;
      }
    });
    installed.push(channel);
  }

  // ---- workspaceRoot ------------------------------------------------------

  handle<void, FsPath>(FsIpcChannels.workspaceRoot, () => {
    return toPosixPath(workspaceRoot);
  });

  // ---- readFile -----------------------------------------------------------

  handle<{ path: FsPath; options?: FsReadOptions }, string>(
    FsIpcChannels.readFile,
    async (payload) => {
      const req = asRecord(payload, FsIpcChannels.readFile);
      const input = stringFrom(req, "path", FsIpcChannels.readFile);
      const opts = (req.options as FsReadOptions | undefined) ?? {};
      const abs = resolveSafePath(workspaceRoot, input);
      return fsp.readFile(abs, { encoding: opts.encoding ?? "utf8" });
    }
  );

  // ---- readFileBytes ------------------------------------------------------

  handle<{ path: FsPath }, Uint8Array>(
    FsIpcChannels.readFileBytes,
    async (payload) => {
      const req = asRecord(payload, FsIpcChannels.readFileBytes);
      const abs = resolveSafePath(
        workspaceRoot,
        stringFrom(req, "path", FsIpcChannels.readFileBytes)
      );
      const buf = await fsp.readFile(abs);
      // Return a fresh Uint8Array so Electron's serialiser does not share
      // the backing memory with the renderer.
      return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    }
  );

  // ---- writeFile ----------------------------------------------------------

  handle<
    { path: FsPath; data: string | Uint8Array; options?: FsWriteOptions },
    void
  >(FsIpcChannels.writeFile, async (payload) => {
    const req = asRecord(payload, FsIpcChannels.writeFile);
    const abs = resolveSafePath(
      workspaceRoot,
      stringFrom(req, "path", FsIpcChannels.writeFile)
    );
    const opts = (req.options as FsWriteOptions | undefined) ?? {};
    if (opts.mkdirp) {
      await fsp.mkdir(path.dirname(abs), { recursive: true });
    }
    const data = coerceWriteData(req.data);
    if (opts.atomic) {
      await writeAtomic(abs, data, opts.encoding);
    } else if (typeof data === "string") {
      await fsp.writeFile(abs, data, { encoding: opts.encoding ?? "utf8" });
    } else {
      await fsp.writeFile(abs, data);
    }
  });

  // ---- exists -------------------------------------------------------------

  handle<{ path: FsPath }, boolean>(FsIpcChannels.exists, async (payload) => {
    const req = asRecord(payload, FsIpcChannels.exists);
    let abs: string;
    try {
      abs = resolveSafePath(
        workspaceRoot,
        stringFrom(req, "path", FsIpcChannels.exists)
      );
    } catch (err) {
      if (err instanceof WorkspacePathError) return false;
      throw err;
    }
    try {
      await fsp.access(abs, fs.constants.F_OK);
      return true;
    } catch {
      return false;
    }
  });

  // ---- stat ---------------------------------------------------------------

  handle<{ path: FsPath }, FsStatResult>(
    FsIpcChannels.stat,
    async (payload) => {
      const req = asRecord(payload, FsIpcChannels.stat);
      const abs = resolveSafePath(
        workspaceRoot,
        stringFrom(req, "path", FsIpcChannels.stat)
      );
      return statToResult(abs, workspaceRoot);
    }
  );

  // ---- readDir ------------------------------------------------------------

  handle<{ path: FsPath }, FsDirEntry[]>(
    FsIpcChannels.readDir,
    async (payload) => {
      const req = asRecord(payload, FsIpcChannels.readDir);
      const abs = resolveSafePath(
        workspaceRoot,
        stringFrom(req, "path", FsIpcChannels.readDir)
      );
      return readDirEntries(abs, workspaceRoot);
    }
  );

  // ---- mkdirp -------------------------------------------------------------

  handle<{ path: FsPath }, void>(FsIpcChannels.mkdirp, async (payload) => {
    const req = asRecord(payload, FsIpcChannels.mkdirp);
    const abs = resolveSafePath(
      workspaceRoot,
      stringFrom(req, "path", FsIpcChannels.mkdirp)
    );
    await fsp.mkdir(abs, { recursive: true });
  });

  // ---- remove -------------------------------------------------------------

  handle<{ path: FsPath; options?: { recursive?: boolean } }, void>(
    FsIpcChannels.remove,
    async (payload) => {
      const req = asRecord(payload, FsIpcChannels.remove);
      const abs = resolveSafePath(
        workspaceRoot,
        stringFrom(req, "path", FsIpcChannels.remove)
      );
      if (abs === path.resolve(workspaceRoot)) {
        throw new Error("Refusing to remove the workspace root");
      }
      const recursive = Boolean(
        (req.options as { recursive?: boolean } | undefined)?.recursive
      );
      await fsp.rm(abs, { recursive, force: true });
    }
  );

  // ---- move ---------------------------------------------------------------

  handle<{ from: FsPath; to: FsPath }, void>(
    FsIpcChannels.move,
    async (payload) => {
      const req = asRecord(payload, FsIpcChannels.move);
      const fromAbs = resolveSafePath(
        workspaceRoot,
        stringFrom(req, "from", FsIpcChannels.move)
      );
      const toAbs = resolveSafePath(
        workspaceRoot,
        stringFrom(req, "to", FsIpcChannels.move)
      );
      await fsp.mkdir(path.dirname(toAbs), { recursive: true });
      try {
        await fsp.rename(fromAbs, toAbs);
      } catch (err) {
        // Cross-device rename falls back to copy + unlink so a user who
        // stores `.vibomonitor/` on a different volume still gets atomic-ish
        // move semantics.
        if ((err as NodeJS.ErrnoException).code === "EXDEV") {
          await fsp.cp(fromAbs, toAbs, { recursive: true, force: true });
          await fsp.rm(fromAbs, { recursive: true, force: true });
          return;
        }
        throw err;
      }
    }
  );

  // ---- watch --------------------------------------------------------------

  handle<{ path: FsPath; options?: FsWatchOptions }, { watchId: string }>(
    FsIpcChannels.watchStart,
    async (payload) => {
      if (!sink.hasRenderer()) {
        throw new Error(
          "Cannot start watcher — no renderer is attached to receive events."
        );
      }
      const req = asRecord(payload, FsIpcChannels.watchStart);
      const abs = resolveSafePath(
        workspaceRoot,
        stringFrom(req, "path", FsIpcChannels.watchStart)
      );
      const options = (req.options as FsWatchOptions | undefined) ?? {};
      const watchId = `w-${randomUUID()}`;

      const ignoreDotfiles = options.ignoreDotfiles !== false;
      const recursive = Boolean(options.recursive);

      // Node's fs.watch supports `recursive` on Darwin and Windows natively;
      // on Linux it silently ignores the flag and only watches the top
      // directory. We still pass it for parity on the platforms that care.
      const fsWatcher = fs.watch(abs, { recursive }, (eventType, filename) => {
        if (!filename) return;
        const basename = path.basename(filename.toString());
        if (ignoreDotfiles && basename.startsWith(".")) return;
        const relPath = toWorkspaceRelative(
          workspaceRoot,
          path.join(abs, filename.toString())
        );
        const event: FsWatchEvent & { watchId: string } = {
          watchId,
          type: toWatchEventType(eventType),
          path: relPath
        };
        sink.broadcast(FsIpcChannels.watchEvent, event);
      });

      fsWatcher.on("error", (err) => {
        // Swallow and stop — a dead watcher shouldn't crash the main process.
        // Dev visibility only: avoid noisy user-facing logs in production.
        if (process.env.NODE_ENV !== "production") {
          // eslint-disable-next-line no-console
          console.error(`[vibonitor/desktop] watcher "${watchId}" errored`, err);
        }
        try {
          fsWatcher.close();
        } catch {
          /* ignore */
        }
        watchers.delete(watchId);
      });

      watchers.set(watchId, {
        watchId,
        nativePath: abs,
        fsWatcher,
        options
      });
      return { watchId };
    }
  );

  handle<{ watchId: string }, void>(FsIpcChannels.watchStop, async (payload) => {
    const req = asRecord(payload, FsIpcChannels.watchStop);
    const watchId = stringFrom(req, "watchId", FsIpcChannels.watchStop);
    const entry = watchers.get(watchId);
    if (!entry) return;
    try {
      entry.fsWatcher.close();
    } finally {
      watchers.delete(watchId);
    }
  });

  // ─── dispose ────────────────────────────────────────────────────────────

  return {
    async dispose() {
      for (const channel of installed) {
        try {
          ipcMain.removeHandler(channel);
        } catch {
          /* ignore — handler may already be gone */
        }
      }
      for (const entry of watchers.values()) {
        try {
          entry.fsWatcher.close();
        } catch {
          /* ignore */
        }
      }
      watchers.clear();
    }
  };
}

/**
 * Helper used by the router startup log to surface the chosen workspace
 * root without leaking the full home-directory path into production logs.
 */
export function redactWorkspaceRoot(root: string): string {
  const home = os.homedir();
  if (home && root.startsWith(home)) return `~${root.slice(home.length)}`;
  return root;
}

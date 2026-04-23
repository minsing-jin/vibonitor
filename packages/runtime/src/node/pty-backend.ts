/**
 * Server-side PTY backend used by the web mode of Vibonitor.
 *
 * Mirrors the shape of the desktop `PtyBackend` under
 * `apps/desktop/electron/ipc/terminal-handler.ts` so both runtimes can
 * share a single session/controller abstraction. The goals are:
 *   - Try to load `node-pty` for a real PTY. On failure (no native
 *     binding, production web deploy without compile toolchain, ...)
 *     fall back to `child_process.spawn` with piped stdio. The fallback
 *     loses job control / tput / isatty, but keeps the contract intact
 *     so higher-level code does not branch on backend kind.
 *   - Expose only `string` I/O. UTF-8 decoding happens in the backend
 *     so WebSocket / SSE consumers can forward chunks directly.
 *   - Keep shutdown idempotent — the session pool may call `kill()`
 *     on an already-exited backend during graceful-shutdown sweeps.
 */

import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";

export type PtyBackendKind = "node-pty" | "child-process-pipe";

export interface PtyBackendHandle {
  readonly kind: PtyBackendKind;
  readonly shell: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly cols: number;
  readonly rows: number;
  readonly pid: number | undefined;
  onData(cb: (chunk: string) => void): void;
  onExit(cb: (code: number | null, signal: string | null) => void): void;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(signal?: string): void;
}

export interface PtySpawnRequest {
  shell: string;
  args: readonly string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  cols: number;
  rows: number;
}

export type PtyFactory = (req: PtySpawnRequest) => PtyBackendHandle;

export function defaultShell(): string {
  if (process.platform === "win32") {
    return process.env.COMSPEC || "cmd.exe";
  }
  return process.env.SHELL || "/bin/bash";
}

/**
 * Try to load `node-pty` and return a factory. When the native binding
 * is missing the function returns `null` — callers should fall back to
 * the pipe-based factory instead of throwing, so the web mode keeps
 * running even without a native toolchain.
 */
export function tryCreateNodePtyFactory(): PtyFactory | null {
  try {
    // Hide the module specifier behind a runtime-only require so neither
    // tsc nor Next.js's webpack pass can statically follow the import
    // into node-pty's native `.node` binary (which webpack can't parse).
    // `createRequire` gives us Node's real require at runtime even inside
    // an ESM module graph; the module id is built at runtime so webpack's
    // parser sees an unknown expression and leaves it alone.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const nodeRequire = eval("require") as NodeRequire;
    const nodePtyId = ["node", "pty"].join("-");
    const nodePty = nodeRequire(nodePtyId) as {
      spawn: (
        shell: string,
        args: readonly string[],
        opts: {
          name?: string;
          cwd: string;
          env: NodeJS.ProcessEnv;
          cols: number;
          rows: number;
        }
      ) => {
        pid: number;
        onData: (cb: (data: string) => void) => void;
        onExit: (
          cb: (e: { exitCode: number; signal?: number }) => void
        ) => void;
        write: (data: string) => void;
        resize: (cols: number, rows: number) => void;
        kill: (signal?: string) => void;
      };
    };

    return (req) => {
      const pty = nodePty.spawn(req.shell, req.args.slice(), {
        name: "xterm-color",
        cwd: req.cwd,
        env: req.env,
        cols: req.cols,
        rows: req.rows,
      });

      return {
        kind: "node-pty",
        shell: req.shell,
        args: req.args,
        cwd: req.cwd,
        cols: req.cols,
        rows: req.rows,
        pid: pty.pid,
        onData(cb) {
          pty.onData(cb);
        },
        onExit(cb) {
          pty.onExit((e) => {
            cb(e.exitCode ?? null, e.signal ? String(e.signal) : null);
          });
        },
        write(data) {
          pty.write(data);
        },
        resize(cols, rows) {
          try {
            pty.resize(cols, rows);
          } catch {
            /* terminal may be gone — ignore */
          }
        },
        kill(signal) {
          try {
            pty.kill(signal);
          } catch {
            /* already exited */
          }
        },
      };
    };
  } catch {
    return null;
  }
}

export function createChildProcessPipeFactory(): PtyFactory {
  return (req) => {
    const child: ChildProcessWithoutNullStreams = spawn(
      req.shell,
      req.args.slice(),
      {
        cwd: req.cwd,
        env: req.env,
        stdio: ["pipe", "pipe", "pipe"],
        detached: false,
        windowsHide: true,
      }
    ) as ChildProcessWithoutNullStreams;

    const dataListeners = new Set<(chunk: string) => void>();
    const exitListeners = new Set<
      (code: number | null, signal: string | null) => void
    >();

    const onChunk = (chunk: Buffer) => {
      const str = chunk.toString("utf8");
      for (const l of dataListeners) l(str);
    };
    child.stdout.on("data", onChunk);
    child.stderr.on("data", onChunk);

    child.on("exit", (code, signal) => {
      for (const l of exitListeners) {
        l(code ?? null, signal ? String(signal) : null);
      }
    });

    child.on("error", (err) => {
      const str = `\r\n[vibonitor] shell error: ${err.message}\r\n`;
      for (const l of dataListeners) l(str);
      for (const l of exitListeners) l(null, null);
    });

    return {
      kind: "child-process-pipe",
      shell: req.shell,
      args: req.args,
      cwd: req.cwd,
      cols: req.cols,
      rows: req.rows,
      pid: child.pid,
      onData(cb) {
        dataListeners.add(cb);
      },
      onExit(cb) {
        exitListeners.add(cb);
      },
      write(data) {
        if (child.stdin.writable) child.stdin.write(data);
      },
      resize() {
        // Non-PTY pipes have no resize semantics. No-op.
      },
      kill(signal) {
        try {
          child.kill(signal as NodeJS.Signals | undefined);
        } catch {
          /* ignore */
        }
      },
    };
  };
}

/**
 * Return the best-available PTY factory for the current runtime. The
 * lookup is memoized so the `require("node-pty")` probe only runs once
 * per process boot.
 */
let cachedFactory: PtyFactory | null = null;
export function getDefaultPtyFactory(): PtyFactory {
  if (cachedFactory) return cachedFactory;
  cachedFactory =
    tryCreateNodePtyFactory() ?? createChildProcessPipeFactory();
  return cachedFactory;
}

export function describeActivePtyKind(): PtyBackendKind {
  return tryCreateNodePtyFactory() ? "node-pty" : "child-process-pipe";
}

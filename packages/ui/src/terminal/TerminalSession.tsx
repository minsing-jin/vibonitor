"use client";

/**
 * `<TerminalSession>` — mounts an xterm.js instance for one session.
 *
 * Responsibilities:
 *   - Dynamically import xterm + the `fit` and `serialize` addons on
 *     mount so the server bundle never touches the DOM-heavy surface.
 *   - Wire xterm keystrokes → `adapter.write(id, data)`.
 *   - Subscribe to live output and write chunks into xterm.
 *   - On mount, request a `snapshot()` and replay it before attaching
 *     live stream so restart hydration is seamless.
 *   - On unmount, serialize xterm's current screen via the serialize
 *     addon and hand it back via `onSerialize` so the host can persist
 *     it to the server.
 *   - Auto-fit on container resize using ResizeObserver and report new
 *     cols/rows via `adapter.resize()`.
 */

import * as React from "react";
import type { TerminalAdapter } from "./types.js";

export interface TerminalSessionProps {
  sessionId: string;
  adapter: TerminalAdapter;
  /** Called with the xterm-addon-serialize blob at unmount. */
  onSerialize?: (serialized: string) => void;
  /** Called with exit code when the PTY terminates. */
  onExit?: (exitCode: number | null, signal: string | null) => void;
  className?: string;
}

// Narrow types for the xterm surface we use. Full package typings are
// pulled in at runtime via the dynamic import below.
interface MinimalTerminal {
  open(container: HTMLElement): void;
  write(data: string): void;
  onData(cb: (data: string) => void): { dispose: () => void };
  dispose(): void;
  cols: number;
  rows: number;
  loadAddon(addon: unknown): void;
  focus?(): void;
}

interface MinimalFitAddon {
  fit(): void;
}

interface MinimalSerializeAddon {
  serialize(): string;
}

export function TerminalSession(props: TerminalSessionProps) {
  const { sessionId, adapter, onSerialize, onExit, className } = props;
  const hostRef = React.useRef<HTMLDivElement | null>(null);
  const termRef = React.useRef<MinimalTerminal | null>(null);
  const fitRef = React.useRef<MinimalFitAddon | null>(null);
  const serializeRef = React.useRef<MinimalSerializeAddon | null>(null);
  const [status, setStatus] = React.useState<"loading" | "ready" | "error">(
    "loading"
  );
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    let disposed = false;
    let cleanup: (() => void) | null = null;

    async function boot() {
      if (!hostRef.current) return;
      try {
        // Dynamic imports keep xterm out of any SSR bundle.
        const [xtermMod, fitMod, serializeMod, cssMod] = await Promise.all([
          import("xterm"),
          import("xterm-addon-fit"),
          import("xterm-addon-serialize"),
          // side-effect import for the default stylesheet — safe even
          // when rendered repeatedly because CSSStyleSheet is idempotent.
          import("xterm/css/xterm.css"),
        ]);
        void cssMod;
        if (disposed) return;

        const Terminal = (xtermMod as { Terminal: new (opts?: unknown) => MinimalTerminal }).Terminal;
        const FitAddon = (fitMod as { FitAddon: new () => MinimalFitAddon }).FitAddon;
        const SerializeAddon = (serializeMod as {
          SerializeAddon: new () => MinimalSerializeAddon;
        }).SerializeAddon;

        const term = new Terminal({
          convertEol: true,
          cursorBlink: true,
          fontFamily:
            "ui-monospace, SFMono-Regular, Menlo, Monaco, monospace",
          fontSize: 13,
          theme: {
            background: "#0a0a0a",
            foreground: "#e4e4e7",
          },
        });
        const fit = new FitAddon();
        const serialize = new SerializeAddon();
        term.loadAddon(fit);
        term.loadAddon(serialize);
        term.open(hostRef.current);
        termRef.current = term;
        fitRef.current = fit;
        serializeRef.current = serialize;

        // Snapshot replay first — we want the user to see their prior
        // scrollback before we connect to the live stream.
        try {
          const snap = await adapter.snapshot(sessionId);
          if (snap.scrollback) term.write(snap.scrollback);
        } catch {
          /* snapshot is optional */
        }

        // Auto-fit once the container is laid out.
        try {
          fit.fit();
          await adapter.resize(sessionId, term.cols, term.rows);
        } catch {
          /* ignore fit failure on tiny containers */
        }

        // Wire keystrokes → backend.
        const inputDispose = term.onData((data) => {
          void adapter.write(sessionId, data);
        });

        const resizeObserver = new ResizeObserver(() => {
          if (!fitRef.current) return;
          try {
            fitRef.current.fit();
            if (termRef.current) {
              void adapter.resize(
                sessionId,
                termRef.current.cols,
                termRef.current.rows
              );
            }
          } catch {
            /* ignore */
          }
        });
        if (hostRef.current) resizeObserver.observe(hostRef.current);

        // Subscribe to live stream.
        const unsubscribe = adapter.subscribe(sessionId, (event) => {
          if (disposed) return;
          if (event.type === "data") {
            term.write(event.chunk);
          } else if (event.type === "exit") {
            onExit?.(event.exitCode, event.signal);
            term.write(
              `\r\n[vibonitor] session exited (code=${event.exitCode ?? "?"}${
                event.signal ? `, signal=${event.signal}` : ""
              })\r\n`
            );
          }
        });

        try {
          term.focus?.();
        } catch {
          /* ignore */
        }

        setStatus("ready");

        cleanup = () => {
          try {
            inputDispose.dispose();
          } catch {
            /* ignore */
          }
          try {
            resizeObserver.disconnect();
          } catch {
            /* ignore */
          }
          try {
            unsubscribe();
          } catch {
            /* ignore */
          }
          let serializedForDetach = "";
          try {
            if (serializeRef.current) {
              serializedForDetach = serializeRef.current.serialize();
              onSerialize?.(serializedForDetach);
            }
          } catch {
            /* ignore */
          }
          // Detach (not destroy) on unmount: a route change, tab switch,
          // or TerminalPane re-key must never kill the backing PTY.
          // AC 5 durability — persist scrollback + flip status to suspended.
          try {
            void adapter.detach(sessionId, {
              scrollback: serializedForDetach,
              history: [],
            });
          } catch {
            /* ignore — detach is best-effort */
          }
          try {
            term.dispose();
          } catch {
            /* ignore */
          }
        };
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
        setStatus("error");
      }
    }

    void boot();

    return () => {
      disposed = true;
      cleanup?.();
      termRef.current = null;
      fitRef.current = null;
      serializeRef.current = null;
    };
    // sessionId should drive a full re-mount if it changes, so include it.
  }, [adapter, onExit, onSerialize, sessionId]);

  return (
    <div
      className={className}
      style={{ width: "100%", height: "100%", minHeight: 200 }}
      data-testid="terminal-session"
      data-session-id={sessionId}
    >
      <div
        ref={hostRef}
        style={{
          width: "100%",
          height: "100%",
          minHeight: 200,
          backgroundColor: "#0a0a0a",
        }}
      />
      {status === "loading" ? (
        <div className="p-2 text-[11px] text-zinc-500">Booting terminal…</div>
      ) : null}
      {status === "error" ? (
        <div className="p-2 text-[11px] text-red-300">
          Terminal error: {error ?? "unknown"}
        </div>
      ) : null}
    </div>
  );
}

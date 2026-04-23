"use client";

/**
 * Runtime-abstraction for the terminal UI. Picks a concrete adapter
 * based on whether the desktop preload bridge is present on `window`.
 *
 * - Desktop adapter: forwards everything to `window.vibonitor.ipc.invoke`
 *   (matches the channel names in `apps/desktop/electron/ipc/terminal-handler.ts`).
 * - HTTP / SSE adapter: talks to the Next.js API routes under
 *   `/api/vibo/terminal/*`. SSE was chosen over WebSockets because
 *   Next.js 15 app-router handlers natively support `ReadableStream`
 *   responses with `Content-Type: text/event-stream`; adding a WS
 *   server would require an extra runtime surface (custom server or
 *   a Turbopack patch) that is out of scope for this MVP.
 *
 * SSE reconnect contract (T6 of Batch D):
 *   - The HTTP adapter's `subscribe()` returns an unsubscribe callback.
 *   - Inside `subscribe()` we loop: start a `fetch` to the SSE stream,
 *     read chunks until the server closes or an error interrupts us,
 *     then sleep `RECONNECT_DELAY_MS` and re-subscribe — up to
 *     `MAX_RECONNECT_ATTEMPTS` consecutive failures.
 *   - A clean `type:"exit"` event breaks the loop and does NOT reconnect
 *     — the session is gone.
 *   - `AbortController.abort()` from the returned unsubscribe also
 *     breaks the loop immediately.
 *
 * We deliberately do NOT use `EventSource`: it cannot send the
 * `Accept: text/event-stream` header variant Next needs for caching
 * bypass and cannot be fetched with `cache: no-store` semantics. A
 * manual fetch + ReadableStream loop gives us explicit control.
 */

import type {
  TerminalAdapter,
  TerminalScope,
  TerminalSessionSummary,
  TerminalStreamMessage,
} from "./types.js";

type DesktopBridge = {
  runtime?: string;
  ipc?: {
    invoke<P, R>(channel: string, payload: P): Promise<R>;
    subscribe?<T>(channel: string, listener: (event: T) => void): () => void;
  };
};

const RECONNECT_DELAY_MS = 1_000;
const MAX_RECONNECT_ATTEMPTS = 5;

function getDesktopBridge(): DesktopBridge | null {
  if (typeof globalThis === "undefined") return null;
  const g = globalThis as unknown as { window?: { vibonitor?: DesktopBridge } };
  const bridge = g.window?.vibonitor;
  if (!bridge) return null;
  if (bridge.runtime !== "desktop") return null;
  return bridge;
}

function scopeQuery(scope: TerminalScope): string {
  const params = new URLSearchParams();
  params.set("scope", scope.kind);
  params.set("scopeId", scope.id);
  return params.toString();
}

function parseSseEvent(chunk: string): TerminalStreamMessage[] {
  // Each SSE event is separated by a blank line; each line starts with
  // "data: " (we also tolerate the optional "event:" header).
  const events: TerminalStreamMessage[] = [];
  const blocks = chunk.split(/\n\n/);
  for (const block of blocks) {
    const lines = block.split(/\n/);
    let data = "";
    for (const line of lines) {
      if (line.startsWith("data:")) {
        data += line.slice(5).replace(/^\s/, "");
      }
    }
    if (!data) continue;
    try {
      const parsed = JSON.parse(data) as TerminalStreamMessage;
      if (parsed && typeof parsed === "object" && "type" in parsed) {
        events.push(parsed);
      }
    } catch {
      /* ignore malformed chunk */
    }
  }
  return events;
}

function mapDesktopStatus(
  status: string
): TerminalSessionSummary["status"] {
  if (status === "exited") return "exited";
  if (status === "detached" || status === "suspended") return "suspended";
  if (status === "starting") return "starting";
  return "running";
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true }
    );
  });
}

function createHttpAdapter(): TerminalAdapter {
  return {
    isSupported() {
      return typeof fetch !== "undefined";
    },
    async create(init) {
      const res = await fetch("/api/vibo/terminal/create", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(init),
      });
      if (!res.ok) throw new Error(`create failed: ${res.status}`);
      const body = (await res.json()) as {
        ok: boolean;
        session?: TerminalSessionSummary;
        message?: string;
      };
      if (!body.ok || !body.session) {
        throw new Error(body.message ?? "create failed");
      }
      return body.session;
    },
    async list(scope) {
      const res = await fetch(`/api/vibo/terminal/list?${scopeQuery(scope)}`);
      if (!res.ok) throw new Error(`list failed: ${res.status}`);
      const body = (await res.json()) as {
        ok: boolean;
        sessions?: TerminalSessionSummary[];
      };
      return body.sessions ?? [];
    },
    async destroy(sessionId, serialized) {
      const url = `/api/vibo/terminal/${encodeURIComponent(sessionId)}`;
      await fetch(url, {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: serialized ? JSON.stringify({ scrollback: serialized }) : "{}",
      });
    },
    async detach(sessionId, snap) {
      // POST to the snapshot route with `suspend: true` so the server
      // persists scrollback + history and flips status to "suspended".
      // The PTY process is deliberately left alive — a later mount will
      // reconnect and replay the scrollback. This is the route-change /
      // unmount path; the user-visible "Close tab" button uses destroy().
      const url = `/api/vibo/terminal/${encodeURIComponent(sessionId)}/snapshot`;
      try {
        await fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            scrollback: typeof snap.scrollback === "string" ? snap.scrollback : "",
            history: Array.isArray(snap.history) ? snap.history : [],
            suspend: true,
          }),
          keepalive: true,
        });
      } catch {
        /* detach is best-effort; the PTY stays alive regardless */
      }
    },
    async write(sessionId, data) {
      const url = `/api/vibo/terminal/${encodeURIComponent(sessionId)}/input`;
      await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ data }),
      });
    },
    async resize(sessionId, cols, rows) {
      const url = `/api/vibo/terminal/${encodeURIComponent(sessionId)}/input`;
      await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ resize: { cols, rows } }),
      });
    },
    async snapshot(sessionId) {
      const url = `/api/vibo/terminal/${encodeURIComponent(sessionId)}/snapshot`;
      const res = await fetch(url);
      if (!res.ok) throw new Error(`snapshot failed: ${res.status}`);
      const body = (await res.json()) as {
        ok: boolean;
        scrollback?: string;
        history?: string[];
      };
      return {
        scrollback: body.scrollback ?? "",
        history: body.history ?? [],
      };
    },
    subscribe(sessionId, onEvent) {
      const url = `/api/vibo/terminal/${encodeURIComponent(sessionId)}/stream`;
      const outer = new AbortController();
      // Track whether the server signaled `exit` — once it has, we do
      // not reconnect even if the loop would otherwise be eligible.
      let exited = false;

      void (async () => {
        let attempt = 0;
        while (!outer.signal.aborted && !exited) {
          // Each iteration opens a fresh fetch. When the stream closes
          // cleanly (server-side controller.close()) we fall out of the
          // reader loop and try to reconnect.
          try {
            const res = await fetch(url, {
              signal: outer.signal,
              headers: { accept: "text/event-stream" },
              cache: "no-store",
            });
            if (!res.body) {
              // No body means the route errored before it could emit.
              // Bail early — retrying is unlikely to help.
              break;
            }
            const reader = res.body.getReader();
            const decoder = new TextDecoder("utf-8");
            let buffer = "";
            while (!outer.signal.aborted && !exited) {
              const { value, done } = await reader.read();
              if (done) break;
              buffer += decoder.decode(value, { stream: true });
              const lastBoundary = buffer.lastIndexOf("\n\n");
              if (lastBoundary === -1) continue;
              const processed = buffer.slice(0, lastBoundary + 2);
              buffer = buffer.slice(lastBoundary + 2);
              for (const event of parseSseEvent(processed)) {
                onEvent(event);
                if (event.type === "exit") {
                  exited = true;
                }
              }
            }
            // Clean disconnect (server closed stream, not exit). Reset
            // the attempt counter so we don't consume retries for a
            // normal proxy idle-timeout.
            attempt = 0;
          } catch {
            // Network error or server hangup. Only retry if we haven't
            // blown the budget yet.
            if (outer.signal.aborted || exited) break;
          }

          if (exited || outer.signal.aborted) break;
          attempt += 1;
          if (attempt > MAX_RECONNECT_ATTEMPTS) break;
          await sleep(RECONNECT_DELAY_MS, outer.signal);
        }
      })();

      return () => {
        outer.abort();
      };
    },
  };
}

// IPC channel names below mirror `TerminalIpcChannels` from
// `@vibonitor/runtime/src/contracts/terminal.ts`. The UI package does not
// depend on `@vibonitor/runtime` (which carries Node.js native bindings), so
// the constants are duplicated here as string literals. When renaming channels,
// update both this file and `packages/runtime/src/contracts/terminal.ts`.
function createDesktopAdapter(bridge: DesktopBridge): TerminalAdapter {
  const ipc = bridge.ipc!;
  return {
    isSupported() {
      return true;
    },
    async create(init) {
      const meta = await ipc.invoke<
        {
          cwd: string;
          sessionKey?: string;
          shell?: string;
          cols?: number;
          rows?: number;
          env?: Record<string, string>;
        },
        {
          id: string;
          shell: string;
          cwd: string;
          cols: number;
          rows: number;
          status: string;
          createdAt: number;
          lastActivityAt: number;
          sessionKey?: string;
        }
      >("runtime/terminal.spawn", {
        cwd: init.cwd ?? "",
        shell: init.shell,
        sessionKey: init.scope.kind + ":" + init.scope.id,
      });
      return {
        id: meta.id,
        shell: meta.shell,
        cwd: meta.cwd,
        cols: meta.cols,
        rows: meta.rows,
        status: mapDesktopStatus(meta.status),
        pid: null,
        exitCode: null,
        signal: null,
        createdAt: meta.createdAt,
        lastActivityAt: meta.lastActivityAt,
        title: meta.shell,
        treeNodeId: init.scope.kind === "project" ? init.scope.id : null,
        kanbanIssueId: init.scope.kind === "kanban_card" ? init.scope.id : null,
      };
    },
    async list() {
      const metas = await ipc.invoke<void, Array<{
        id: string;
        shell: string;
        cwd: string;
        cols: number;
        rows: number;
        status: string;
        createdAt: number;
        lastActivityAt: number;
        sessionKey?: string;
      }>>("runtime/terminal.list", undefined);
      return metas.map((meta) => ({
        id: meta.id,
        shell: meta.shell,
        cwd: meta.cwd,
        cols: meta.cols,
        rows: meta.rows,
        status: mapDesktopStatus(meta.status),
        pid: null,
        exitCode: null,
        signal: null,
        createdAt: meta.createdAt,
        lastActivityAt: meta.lastActivityAt,
        title: meta.shell,
        treeNodeId: null,
        kanbanIssueId: null,
      }));
    },
    async destroy(sessionId) {
      await ipc.invoke<{ sessionId: string }, void>("runtime/terminal.destroy", {
        sessionId,
      });
    },
    async detach(sessionId, snap) {
      // Try the dedicated desktop channel first. If the preload bridge does
      // not implement it we fall back to a scrollback-only persistence call
      // that leaves the PTY untouched. Critically, we NEVER forward to
      // `runtime/terminal.destroy` here — detach must not kill the shell.
      try {
        await ipc.invoke<
          { sessionId: string; scrollback?: string; history?: string[] },
          void
        >("runtime/terminal.detach", {
          sessionId,
          scrollback: typeof snap.scrollback === "string" ? snap.scrollback : "",
          history: Array.isArray(snap.history) ? snap.history : [],
        });
        return;
      } catch {
        // Desktop host is older than the detach channel — fall back.
      }
      // The desktop runtime keeps its own scrollback buffer; we just hand
      // back whatever xterm serialized so it matches the next replay.
      try {
        await ipc.invoke<
          { sessionId: string; scrollback?: string },
          void
        >("runtime/terminal.replaceScrollback", {
          sessionId,
          scrollback: typeof snap.scrollback === "string" ? snap.scrollback : "",
        });
      } catch {
        /* best-effort */
      }
    },
    async write(sessionId, data) {
      await ipc.invoke<{ sessionId: string; data: string }, void>(
        "runtime/terminal.write",
        { sessionId, data }
      );
    },
    async resize(sessionId, cols, rows) {
      await ipc.invoke<
        { sessionId: string; cols: number; rows: number },
        void
      >("runtime/terminal.resize", { sessionId, cols, rows });
    },
    async snapshot(sessionId) {
      const scrollback = await ipc.invoke<
        { sessionId: string; limit?: number },
        string
      >("runtime/terminal.scrollback", { sessionId });
      return { scrollback, history: [] };
    },
    subscribe(sessionId, onEvent) {
      if (!ipc.subscribe) return () => {};
      const unsubData = ipc.subscribe!<{
        sessionId: string;
        chunk: string;
      }>("runtime/terminal.data", (event) => {
        if (event.sessionId !== sessionId) return;
        onEvent({
          type: "data",
          sessionId: event.sessionId,
          chunk: event.chunk,
        });
      });
      const unsubExit = ipc.subscribe!<{
        sessionId: string;
        exitCode: number | null;
        signal: string | null;
      }>("runtime/terminal.exit", (event) => {
        if (event.sessionId !== sessionId) return;
        onEvent({
          type: "exit",
          sessionId: event.sessionId,
          exitCode: event.exitCode,
          signal: event.signal,
        });
      });
      return () => {
        unsubData();
        unsubExit();
      };
    },
  };
}

/**
 * Pick the best adapter for the current runtime.
 */
export function resolveTerminalAdapter(): TerminalAdapter {
  const bridge = getDesktopBridge();
  if (bridge?.ipc) return createDesktopAdapter(bridge);
  return createHttpAdapter();
}

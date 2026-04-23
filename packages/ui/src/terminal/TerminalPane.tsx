"use client";

/**
 * `<TerminalPane>` — tabbed holder for multiple `<TerminalSession>`s.
 *
 * Renders a row of tabs (one per live session) with a "New" button and
 * a close affordance per tab. The active session gets a full-size
 * `<TerminalSession>` child; inactive sessions are remounted on tab
 * switch (xterm does not support hidden-but-mounted instances well —
 * remounting replays the scrollback snapshot which is fast).
 *
 * This component is presentational with respect to scope: the host
 * passes `{ kind: "project"|"kanban_card", id }` and we fetch/create
 * sessions via `useTerminalSessions(scope)`.
 */

import * as React from "react";
import { cn } from "../lib/cn.js";
import { TerminalSession } from "./TerminalSession.js";
import { useTerminalSessions } from "./hooks.js";
import type { TerminalAdapter, TerminalScope } from "./types.js";

export interface TerminalPaneProps {
  scope: TerminalScope;
  defaultCwd?: string;
  className?: string;
  /** Optional header label (e.g. project name). */
  label?: string;
  /**
   * Adapter override. When omitted, `useTerminalSessions` calls
   * `resolveTerminalAdapter()` to pick the best adapter for the current
   * runtime. Pass an explicit adapter to isolate the component from
   * runtime-detection in tests or Storybook.
   */
  adapter?: TerminalAdapter;
}

export function TerminalPane({
  scope,
  defaultCwd,
  className,
  label,
  adapter: adapterProp,
}: TerminalPaneProps) {
  const {
    adapter,
    sessions,
    activeId,
    setActiveId,
    createSession,
    destroySession,
    status,
    error,
    supported,
  } = useTerminalSessions({ scope, defaultCwd, adapter: adapterProp });

  const handleCreate = React.useCallback(() => {
    void createSession();
  }, [createSession]);

  // Surface the latest create/destroy failure inline so a rejected
  // spawn (e.g. the terminal-create route refusing a sentinel
  // `__default__` scope with HTTP 400) does not silently fail the
  // user's click. The hook already writes the fetch error into
  // `error` without flipping `status` to "error" on create paths,
  // so we render the caption whenever a message is present.
  const createError = error;

  const handleClose = React.useCallback(
    async (id: string) => {
      // Ask xterm (via its onSerialize callback inside TerminalSession)
      // to hand us the scrollback. Since the session component is the
      // one holding the serializer, we cannot get it from here — so we
      // destroy with no scrollback; the persisted row falls back to
      // the server-side append-only buffer. `destroySession` kills the
      // PTY; it is ONLY invoked from explicit close affordances (the
      // per-tab × and the active-session "Close" button below).
      await destroySession(id);
    },
    [destroySession]
  );

  const handleCloseActive = React.useCallback(() => {
    if (!activeId) return;
    void handleClose(activeId);
  }, [activeId, handleClose]);

  React.useEffect(() => {
    // Auto-create the first session if none exist once the list loads.
    if (status === "ready" && sessions.length === 0) {
      void createSession();
    }
  }, [status, sessions.length, createSession]);

  const activeSession = sessions.find((s) => s.id === activeId) ?? null;

  return (
    <section
      className={cn(
        "flex h-full min-h-[260px] w-full flex-col rounded-t-md border border-zinc-800 bg-zinc-950",
        className
      )}
      data-testid="terminal-pane"
      data-scope-kind={scope.kind}
      data-scope-id={scope.id}
    >
      <header className="flex items-center gap-2 border-b border-zinc-800 bg-zinc-900/60 px-2 py-1">
        <span className="text-[11px] uppercase tracking-[0.18em] text-zinc-500">
          Terminal{label ? ` · ${label}` : ""}
        </span>
        <div className="mx-2 flex flex-1 items-center gap-1 overflow-x-auto">
          {sessions.map((s) => (
            <button
              key={s.id}
              type="button"
              onClick={() => setActiveId(s.id)}
              className={cn(
                "group flex shrink-0 items-center gap-2 rounded px-2 py-1 text-xs",
                s.id === activeId
                  ? "bg-zinc-800 text-zinc-100"
                  : "text-zinc-400 hover:bg-zinc-800/60 hover:text-zinc-200"
              )}
              data-testid="terminal-tab"
              data-session-id={s.id}
            >
              <span className="max-w-[160px] truncate">
                {s.title || s.shell}
              </span>
              <span
                role="button"
                aria-label="close session"
                onClick={(e) => {
                  e.stopPropagation();
                  void handleClose(s.id);
                }}
                className="rounded px-1 text-[11px] text-zinc-500 opacity-60 hover:bg-zinc-700 hover:text-red-300 group-hover:opacity-100"
              >
                ×
              </span>
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={handleCreate}
          disabled={!supported}
          className="rounded border border-zinc-700 px-2 py-1 text-xs text-zinc-200 hover:bg-zinc-800 disabled:opacity-60"
        >
          + New
        </button>
        <button
          type="button"
          onClick={handleCloseActive}
          disabled={!activeId}
          title="Kill the active PTY. Route changes and tab switches DO NOT require this — they auto-detach and rehydrate."
          data-testid="terminal-pane-close-active"
          className="rounded border border-zinc-800 px-2 py-1 text-xs text-zinc-400 hover:border-red-900 hover:text-red-300 disabled:opacity-40"
        >
          Close session
        </button>
      </header>
      <div className="relative flex-1 bg-[#0a0a0a]">
        {status === "loading" ? (
          <div className="p-3 text-[11px] text-zinc-500">
            Loading sessions…
          </div>
        ) : null}
        {status === "error" ? (
          <div className="p-3 text-[11px] text-red-300">
            Terminal error: {error ?? "unknown"}
          </div>
        ) : null}
        {status !== "error" && createError ? (
          <div
            className="px-3 py-2 text-[11px] text-red-300"
            data-testid="terminal-pane-error"
          >
            {createError}
          </div>
        ) : null}
        {!supported ? (
          <div className="p-3 text-[11px] text-amber-300">
            No PTY available in this runtime.
          </div>
        ) : null}
        {activeSession ? (
          <TerminalSession
            key={activeSession.id}
            sessionId={activeSession.id}
            adapter={adapter}
            className="h-full"
          />
        ) : status === "ready" ? (
          <div className="flex h-full items-center justify-center p-6 text-sm text-zinc-500">
            No active session. Click “+ New” to open one.
          </div>
        ) : null}
      </div>
    </section>
  );
}

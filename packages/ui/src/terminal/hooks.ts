"use client";

/**
 * `useTerminalSessions(scope)` — the terminal-pane data hook.
 *
 * Responsibilities:
 *   - Load the session list scoped to a project node or kanban card.
 *   - Track the currently-active session id (tabs UI).
 *   - Create new sessions, destroy sessions, and forward scrollback
 *     on-close (serialize + ship to server via adapter).
 *   - Surface an adapter handle so `<TerminalSession>` can wire xterm
 *     directly to write/resize/subscribe.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { resolveTerminalAdapter } from "./adapter.js";
import type {
  TerminalAdapter,
  TerminalScope,
  TerminalSessionSummary,
} from "./types.js";

export interface UseTerminalSessionsOptions {
  /** Owner scope — either a project node or a kanban card. */
  scope: TerminalScope;
  /** Default cwd for newly-created sessions. */
  defaultCwd?: string;
  /** Adapter override — used by tests. */
  adapter?: TerminalAdapter;
}

export interface UseTerminalSessionsResult {
  adapter: TerminalAdapter;
  sessions: TerminalSessionSummary[];
  activeId: string | null;
  setActiveId: (id: string | null) => void;
  status: "idle" | "loading" | "ready" | "error";
  error: string | null;
  refresh: () => Promise<void>;
  createSession: (init?: {
    cwd?: string;
    shell?: string;
  }) => Promise<TerminalSessionSummary | null>;
  destroySession: (sessionId: string, serialized?: string) => Promise<void>;
  supported: boolean;
}

export function useTerminalSessions(
  options: UseTerminalSessionsOptions
): UseTerminalSessionsResult {
  const adapter = useMemo(
    () => options.adapter ?? resolveTerminalAdapter(),
    [options.adapter]
  );
  const [sessions, setSessions] = useState<TerminalSessionSummary[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [status, setStatus] =
    useState<UseTerminalSessionsResult["status"]>("idle");
  const [error, setError] = useState<string | null>(null);
  const scopeRef = useRef(options.scope);
  scopeRef.current = options.scope;

  const refresh = useCallback(async () => {
    setStatus("loading");
    setError(null);
    try {
      const list = await adapter.list(scopeRef.current);
      setSessions(list);
      setStatus("ready");
      setActiveId((prev) => {
        if (prev && list.some((s) => s.id === prev)) return prev;
        return list.length > 0 ? list[0].id : null;
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setStatus("error");
    }
  }, [adapter]);

  useEffect(() => {
    void refresh();
  }, [refresh, options.scope.id, options.scope.kind]);

  const createSession = useCallback(
    async (init: { cwd?: string; shell?: string } = {}) => {
      try {
        const session = await adapter.create({
          scope: scopeRef.current,
          cwd: init.cwd ?? options.defaultCwd,
          shell: init.shell,
        });
        setSessions((prev) => [session, ...prev]);
        setActiveId(session.id);
        return session;
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
        return null;
      }
    },
    [adapter, options.defaultCwd]
  );

  const destroySession = useCallback(
    async (sessionId: string, serialized?: string) => {
      try {
        await adapter.destroy(sessionId, serialized);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setSessions((prev) => prev.filter((s) => s.id !== sessionId));
        setActiveId((prev) => {
          if (prev !== sessionId) return prev;
          return null;
        });
      }
    },
    [adapter]
  );

  return {
    adapter,
    sessions,
    activeId,
    setActiveId,
    status,
    error,
    refresh,
    createSession,
    destroySession,
    supported: adapter.isSupported(),
  };
}

"use client";

/**
 * Client-side hooks for the sidebar.
 *
 * `useTreeNodes` is the single entrypoint for fetching + mutating the
 * tree projection. It owns:
 *   - the initial GET to `/api/vibo/tree`
 *   - optimistic updates when a user drops a node
 *   - the POST back to the server (`/api/vibo/tree/move`)
 *   - the "file move is web-unsupported" toast signal (emitted via the
 *     returned `unsupportedFileMove` flag — the host renders the UI).
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { applyMove } from "./flatten.js";
import type {
  SidebarMoveEvent,
  SidebarNode,
} from "./types.js";

type Status = "idle" | "loading" | "ready" | "error";

export interface UseTreeNodesOptions {
  /** Override for tests or non-default route mounts. */
  endpoint?: string;
  /** Optional abortable fetch implementation — injected in tests. */
  fetcher?: typeof fetch;
  /** Called when a file move was requested on a host that can't perform it. */
  onUnsupportedFileMove?: (node: SidebarNode) => void;
  /** Called after a successful move-ACK so the host can emit telemetry. */
  onMoveApplied?: (event: SidebarMoveEvent) => void;
  /**
   * Whether `file`-kind moves should be dispatched. Web defaults to
   * `false` (the desktop IPC bridge flips it to `true`).
   */
  fileMoveEnabled?: boolean;
}

export interface UseTreeNodesResult {
  nodes: SidebarNode[];
  status: Status;
  error: string | null;
  refresh: () => Promise<void>;
  commitMove: (event: SidebarMoveEvent) => Promise<void>;
}

function detectFileMoveCapability(): boolean {
  if (typeof globalThis === "undefined") return false;
  // The desktop preload exposes `window.vibonitor.runtime === "desktop"`
  // and a `moveFile` bridge. The web runtime does not.
  const bridge = (globalThis as unknown as {
    window?: { vibonitor?: { runtime?: string; moveFile?: unknown } };
  }).window?.vibonitor;
  return bridge?.runtime === "desktop" && typeof bridge?.moveFile === "function";
}

export function useTreeNodes(options: UseTreeNodesOptions = {}): UseTreeNodesResult {
  const endpoint = options.endpoint ?? "/api/vibo/tree";
  const fetcher = options.fetcher ?? (typeof fetch !== "undefined" ? fetch : undefined);
  const [nodes, setNodes] = useState<SidebarNode[]>([]);
  const [status, setStatus] = useState<Status>("idle");
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const fileMoveEnabled = useMemo(
    () => options.fileMoveEnabled ?? detectFileMoveCapability(),
    [options.fileMoveEnabled]
  );

  const load = useCallback(async () => {
    if (!fetcher) {
      setStatus("error");
      setError("fetch is not available in this runtime");
      return;
    }
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setStatus("loading");
    setError(null);
    try {
      const res = await fetcher(endpoint, { signal: ctrl.signal });
      if (!res.ok) throw new Error(`GET ${endpoint} → ${res.status}`);
      const body = (await res.json()) as { ok: boolean; nodes?: SidebarNode[]; message?: string };
      if (!body.ok || !body.nodes) {
        throw new Error(body.message ?? "tree fetch failed");
      }
      setNodes(body.nodes);
      setStatus("ready");
    } catch (e) {
      if ((e as { name?: string }).name === "AbortError") return;
      setError(e instanceof Error ? e.message : String(e));
      setStatus("error");
    }
  }, [endpoint, fetcher]);

  useEffect(() => {
    void load();
    return () => {
      abortRef.current?.abort();
    };
  }, [load]);

  const commitMove = useCallback(
    async (event: SidebarMoveEvent) => {
      const now = new Date().toISOString();

      // Apply optimistically so the UI feels instant. On failure we roll
      // back below by re-fetching from the server.
      const previous = nodes;
      const next = applyMove(previous, event.source.id, event.newParentId, event.newPosition, now);
      setNodes(next);

      // File nodes need a real FS rename; on the web host we surface a
      // toast via the caller and abort the server call (there's nothing
      // for SQLite to do — files stay at their on-disk path).
      if (event.source.kind === "file" && !fileMoveEnabled) {
        options.onUnsupportedFileMove?.(event.source);
        setNodes(previous); // revert optimistic update
        return;
      }

      if (!fetcher) return;
      try {
        const res = await fetcher(`${endpoint}/move`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            id: event.source.id,
            parent_id: event.newParentId,
            position: event.newPosition,
            kind: event.source.kind,
          }),
        });
        if (!res.ok) {
          throw new Error(`POST ${endpoint}/move → ${res.status}`);
        }
        options.onMoveApplied?.(event);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
        // Reconcile with server truth.
        void load();
      }
    },
    [endpoint, fetcher, fileMoveEnabled, load, nodes, options]
  );

  return { nodes, status, error, refresh: load, commitMove };
}

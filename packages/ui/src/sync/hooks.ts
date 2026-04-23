"use client";

/**
 * `useSync(projectId)` — the Pull/Push toolbar's data hook.
 *
 * - `GET /api/vibo/sync/status?projectId=...` for the dirty counts + rows
 * - `POST /api/vibo/sync/pull` / `push` for the explicit actions
 * - surfaces the latest `SyncConflict` (if any) so the host can render
 *   the `<ConflictResolutionDialog>` inline
 */

import { useCallback, useEffect, useState } from "react";
import type { SyncConflict, SyncStatusRow } from "./types.js";

export interface UseSyncOptions {
  projectId: string;
  fetcher?: typeof fetch;
}

export interface UseSyncResult {
  rows: SyncStatusRow[];
  dirtyLocal: number;
  dirtyRemote: number;
  conflicts: number;
  status: "idle" | "loading" | "ready" | "error";
  error: string | null;
  activeConflict: SyncConflict | null;
  closeConflict: () => void;
  refresh: () => Promise<void>;
  pull: () => Promise<void>;
  push: () => Promise<void>;
  resolve: (args: {
    entity_type: string;
    entity_id: string;
    merged_content: string;
    proposal_id: string;
  }) => Promise<boolean>;
}

interface ApiStatus {
  ok: boolean;
  rows?: SyncStatusRow[];
  message?: string;
}

interface ApiPullPush {
  ok: boolean;
  rows?: SyncStatusRow[];
  conflict?: SyncConflict;
  conflicts?: SyncConflict[];
  message?: string;
}

interface ApiResolve {
  ok: boolean;
  message?: string;
}

export function useSync(options: UseSyncOptions): UseSyncResult {
  const { projectId } = options;
  const fetcher =
    options.fetcher ?? (typeof fetch !== "undefined" ? fetch : undefined);
  const [rows, setRows] = useState<SyncStatusRow[]>([]);
  const [status, setStatus] =
    useState<UseSyncResult["status"]>("idle");
  const [error, setError] = useState<string | null>(null);
  const [activeConflict, setActiveConflict] =
    useState<SyncConflict | null>(null);

  const dirtyLocal = rows.filter((r) => r.local_dirty).length;
  const dirtyRemote = rows.filter((r) => r.remote_dirty).length;
  const conflicts = rows.filter((r) => r.state === "conflict").length;

  const refresh = useCallback(async () => {
    if (!fetcher) {
      setStatus("error");
      setError("fetch unavailable");
      return;
    }
    setStatus("loading");
    setError(null);
    try {
      const res = await fetcher(
        `/api/vibo/sync/status?projectId=${encodeURIComponent(projectId)}`
      );
      const body = (await res.json()) as ApiStatus;
      if (!res.ok || !body.ok) {
        throw new Error(body.message ?? `status ${res.status}`);
      }
      setRows(body.rows ?? []);
      setStatus("ready");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setStatus("error");
    }
  }, [fetcher, projectId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const handleConflictPayload = useCallback((body: ApiPullPush) => {
    if (body.conflict) {
      setActiveConflict(body.conflict);
    } else if (body.conflicts && body.conflicts.length > 0) {
      setActiveConflict(body.conflicts[0]);
    }
  }, []);

  const pull = useCallback(async () => {
    if (!fetcher) return;
    try {
      const res = await fetcher(`/api/vibo/sync/pull`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ projectId }),
      });
      const body = (await res.json()) as ApiPullPush;
      if (!res.ok) {
        handleConflictPayload(body);
        if (res.status !== 409) {
          throw new Error(body.message ?? `pull ${res.status}`);
        }
      }
      setRows(body.rows ?? rows);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      void refresh();
    }
  }, [fetcher, handleConflictPayload, projectId, refresh, rows]);

  const push = useCallback(async () => {
    if (!fetcher) return;
    try {
      const res = await fetcher(`/api/vibo/sync/push`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ projectId }),
      });
      const body = (await res.json()) as ApiPullPush;
      if (!res.ok) {
        handleConflictPayload(body);
        if (res.status !== 409) {
          throw new Error(body.message ?? `push ${res.status}`);
        }
      }
      setRows(body.rows ?? rows);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      void refresh();
    }
  }, [fetcher, handleConflictPayload, projectId, refresh, rows]);

  const resolve = useCallback(
    async (args: {
      entity_type: string;
      entity_id: string;
      merged_content: string;
      proposal_id: string;
    }) => {
      if (!fetcher) return false;
      try {
        const res = await fetcher(`/api/vibo/sync/resolve`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ ...args, projectId }),
        });
        const body = (await res.json()) as ApiResolve;
        if (!res.ok || !body.ok) {
          throw new Error(body.message ?? `resolve ${res.status}`);
        }
        setActiveConflict(null);
        await refresh();
        return true;
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
        return false;
      }
    },
    [fetcher, projectId, refresh]
  );

  return {
    rows,
    dirtyLocal,
    dirtyRemote,
    conflicts,
    status,
    error,
    activeConflict,
    closeConflict: () => setActiveConflict(null),
    refresh,
    pull,
    push,
    resolve,
  };
}

"use client";

/**
 * `useKanbanBoard` — fetch the kanban view-model for one project and
 * apply optimistic updates when the host moves or creates a card.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  KanbanColumnMapping,
  KanbanColumnView,
  KanbanIssueView,
  KanbanMoveEvent,
} from "./types.js";

/** Partial patch the detail panel can send for a kanban issue. */
export interface KanbanIssuePatch {
  title?: string;
  body?: string;
  labels?: string[];
  milestone?: string | null;
  assignees?: string[];
  status?: string;
}

export interface UseKanbanBoardOptions {
  projectId: string;
  endpoint?: string;
  fetcher?: typeof fetch;
  /**
   * Stable column definition. This is deliberately a prop so the host
   * can pull column metadata from a label registry and avoid column
   * reshuffles between renders.
   */
  columns: Array<{
    id: string;
    title: string;
    accent?: string;
    mapping?: KanbanColumnMapping;
  }>;
}

export interface UseKanbanBoardResult {
  columns: KanbanColumnView[];
  issues: KanbanIssueView[];
  status: "idle" | "loading" | "ready" | "error";
  error: string | null;
  refresh: () => Promise<void>;
  moveCard: (event: KanbanMoveEvent) => Promise<void>;
  createIssue: (input: { title: string; body?: string; status: string }) => Promise<KanbanIssueView | null>;
  updateIssue: (issueId: string, patch: KanbanIssuePatch) => Promise<KanbanIssueView | null>;
}

export function useKanbanBoard(options: UseKanbanBoardOptions): UseKanbanBoardResult {
  const { projectId, columns: columnDefs } = options;
  const endpoint = options.endpoint ?? `/api/vibo/kanban/project/${projectId}`;
  const fetcher = options.fetcher ?? (typeof fetch !== "undefined" ? fetch : undefined);
  const [issues, setIssues] = useState<KanbanIssueView[]>([]);
  const [status, setStatus] = useState<UseKanbanBoardResult["status"]>("idle");
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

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
      const body = (await res.json()) as { ok: boolean; issues?: KanbanIssueView[]; message?: string };
      if (!body.ok || !body.issues) throw new Error(body.message ?? "kanban fetch failed");
      setIssues(body.issues);
      setStatus("ready");
    } catch (e) {
      if ((e as { name?: string }).name === "AbortError") return;
      setError(e instanceof Error ? e.message : String(e));
      setStatus("error");
    }
  }, [endpoint, fetcher]);

  useEffect(() => {
    void load();
    return () => abortRef.current?.abort();
  }, [load]);

  const moveCard = useCallback(
    async (event: KanbanMoveEvent) => {
      if (!fetcher) return;
      const prev = issues;
      // Optimistic: relabel status + reorder locally before server ACK.
      // We also optimistically flip github_state + merge the mapping
      // label so the card chip updates instantly; the server response
      // below is authoritative.
      setIssues((current) => {
        const next = current.map((it) => {
          if (it.id !== event.issueId) return it;
          const nextLabels = event.mapping?.label
            ? Array.from(new Set([...it.labels, event.mapping.label]))
            : it.labels;
          return {
            ...it,
            status: event.toStatus,
            column_position: event.newPosition,
            sync_status: "dirty_local",
            github_state: event.mapping?.githubState ?? it.github_state,
            labels: nextLabels,
          };
        });
        return next;
      });
      try {
        const res = await fetcher(`/api/vibo/kanban/card/move`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(event),
        });
        if (!res.ok) throw new Error(`move failed: ${res.status}`);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
        setIssues(prev);
      }
    },
    [fetcher, issues]
  );

  const createIssue = useCallback(
    async (input: { title: string; body?: string; status: string }): Promise<KanbanIssueView | null> => {
      if (!fetcher) return null;
      try {
        const res = await fetcher(`/api/vibo/kanban/project/${projectId}/issue`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(input),
        });
        if (!res.ok) throw new Error(`create failed: ${res.status}`);
        const body = (await res.json()) as { ok: boolean; issue?: KanbanIssueView; message?: string };
        if (!body.ok || !body.issue) throw new Error(body.message ?? "create failed");
        setIssues((current) => [...current, body.issue as KanbanIssueView]);
        return body.issue;
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
        return null;
      }
    },
    [fetcher, projectId]
  );

  const updateIssue = useCallback(
    async (
      issueId: string,
      patch: KanbanIssuePatch
    ): Promise<KanbanIssueView | null> => {
      if (!fetcher) return null;
      try {
        const res = await fetcher(
          `/api/vibo/kanban/project/${projectId}/issue/${issueId}`,
          {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(patch),
          }
        );
        if (!res.ok) throw new Error(`update failed: ${res.status}`);
        const body = (await res.json()) as {
          ok: boolean;
          issue?: KanbanIssueView;
          message?: string;
        };
        if (!body.ok || !body.issue) throw new Error(body.message ?? "update failed");
        const updated = body.issue;
        setIssues((current) =>
          current.map((it) => (it.id === issueId ? updated : it))
        );
        return updated;
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
        return null;
      }
    },
    [fetcher, projectId]
  );

  const columns = useMemo<KanbanColumnView[]>(() => {
    const grouped = new Map<string, KanbanIssueView[]>();
    for (const def of columnDefs) grouped.set(def.id, []);
    for (const issue of issues) {
      const key = issue.status;
      const bucket = grouped.get(key) ?? [];
      bucket.push(issue);
      grouped.set(key, bucket);
    }
    // Stable column list: seed from definitions, append any unknown
    // statuses lazily at the tail so we never lose data while keeping
    // the declared order stable between renders (requirement from AC 4).
    const seen = new Set(columnDefs.map((c) => c.id));
    const extras = Array.from(grouped.keys()).filter((k) => !seen.has(k)).sort();

    const list: KanbanColumnView[] = [];
    for (const def of columnDefs) {
      const bucket = grouped.get(def.id) ?? [];
      bucket.sort((a, b) => a.column_position - b.column_position || (a.id < b.id ? -1 : 1));
      list.push({
        id: def.id,
        title: def.title,
        accent: def.accent,
        mapping: def.mapping,
        issues: bucket,
      });
    }
    for (const key of extras) {
      const bucket = grouped.get(key) ?? [];
      bucket.sort((a, b) => a.column_position - b.column_position || (a.id < b.id ? -1 : 1));
      list.push({ id: key, title: key, issues: bucket });
    }
    return list;
  }, [columnDefs, issues]);

  return {
    columns,
    issues,
    status,
    error,
    refresh: load,
    moveCard,
    createIssue,
    updateIssue,
  };
}

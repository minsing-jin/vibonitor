"use client";

/**
 * Kanban page body — project-scoped board.
 *
 * Note: the PullPushToolbar used to live here, but moved to the
 * workspace header in T3 so both Kanban and Scope surfaces can
 * trigger pulls/pushes from the same control. This file now focuses
 * on rendering the board + status line only.
 */

import * as React from "react";
import {
  KanbanBoard,
  useKanbanBoard,
  type KanbanColumnMapping,
  type KanbanMoveEvent,
} from "@vibonitor/ui";

// Default columns map explicitly onto GitHub state + labels so the
// kanban position survives a push. See gap #5 — `open | in_progress |
// blocked | closed` are Vibonitor-local status strings; the remote
// only understands `open | closed`, so everything between lives as a
// label on an open issue.
const DEFAULT_COLUMNS: Array<{
  id: string;
  title: string;
  accent?: string;
  mapping: KanbanColumnMapping;
}> = [
  { id: "open", title: "Open", accent: "#22d3ee", mapping: { githubState: "open" } },
  {
    id: "in_progress",
    title: "In progress",
    accent: "#fbbf24",
    mapping: { githubState: "open", label: "in-progress" },
  },
  {
    id: "blocked",
    title: "Blocked",
    accent: "#f43f5e",
    mapping: { githubState: "open", label: "blocked" },
  },
  { id: "closed", title: "Closed", accent: "#64748b", mapping: { githubState: "closed" } },
];

export function KanbanPageClient({ projectId }: { projectId: string }) {
  const { columns, status, error, moveCard, createIssue, updateIssue } = useKanbanBoard({
    projectId,
    columns: DEFAULT_COLUMNS,
  });

  const handleMove = React.useCallback(
    (event: KanbanMoveEvent) => {
      void moveCard(event);
    },
    [moveCard]
  );

  const handleCreate = React.useCallback(
    async (input: { title: string; body: string; status: string }) => {
      await createIssue(input);
    },
    [createIssue]
  );

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between gap-4 border-b border-zinc-900 px-6 py-2 text-[11px] text-zinc-500">
        <span>
          {status === "loading"
            ? "Loading…"
            : status === "error"
              ? `Error: ${error}`
              : "Ready"}
        </span>
      </div>
      <div className="flex-1 overflow-hidden">
        <KanbanBoard
          columns={columns}
          onMove={handleMove}
          onCreate={handleCreate}
          onSaveCard={updateIssue}
          className="h-full"
        />
      </div>
    </div>
  );
}

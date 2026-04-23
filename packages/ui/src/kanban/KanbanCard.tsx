"use client";

/**
 * `<KanbanCard>` — compact draggable card used inside each column.
 *
 * The card is a dnd-kit sortable item. The detail view is rendered
 * separately by `<KanbanCardDetailPanel>`; clicking the card raises
 * `onOpen` so the host can drive a side-drawer.
 */

import * as React from "react";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";

import { cn } from "../lib/cn.js";
import type { KanbanIssueView } from "./types.js";

export interface KanbanCardProps {
  issue: KanbanIssueView;
  onOpen?: (issue: KanbanIssueView) => void;
}

export function KanbanCard({ issue, onOpen }: KanbanCardProps) {
  const sortable = useSortable({ id: issue.id, data: { type: "card", status: issue.status } });
  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(sortable.transform),
    transition: sortable.transition,
    opacity: sortable.isDragging ? 0.5 : 1,
  };

  const dirty = issue.sync_status === "dirty_local";
  return (
    <div
      ref={sortable.setNodeRef}
      style={style}
      className={cn(
        "group cursor-grab rounded-md border border-zinc-800 bg-zinc-950/70 p-3 shadow-sm",
        "hover:border-cyan-700/70 hover:bg-zinc-900/80"
      )}
      data-testid="kanban-card"
      data-issue-id={issue.id}
      {...sortable.attributes}
      {...sortable.listeners}
    >
      <div className="flex items-start justify-between gap-2">
        <button
          type="button"
          onClick={() => onOpen?.(issue)}
          onPointerDown={(e) => e.stopPropagation()}
          className="flex-1 text-left text-sm font-medium text-zinc-100 hover:text-cyan-200"
        >
          {issue.title}
        </button>
        {issue.github_issue_number ? (
          <span className="shrink-0 text-xs text-zinc-500">#{issue.github_issue_number}</span>
        ) : null}
      </div>
      {issue.labels.length > 0 ? (
        <div className="mt-2 flex flex-wrap gap-1">
          {issue.labels.slice(0, 4).map((label) => (
            <span
              key={label}
              className="rounded bg-zinc-800/70 px-1.5 py-0.5 text-[10px] text-zinc-300"
            >
              {label}
            </span>
          ))}
          {issue.labels.length > 4 ? (
            <span className="text-[10px] text-zinc-500">+{issue.labels.length - 4}</span>
          ) : null}
        </div>
      ) : null}
      <div className="mt-2 flex items-center gap-2 text-[10px] text-zinc-500">
        {issue.assignees.length > 0 ? (
          <span className="truncate">@{issue.assignees.slice(0, 2).join(", @")}</span>
        ) : null}
        {issue.comments_count > 0 ? <span>💬 {issue.comments_count}</span> : null}
        {issue.milestone ? <span className="truncate">🎯 {issue.milestone}</span> : null}
        {dirty ? <span className="ml-auto text-amber-400">● unsynced</span> : null}
      </div>
    </div>
  );
}

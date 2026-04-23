"use client";

/**
 * `<KanbanColumn>` — droppable vertical list for one kanban status.
 *
 * The column exposes both a droppable area (so empty columns accept
 * drops) and a SortableContext over its cards (so intra-column
 * reordering works through @dnd-kit/sortable).
 */

import * as React from "react";
import { SortableContext, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { useDroppable } from "@dnd-kit/core";

import { cn } from "../lib/cn.js";
import { KanbanCard } from "./KanbanCard.js";
import type { KanbanColumnView, KanbanIssueView } from "./types.js";

export interface KanbanColumnProps {
  column: KanbanColumnView;
  onOpenCard?: (issue: KanbanIssueView) => void;
  onCreateClick?: (columnId: string) => void;
}

export function KanbanColumn({ column, onOpenCard, onCreateClick }: KanbanColumnProps) {
  const droppable = useDroppable({ id: column.id, data: { type: "column" } });
  const cardIds = React.useMemo(() => column.issues.map((i) => i.id), [column.issues]);

  return (
    <div
      ref={droppable.setNodeRef}
      data-testid="kanban-column"
      data-column-id={column.id}
      className={cn(
        "flex h-full w-72 shrink-0 flex-col rounded-lg border border-zinc-800 bg-zinc-950/50",
        droppable.isOver ? "ring-1 ring-cyan-500/40" : null
      )}
    >
      <header className="flex items-center justify-between border-b border-zinc-800 px-3 py-2">
        <div className="flex items-center gap-2">
          {column.accent ? (
            <span
              aria-hidden
              className="h-2 w-2 rounded-full"
              style={{ backgroundColor: column.accent }}
            />
          ) : null}
          <h3 className="text-sm font-semibold text-zinc-200">{column.title}</h3>
          <span className="text-xs text-zinc-500">{column.issues.length}</span>
        </div>
        <button
          type="button"
          aria-label={`Create issue in ${column.title}`}
          onClick={() => onCreateClick?.(column.id)}
          className="rounded px-1.5 py-0.5 text-xs text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
        >
          +
        </button>
      </header>
      <SortableContext items={cardIds} strategy={verticalListSortingStrategy}>
        <div className="flex flex-1 flex-col gap-2 overflow-y-auto px-3 py-3">
          {column.issues.map((issue) => (
            <KanbanCard key={issue.id} issue={issue} onOpen={onOpenCard} />
          ))}
          {column.issues.length === 0 ? (
            <div className="rounded-md border border-dashed border-zinc-800 py-4 text-center text-xs text-zinc-600">
              Drop here
            </div>
          ) : null}
        </div>
      </SortableContext>
    </div>
  );
}

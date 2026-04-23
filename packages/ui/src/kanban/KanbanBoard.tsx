"use client";

/**
 * `<KanbanBoard>` — horizontally scrolling set of columns + cards.
 *
 * The board owns the dnd-kit context for cards (columns are nested
 * SortableContexts) and wires drop events back to the host through
 * `onMove`. Card detail + create modal are rendered inline so this is
 * a drop-in page component.
 */

import * as React from "react";
import {
  DndContext,
  PointerSensor,
  pointerWithin,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";

import { KanbanColumn } from "./KanbanColumn.js";
import { KanbanCardDetailPanel } from "./KanbanCardDetailPanel.js";
import { KanbanCreateIssueModal } from "./KanbanCreateIssueModal.js";
import type { KanbanIssuePatch } from "./hooks.js";
import type { KanbanColumnView, KanbanIssueView, KanbanMoveEvent } from "./types.js";

export interface KanbanBoardProps {
  columns: KanbanColumnView[];
  onMove: (event: KanbanMoveEvent) => void | Promise<void>;
  onCreate: (input: { title: string; body: string; status: string }) => void | Promise<void>;
  /**
   * Optional save handler — when provided, the card-detail panel
   * renders editable fields and flushes on Save. See gap #14.
   */
  onSaveCard?: (issueId: string, patch: KanbanIssuePatch) => Promise<unknown>;
  className?: string;
  testId?: string;
}

export function KanbanBoard(props: KanbanBoardProps) {
  const { columns, onMove, onCreate, onSaveCard, className, testId } = props;
  const [active, setActive] = React.useState<string | null>(null);
  const [selectedIssue, setSelectedIssue] = React.useState<KanbanIssueView | null>(null);
  const [createOpen, setCreateOpen] = React.useState(false);
  const [createStatus, setCreateStatus] = React.useState<string | undefined>(undefined);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } })
  );

  const handleDragStart = (event: DragStartEvent) => {
    setActive(String(event.active.id));
  };

  const handleDragEnd = (event: DragEndEvent) => {
    setActive(null);
    if (!event.over) return;
    const activeId = String(event.active.id);
    const overId = String(event.over.id);
    if (activeId === overId) return;

    const activeIssue = findIssue(columns, activeId);
    if (!activeIssue) return;

    // Drop onto a column => append at tail.
    const overColumn = columns.find((c) => c.id === overId);
    if (overColumn) {
      onMove({
        issueId: activeIssue.id,
        fromStatus: activeIssue.status,
        toStatus: overColumn.id,
        newPosition: overColumn.issues.length,
        mapping: overColumn.mapping,
      });
      return;
    }

    // Drop onto another card => insert at that card's index.
    const { column: overColumnOfCard, index: overIndex } = findCardLocation(columns, overId) ?? {};
    if (overColumnOfCard && typeof overIndex === "number") {
      onMove({
        issueId: activeIssue.id,
        fromStatus: activeIssue.status,
        toStatus: overColumnOfCard.id,
        newPosition: overIndex,
        mapping: overColumnOfCard.mapping,
      });
    }
  };

  const openCreate = (columnId?: string) => {
    setCreateStatus(columnId);
    setCreateOpen(true);
  };

  return (
    <div className={className} data-testid={testId ?? "kanban-board"}>
      <DndContext
        sensors={sensors}
        collisionDetection={pointerWithin}
        onDragStart={handleDragStart}
        onDragEnd={handleDragEnd}
      >
        <div className="flex h-full items-stretch gap-3 overflow-x-auto p-4">
          {columns.map((column) => (
            <KanbanColumn
              key={column.id}
              column={column}
              onOpenCard={(issue) => setSelectedIssue(issue)}
              onCreateClick={(statusId) => openCreate(statusId)}
            />
          ))}
          <div className="flex shrink-0 items-start pt-4">
            <button
              type="button"
              onClick={() => openCreate()}
              className="rounded-md border border-dashed border-zinc-700 px-3 py-2 text-sm text-zinc-400 hover:border-zinc-600 hover:text-zinc-200"
            >
              + New issue
            </button>
          </div>
        </div>
      </DndContext>
      <KanbanCardDetailPanel
        issue={
          selectedIssue
            ? findIssue(columns, selectedIssue.id) ?? selectedIssue
            : null
        }
        open={selectedIssue !== null}
        onClose={() => setSelectedIssue(null)}
        onSave={onSaveCard}
      />
      <KanbanCreateIssueModal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onSubmit={async (payload) => {
          await onCreate(payload);
        }}
        columns={columns.map((c) => ({ id: c.id, title: c.title }))}
        defaultStatus={createStatus}
      />
      {/* active drag handle currently unused — reserved for future drag overlay */}
      <span hidden data-active-drag-id={active ?? ""} />
    </div>
  );
}

function findIssue(columns: KanbanColumnView[], id: string): KanbanIssueView | null {
  for (const col of columns) {
    const match = col.issues.find((i) => i.id === id);
    if (match) return match;
  }
  return null;
}

function findCardLocation(
  columns: KanbanColumnView[],
  id: string
): { column: KanbanColumnView; index: number } | null {
  for (const col of columns) {
    const index = col.issues.findIndex((i) => i.id === id);
    if (index >= 0) return { column: col, index };
  }
  return null;
}

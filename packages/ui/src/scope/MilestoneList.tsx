"use client";

/**
 * `<MilestoneList>` — drag-reorder milestone list with status toggles.
 *
 * The list is stateless: it surfaces the current ordering + statuses
 * via callbacks and lets the parent hold the manifest truth. This
 * keeps the component equally usable on both the Next.js web host
 * (where the manifest is POSTed back through a route handler) and
 * the desktop shell (where the manifest is written via IPC).
 *
 * Drag mechanics mirror the sidebar tree: a single PointerSensor with
 * a 5px distance activation prevents accidental drags from click-to-
 * edit. The reorder is applied optimistically by the parent — the
 * component itself only emits `onReorder(nextOrderIds)`.
 */

import * as React from "react";
import {
  DndContext,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  useSortable,
  verticalListSortingStrategy,
  arrayMove,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";

import { cn } from "../lib/cn.js";
import type { MilestoneStatus, ScopeMilestone } from "./types.js";

export interface MilestoneListProps {
  milestones: ScopeMilestone[];
  /** Fired when a drag completes; payload is the new id ordering. */
  onReorder: (nextOrderIds: string[]) => void;
  /** Fired when a status chip is clicked. */
  onStatusChange: (id: string, nextStatus: MilestoneStatus) => void;
  /** Fired when the title text finishes editing (blur / enter). */
  onTitleChange: (id: string, nextTitle: string) => void;
  /** Fired when the due text finishes editing. */
  onDueChange: (id: string, nextDue: string) => void;
  /** Fired when the notes textarea finishes editing. */
  onNotesChange: (id: string, nextNotes: string) => void;
  /** Fired when the delete button is clicked. */
  onDelete: (id: string) => void;
  /** Fired when the `+ Add milestone` button is clicked. */
  onAdd: () => void;
  className?: string;
}

const STATUS_CYCLE: Record<MilestoneStatus, MilestoneStatus> = {
  todo: "doing",
  doing: "done",
  done: "todo",
};

const STATUS_LABEL: Record<MilestoneStatus, string> = {
  todo: "To do",
  doing: "Doing",
  done: "Done",
};

const STATUS_COLOR: Record<MilestoneStatus, string> = {
  todo: "bg-zinc-800 text-zinc-300",
  doing: "bg-amber-900/60 text-amber-200",
  done: "bg-emerald-900/60 text-emerald-200",
};

export function MilestoneList(props: MilestoneListProps) {
  const {
    milestones,
    onReorder,
    onStatusChange,
    onTitleChange,
    onDueChange,
    onNotesChange,
    onDelete,
    onAdd,
    className,
  } = props;

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } })
  );

  const ids = React.useMemo(() => milestones.map((m) => m.id), [milestones]);

  const handleDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const oldIndex = ids.indexOf(String(active.id));
    const newIndex = ids.indexOf(String(over.id));
    if (oldIndex < 0 || newIndex < 0) return;
    const next = arrayMove(ids, oldIndex, newIndex);
    onReorder(next);
  };

  return (
    <div className={cn("flex flex-col gap-2", className)} data-testid="milestone-list">
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        onDragEnd={handleDragEnd}
      >
        <SortableContext items={ids} strategy={verticalListSortingStrategy}>
          <ul className="flex flex-col gap-2">
            {milestones.map((milestone) => (
              <MilestoneRow
                key={milestone.id}
                milestone={milestone}
                onStatusChange={onStatusChange}
                onTitleChange={onTitleChange}
                onDueChange={onDueChange}
                onNotesChange={onNotesChange}
                onDelete={onDelete}
              />
            ))}
          </ul>
        </SortableContext>
      </DndContext>
      <button
        type="button"
        onClick={onAdd}
        className="self-start rounded-md border border-dashed border-zinc-700 px-3 py-2 text-xs text-zinc-400 hover:border-zinc-600 hover:text-zinc-200"
      >
        + Add milestone
      </button>
    </div>
  );
}

interface MilestoneRowProps {
  milestone: ScopeMilestone;
  onStatusChange: MilestoneListProps["onStatusChange"];
  onTitleChange: MilestoneListProps["onTitleChange"];
  onDueChange: MilestoneListProps["onDueChange"];
  onNotesChange: MilestoneListProps["onNotesChange"];
  onDelete: MilestoneListProps["onDelete"];
}

function MilestoneRow(props: MilestoneRowProps) {
  const { milestone, onStatusChange, onTitleChange, onDueChange, onNotesChange, onDelete } = props;
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: milestone.id,
  });
  const [expanded, setExpanded] = React.useState(false);

  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.6 : 1,
  };

  const nextStatus = STATUS_CYCLE[milestone.status];

  return (
    <li
      ref={setNodeRef}
      style={style}
      className="rounded-md border border-zinc-800 bg-zinc-950/60"
      data-testid="milestone-row"
      data-milestone-id={milestone.id}
    >
      <div className="flex items-center gap-2 px-3 py-2">
        <button
          type="button"
          {...attributes}
          {...listeners}
          aria-label="Drag to reorder milestone"
          className="cursor-grab rounded px-1 text-zinc-500 hover:text-zinc-300"
        >
          ::
        </button>
        <button
          type="button"
          onClick={() => onStatusChange(milestone.id, nextStatus)}
          className={cn(
            "rounded px-2 py-0.5 text-[10px] uppercase tracking-wide",
            STATUS_COLOR[milestone.status]
          )}
          title={`Click to mark as ${STATUS_LABEL[nextStatus]}`}
        >
          {STATUS_LABEL[milestone.status]}
        </button>
        <input
          defaultValue={milestone.title}
          onBlur={(e) => {
            const v = e.currentTarget.value.trim();
            if (v !== milestone.title) onTitleChange(milestone.id, v);
          }}
          className="flex-1 bg-transparent text-sm text-zinc-100 outline-none placeholder:text-zinc-600"
          placeholder="Milestone title"
        />
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="rounded px-2 text-[11px] text-zinc-400 hover:text-zinc-200"
          aria-expanded={expanded}
        >
          {expanded ? "−" : "+"}
        </button>
        <button
          type="button"
          onClick={() => onDelete(milestone.id)}
          className="rounded px-2 text-[11px] text-zinc-500 hover:text-red-300"
          aria-label="Delete milestone"
        >
          ✕
        </button>
      </div>
      {expanded ? (
        <div className="grid grid-cols-1 gap-2 border-t border-zinc-900 px-3 py-2 sm:grid-cols-[180px_1fr]">
          <label className="flex flex-col text-[11px] text-zinc-500">
            Due
            <input
              type="date"
              defaultValue={milestone.due ?? ""}
              onBlur={(e) => {
                const v = e.currentTarget.value;
                if (v !== (milestone.due ?? "")) onDueChange(milestone.id, v);
              }}
              className="mt-1 rounded border border-zinc-800 bg-zinc-950 px-2 py-1 text-xs text-zinc-200 outline-none"
            />
          </label>
          <label className="flex flex-col text-[11px] text-zinc-500">
            Notes
            <textarea
              defaultValue={milestone.notes ?? ""}
              onBlur={(e) => {
                const v = e.currentTarget.value;
                if (v !== (milestone.notes ?? "")) onNotesChange(milestone.id, v);
              }}
              className="mt-1 min-h-[80px] rounded border border-zinc-800 bg-zinc-950 px-2 py-1 text-xs text-zinc-200 outline-none"
              placeholder="Context, rationale, or sub-checklist…"
            />
          </label>
        </div>
      ) : null}
    </li>
  );
}

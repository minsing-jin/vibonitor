"use client";

/**
 * `<SidebarTree>` — Notion-style collapsible hierarchical sidebar.
 *
 * Scales to ~50k nodes via TanStack Virtual row windowing. Drag-reorder
 * is powered by @dnd-kit with a flat SortableContext over the visible
 * rows; drop semantics are delegated to the caller so we never move
 * files without consent.
 *
 * Design notes:
 *   - The component is *presentation* with injected data + callbacks.
 *     Data ownership lives in `useTreeNodes()` (see `hooks.ts`).
 *   - Drag-over visuals are minimal — we show a 2px cyan band at the
 *     top of the row under the cursor so the user gets a clear drop
 *     target without pulling in a heavy drag preview.
 *   - The component filters out rows whose ancestors are collapsed
 *     before passing them to the virtualizer, so the window size equals
 *     the number of visible rows. Collapsed subtrees still retain their
 *     expanded state so users can fold/unfold without losing context.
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
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useVirtualizer } from "@tanstack/react-virtual";

import { cn } from "../lib/cn.js";
import { flattenTree, siblingIds } from "./flatten.js";
import type {
  FlatSidebarRow,
  SidebarMoveEvent,
  SidebarNode,
} from "./types.js";

const ROW_HEIGHT = 28; // compact Notion-style row height in px
const INDENT_PX = 14;

export interface NewProjectInput {
  title: string;
  owner: string;
  repo: string;
}

export interface SidebarTreeProps {
  nodes: SidebarNode[];
  /**
   * Called when a user completes a drag. The host is responsible for
   * deciding whether to update SQLite only (project/folder/daily_note)
   * or issue a filesystem move (file on desktop) + emit a toast (file
   * on web).
   */
  onMove?: (event: SidebarMoveEvent) => void;
  /**
   * Fires whenever the user clicks a leaf node (a row that cannot
   * expand). Hosts can use this to navigate to the kanban board for a
   * project node, or to open a file in the editor.
   */
  onActivate?: (node: SidebarNode) => void;
  /**
   * Fires on right-click / contextmenu. The host decides what to show —
   * for project nodes this is typically a "Open terminal" action.
   */
  onContextMenu?: (
    node: SidebarNode,
    event: React.MouseEvent<HTMLElement>
  ) => void;
  /**
   * Fires when the empty-state "New project" CTA collects a title +
   * github owner/repo. The host POSTs to `/api/vibo/tree` and reloads.
   *
   * Passing `onCreateProject` activates the built-in empty-state form;
   * otherwise the tree falls back to a static "Workspace is empty"
   * placeholder (preserved for hosts that drive the create flow
   * elsewhere — e.g. a command palette).
   */
  onCreateProject?: (input: NewProjectInput) => Promise<void> | void;
  /** Current selection highlight. */
  selectedId?: string | null;
  /** Optional className applied to the scroll container. */
  className?: string;
  /** Accessibility label for the scroll container. */
  ariaLabel?: string;
  /** Test identifier for Playwright. */
  testId?: string;
}

/**
 * Tiny inline form used by the sidebar's empty-state. Extracted so
 * it can be tested in isolation and re-used by a future "Create
 * project" command-palette entry without duplicating state logic.
 */
export function NewProjectButton(props: {
  onSubmit: (input: NewProjectInput) => Promise<void> | void;
}) {
  const [open, setOpen] = React.useState(false);
  const [title, setTitle] = React.useState("");
  const [owner, setOwner] = React.useState("");
  const [repo, setRepo] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const reset = () => {
    setTitle("");
    setOwner("");
    setRepo("");
    setError(null);
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) {
      setError("Title is required");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await props.onSubmit({
        title: title.trim(),
        owner: owner.trim(),
        repo: repo.trim(),
      });
      reset();
      setOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  if (!open) {
    return (
      <div
        className="px-6 py-4 text-xs text-zinc-500"
        data-testid="sidebar-empty-state"
      >
        <p className="mb-2">Workspace is empty.</p>
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="rounded border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs text-zinc-100 hover:bg-zinc-800"
          data-testid="sidebar-new-project-cta"
        >
          New project
        </button>
      </div>
    );
  }

  return (
    <form
      onSubmit={submit}
      className="mx-3 my-3 flex flex-col gap-2 rounded border border-zinc-800 bg-zinc-950/80 p-3 text-[11px] text-zinc-300"
      data-testid="sidebar-new-project-form"
    >
      <p className="text-[11px] uppercase tracking-[0.18em] text-zinc-500">
        New project
      </p>
      <label className="flex flex-col gap-1">
        <span className="text-zinc-400">Title</span>
        <input
          autoFocus
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          className="rounded border border-zinc-800 bg-zinc-900 px-2 py-1 text-xs text-zinc-100 outline-none focus:border-cyan-500"
          placeholder="Vibonitor"
          required
        />
      </label>
      <label className="flex flex-col gap-1">
        <span className="text-zinc-400">Owner (optional)</span>
        <input
          value={owner}
          onChange={(e) => setOwner(e.target.value)}
          className="rounded border border-zinc-800 bg-zinc-900 px-2 py-1 text-xs text-zinc-100 outline-none focus:border-cyan-500"
          placeholder="your-github-id"
        />
      </label>
      <label className="flex flex-col gap-1">
        <span className="text-zinc-400">Repo (optional)</span>
        <input
          value={repo}
          onChange={(e) => setRepo(e.target.value)}
          className="rounded border border-zinc-800 bg-zinc-900 px-2 py-1 text-xs text-zinc-100 outline-none focus:border-cyan-500"
          placeholder="vibonitor"
        />
      </label>
      {error ? <p className="text-red-400">{error}</p> : null}
      <div className="flex gap-2">
        <button
          type="submit"
          disabled={busy || !title.trim()}
          className="rounded bg-cyan-600 px-3 py-1 text-xs font-medium text-white hover:bg-cyan-500 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {busy ? "Creating…" : "Create"}
        </button>
        <button
          type="button"
          onClick={() => {
            reset();
            setOpen(false);
          }}
          className="rounded border border-zinc-800 px-3 py-1 text-xs text-zinc-300 hover:bg-zinc-900"
        >
          Cancel
        </button>
      </div>
    </form>
  );
}

function NodeTypeIcon({ kind, expanded }: { kind: string; expanded: boolean }) {
  if (kind === "folder") {
    return expanded ? (
      <svg aria-hidden className="h-3.5 w-3.5 shrink-0 text-amber-400" viewBox="0 0 16 16" fill="currentColor">
        <path d="M2 5a2 2 0 012-2h2.586A1 1 0 017.293 3.707L8 4.414A1 1 0 008.707 4.707H12a2 2 0 012 2v.5H2V5z" />
        <path d="M2 8.5h12v4a2 2 0 01-2 2H4a2 2 0 01-2-2v-4z" />
      </svg>
    ) : (
      <svg aria-hidden className="h-3.5 w-3.5 shrink-0 text-amber-400" viewBox="0 0 16 16" fill="currentColor">
        <path d="M2 5a2 2 0 012-2h2.586A1 1 0 017.293 3.707L8 4.414A1 1 0 008.707 4.707H12a2 2 0 012 2v5a2 2 0 01-2 2H4a2 2 0 01-2-2V5z" />
      </svg>
    );
  }
  if (kind === "project") {
    return (
      <svg aria-hidden className="h-3.5 w-3.5 shrink-0 text-cyan-400" viewBox="0 0 16 16" fill="currentColor">
        <path d="M8 2l4.5 5.5L8 13 3.5 7.5z" />
      </svg>
    );
  }
  if (kind === "daily_note") {
    return (
      <svg aria-hidden className="h-3.5 w-3.5 shrink-0 text-violet-400" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
        <rect x="2" y="3" width="12" height="11" rx="1.5" />
        <path d="M5 1v4M11 1v4M2 7h12" />
      </svg>
    );
  }
  return (
    <svg aria-hidden className="h-3.5 w-3.5 shrink-0 text-zinc-400" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
      <path d="M3 2h7l3 3v9a1 1 0 01-1 1H3a1 1 0 01-1-1V3a1 1 0 011-1z" />
      <path d="M10 2v3h3" />
    </svg>
  );
}

interface SidebarRowProps {
  row: FlatSidebarRow;
  selected: boolean;
  focusedId: string | null;
  onToggle: (id: string) => void;
  onFocusRow: (id: string) => void;
  registerRowElement: (id: string, node: HTMLDivElement | null) => void;
  onActivate?: (node: SidebarNode) => void;
  onContextMenu?: (
    node: SidebarNode,
    event: React.MouseEvent<HTMLElement>
  ) => void;
}

function SidebarRow(props: SidebarRowProps) {
  const {
    row,
    selected,
    focusedId,
    onToggle,
    onFocusRow,
    registerRowElement,
    onActivate,
    onContextMenu,
  } = props;
  const sortable = useSortable({ id: row.node.id });
  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(sortable.transform),
    transition: sortable.transition,
    paddingLeft: row.depth * INDENT_PX + 8,
    height: ROW_HEIGHT,
    // The sortable transform drives animation during drag; we still
    // absolutely position rows via virtualizer so we only apply
    // translate on the Y axis. Strip X to keep vertical lists tidy.
    willChange: "transform",
  };

  const expandable = row.childCount > 0;

  return (
    <div
      ref={(node) => {
        sortable.setNodeRef(node);
        registerRowElement(row.node.id, node);
      }}
      style={style}
      data-testid="sidebar-row"
      data-kind={row.node.kind}
      data-node-id={row.node.id}
      data-depth={row.depth}
      onContextMenu={(e) => {
        if (!onContextMenu) return;
        e.preventDefault();
        onContextMenu(row.node, e);
      }}
      onFocus={() => onFocusRow(row.node.id)}
      className={cn(
        "group relative flex items-center gap-1 rounded-sm pr-2 text-sm focus:outline-none",
        "hover:bg-zinc-800/50",
        selected ? "bg-cyan-900/30 text-cyan-100" : "text-zinc-200",
        row.node.id === focusedId ? "ring-1 ring-cyan-500/60" : null,
        sortable.isDragging ? "opacity-60" : null
      )}
      {...sortable.attributes}
      {...sortable.listeners}
      tabIndex={0}
    >
      {Array.from({ length: row.depth }).map((_, i) => (
        <span
          key={i}
          aria-hidden
          className="pointer-events-none absolute top-0 bottom-0 w-px bg-zinc-800"
          style={{ left: i * INDENT_PX + 8 + INDENT_PX / 2 }}
        />
      ))}
      {expandable ? (
        <button
          type="button"
          aria-label={`${row.expanded ? "Collapse" : "Expand"} ${row.node.title}`}
          data-testid="sidebar-toggle"
          data-expanded={row.expanded}
          className="flex h-5 w-5 shrink-0 items-center justify-center text-zinc-500 hover:text-zinc-200"
          onClick={(e) => {
            e.stopPropagation();
            onToggle(row.node.id);
          }}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <svg
            aria-hidden
            className={cn(
              "h-3.5 w-3.5 shrink-0 transition-transform duration-150 ease-in-out",
              row.expanded ? "rotate-90" : "rotate-0"
            )}
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M6 4l4 4-4 4" />
          </svg>
        </button>
      ) : (
        <span className="w-5 shrink-0" aria-hidden />
      )}
      <NodeTypeIcon kind={row.node.kind} expanded={row.expanded} />
      <button
        type="button"
        onClick={() => onActivate?.(row.node)}
        onPointerDown={(e) => e.stopPropagation()}
        className="flex-1 truncate text-left"
        title={row.node.path}
      >
        {row.node.title}
      </button>
      {row.childCount > 0 ? (
        <span className="shrink-0 text-[10px] text-zinc-600 group-hover:text-zinc-400">
          {row.childCount}
        </span>
      ) : null}
    </div>
  );
}

export function SidebarTree(props: SidebarTreeProps) {
  const {
    nodes,
    onMove,
    onActivate,
    onContextMenu,
    onCreateProject,
    selectedId,
    className,
    ariaLabel,
    testId,
  } = props;
  const [expanded, setExpanded] = React.useState<Set<string>>(() => new Set());
  const [focusedId, setFocusedId] = React.useState<string | null>(null);
  const scrollRef = React.useRef<HTMLDivElement | null>(null);
  const rowElementsRef = React.useRef<Map<string, HTMLDivElement>>(new Map());

  const toggle = React.useCallback((id: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  // Roots open by default so the tree is not an empty screen on first
  // load. Folder/project children remain collapsed — this matches the
  // Notion default and keeps the initial virtual window small.
  React.useEffect(() => {
    const rootIds = nodes.filter((n) => n.parent_id === null).map((n) => n.id);
    if (rootIds.length === 0) return;
    setExpanded((prev) => {
      let changed = false;
      const next = new Set(prev);
      for (const id of rootIds) {
        if (!next.has(id)) {
          next.add(id);
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [nodes]);

  const rows = React.useMemo(() => flattenTree(nodes, expanded), [nodes, expanded]);
  const visibleRows = React.useMemo(() => rows.filter((r) => r.visible), [rows]);
  const visibleIds = React.useMemo(() => visibleRows.map((r) => r.node.id), [visibleRows]);

  const registerRowElement = React.useCallback(
    (id: string, node: HTMLDivElement | null) => {
      if (node) {
        rowElementsRef.current.set(id, node);
        return;
      }
      rowElementsRef.current.delete(id);
    },
    []
  );

  const virtualizer = useVirtualizer({
    count: visibleRows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 12,
    getItemKey: (index) => visibleRows[index]?.node.id ?? index,
  });

  const sensors = useSensors(
    useSensor(PointerSensor, {
      // Require a small drag distance so clicks on expand/row buttons
      // don't accidentally trigger a sortable move.
      activationConstraint: { distance: 4 },
    })
  );

  React.useEffect(() => {
    if (!focusedId) return;
    const index = visibleRows.findIndex((row) => row.node.id === focusedId);
    if (index < 0) return;
    virtualizer.scrollToIndex(index, { align: "auto" });
    const frame = window.requestAnimationFrame(() => {
      rowElementsRef.current.get(focusedId)?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [focusedId, visibleRows, virtualizer]);

  const handleDragEnd = React.useCallback(
    (event: DragEndEvent) => {
      if (!event.over) return;
      const sourceId = String(event.active.id);
      const overId = String(event.over.id);
      if (sourceId === overId) return;
      const source = nodes.find((n) => n.id === sourceId);
      const target = nodes.find((n) => n.id === overId);
      if (!source || !target) return;

      // Drop onto a target reparents the source to the target's parent
      // and inserts it at the target's current position. Reparenting
      // *onto* the target (to make it a child) is a future improvement
      // gated on a hold-timeout — keep this MVP to in-list reorder
      // within the same parent or to a sibling parent.
      const newParentId = target.parent_id;
      const siblings = siblingIds(nodes, newParentId).filter((id) => id !== sourceId);
      const targetIndex = siblings.indexOf(target.id);
      const newPosition = targetIndex < 0 ? siblings.length : targetIndex;

      const isCrossParent = source.parent_id !== newParentId;
      const nextSiblingOrder = [...siblings];
      nextSiblingOrder.splice(newPosition, 0, sourceId);

      const payload: SidebarMoveEvent = {
        kind: isCrossParent ? "move" : "reorder",
        source,
        newParentId,
        newPosition,
        siblingOrder: nextSiblingOrder,
      };
      onMove?.(payload);
    },
    [nodes, onMove]
  );

  const handleKeyDown = React.useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      const interactiveTarget =
        event.target instanceof HTMLElement &&
        event.target.closest("button, input, textarea, select, a[href]") !== null;
      if (interactiveTarget) return;

      const key = event.key;
      if (
        key !== "ArrowDown" &&
        key !== "ArrowUp" &&
        key !== "ArrowRight" &&
        key !== "ArrowLeft" &&
        key !== "Enter" &&
        key !== " "
      ) {
        return;
      }

      const selectedIndex = selectedId
        ? visibleRows.findIndex((row) => row.node.id === selectedId)
        : -1;
      const focusedIndex = focusedId
        ? visibleRows.findIndex((row) => row.node.id === focusedId)
        : -1;
      const currentIndex =
        focusedIndex >= 0
          ? focusedIndex
          : selectedIndex >= 0
            ? selectedIndex
            : visibleRows.length > 0
              ? 0
              : -1;

      if (key === "ArrowDown") {
        event.preventDefault();
        if (currentIndex < 0) return;
        const nextIndex = Math.min(currentIndex + 1, visibleRows.length - 1);
        setFocusedId(visibleRows[nextIndex]?.node.id ?? null);
        return;
      }

      if (key === "ArrowUp") {
        event.preventDefault();
        if (currentIndex < 0) return;
        const nextIndex = Math.max(currentIndex - 1, 0);
        setFocusedId(visibleRows[nextIndex]?.node.id ?? null);
        return;
      }

      const currentRow = currentIndex >= 0 ? visibleRows[currentIndex] : null;
      if (!currentRow) return;

      if (key === "ArrowRight") {
        event.preventDefault();
        if (currentRow.childCount === 0) return;
        if (!currentRow.expanded) {
          toggle(currentRow.node.id);
          return;
        }
        const nextRow = visibleRows[currentIndex + 1];
        if (nextRow && nextRow.depth > currentRow.depth) {
          setFocusedId(nextRow.node.id);
        }
        return;
      }

      if (key === "ArrowLeft") {
        event.preventDefault();
        if (currentRow.expanded) {
          toggle(currentRow.node.id);
          return;
        }
        const parentDepth = currentRow.depth - 1;
        if (parentDepth < 0) return;
        for (let index = currentIndex - 1; index >= 0; index -= 1) {
          const candidate = visibleRows[index];
          if (candidate && candidate.depth === parentDepth) {
            setFocusedId(candidate.node.id);
            return;
          }
        }
        return;
      }

      if (key === " ") {
        event.preventDefault();
      }

      onActivate?.(currentRow.node);
    },
    [focusedId, onActivate, selectedId, toggle, visibleRows]
  );

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      onDragEnd={handleDragEnd}
    >
      <SortableContext items={visibleIds} strategy={verticalListSortingStrategy}>
        <div
          ref={scrollRef}
          className={cn(
            "h-full w-full overflow-auto py-2",
            "scrollbar-thin scrollbar-thumb-zinc-800",
            className
          )}
          data-testid={testId ?? "sidebar-tree"}
          aria-label={ariaLabel ?? "Workspace tree"}
          role="tree"
          onKeyDown={handleKeyDown}
        >
          <div
            style={{ height: virtualizer.getTotalSize(), position: "relative", width: "100%" }}
          >
            {virtualizer.getVirtualItems().map((virtualRow) => {
              const row = visibleRows[virtualRow.index];
              if (!row) return null;
              return (
                <div
                  key={row.node.id}
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    right: 0,
                    transform: `translateY(${virtualRow.start}px)`,
                  }}
                  role="treeitem"
                  aria-level={row.depth + 1}
                  aria-expanded={row.childCount > 0 ? row.expanded : undefined}
                  data-expanded={row.childCount > 0 ? String(row.expanded) : undefined}
                >
                  <SidebarRow
                    row={row}
                    selected={row.node.id === selectedId}
                    focusedId={focusedId}
                    onToggle={toggle}
                    onFocusRow={setFocusedId}
                    registerRowElement={registerRowElement}
                    onActivate={onActivate}
                    onContextMenu={onContextMenu}
                  />
                </div>
              );
            })}
          </div>
          {visibleRows.length === 0 ? (
            onCreateProject ? (
              <NewProjectButton onSubmit={onCreateProject} />
            ) : (
              <div className="px-6 py-4 text-xs text-zinc-500">
                Workspace is empty. Create a project to get started.
              </div>
            )
          ) : null}
        </div>
      </SortableContext>
    </DndContext>
  );
}

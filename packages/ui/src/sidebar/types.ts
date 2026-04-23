/**
 * Shared sidebar types.
 *
 * These shapes are the contract between the SQLite-backed route handler
 * (`/api/vibo/tree`) and the in-browser `<SidebarTree>` component. They
 * intentionally mirror the `tree_nodes` row layout defined by
 * migration 0002 so round-tripping through JSON is free of coercion.
 */

/** Open-ended node kind. Drag semantics are resolved from this value. */
export type SidebarNodeKind = "folder" | "project" | "file" | "daily_note" | string;

/**
 * Serialized tree node as delivered by the API. Matches `TreeNode` in
 * `@vibonitor/db` but deliberately re-declared here so this package
 * stays consumable without a workspace import (the shared UI bundle
 * targets both web and desktop renderers).
 */
export interface SidebarNode {
  id: string;
  parent_id: string | null;
  kind: SidebarNodeKind;
  title: string;
  path: string;
  position: number;
  created_at: string;
  updated_at: string;
}

/** Materialized row consumed by the virtual list after flattening. */
export interface FlatSidebarRow {
  node: SidebarNode;
  depth: number;
  /** Total descendant count (used by the expander affordance). */
  childCount: number;
  /** Whether this row is currently expanded. */
  expanded: boolean;
  /** Whether the row is currently visible (all ancestors expanded). */
  visible: boolean;
}

/** Optimistic patch applied locally before the server ACKs a move. */
export interface SidebarMovePatch {
  id: string;
  newParentId: string | null;
  newPosition: number;
}

/**
 * Payload emitted by `<SidebarTree>` when a user drops a node.
 *
 * The host decides how to persist the move:
 *   - `project` / `folder` / `daily_note` nodes update only the SQLite
 *     projection (no FS move).
 *   - `file` nodes need a real filesystem rename — on desktop this is
 *     routed through IPC; on web the host must surface a toast.
 */
export interface SidebarMoveEvent {
  kind: "reorder" | "move";
  source: SidebarNode;
  newParentId: string | null;
  newPosition: number;
  /**
   * Sibling ordering for the full target parent after the drop.
   * Callers can use this to write `position` values for every sibling
   * in one transaction if they prefer atomic renumbering.
   */
  siblingOrder: string[];
}

export interface SidebarTreeState {
  nodes: SidebarNode[];
  expandedIds: ReadonlySet<string>;
}

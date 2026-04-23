/**
 * Tree flattening utilities.
 *
 * The sidebar stores nodes as a rooted tree in SQLite but the UI needs
 * a flat, position-ordered list so TanStack Virtual can windowing it.
 * These helpers keep the flattening pure + memo-friendly so the
 * `<SidebarTree>` component can recompute on every expand/collapse
 * without allocating on the hot path.
 */

import type { FlatSidebarRow, SidebarNode } from "./types.js";

interface NodeGroup {
  children: SidebarNode[];
  total: number; // cached for `childCount`
}

function groupByParent(nodes: readonly SidebarNode[]): Map<string | null, NodeGroup> {
  const groups = new Map<string | null, NodeGroup>();
  for (const node of nodes) {
    const key = node.parent_id;
    const group = groups.get(key);
    if (group) {
      group.children.push(node);
      group.total += 1;
    } else {
      groups.set(key, { children: [node], total: 1 });
    }
  }
  for (const group of groups.values()) {
    // Stable ordering: position first, id as tiebreaker (matches repo SQL).
    group.children.sort((a, b) => {
      if (a.position !== b.position) return a.position - b.position;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
  }
  return groups;
}

/**
 * Produce a depth-first, position-ordered flat list from a node set.
 *
 * `expandedIds` contains node ids whose children should be visible;
 * roots are always visible. Rows whose ancestors are collapsed are
 * still emitted with `visible: false` so the host can, e.g., render a
 * count badge, but the component filters them before handing the array
 * to TanStack Virtual.
 */
export function flattenTree(
  nodes: readonly SidebarNode[],
  expandedIds: ReadonlySet<string>
): FlatSidebarRow[] {
  const groups = groupByParent(nodes);
  const rows: FlatSidebarRow[] = [];

  const walk = (parentId: string | null, depth: number, ancestorsVisible: boolean) => {
    const group = groups.get(parentId);
    if (!group) return;
    for (const node of group.children) {
      const expanded = expandedIds.has(node.id);
      const childGroup = groups.get(node.id);
      const childCount = childGroup?.total ?? 0;
      rows.push({
        node,
        depth,
        childCount,
        expanded,
        visible: ancestorsVisible,
      });
      if (childCount > 0) {
        walk(node.id, depth + 1, ancestorsVisible && expanded);
      }
    }
  };

  walk(null, 0, true);
  return rows;
}

/** Extract siblings of a node — including the node itself. */
export function siblingIds(
  nodes: readonly SidebarNode[],
  parentId: string | null
): string[] {
  const groups = groupByParent(nodes);
  return (groups.get(parentId)?.children ?? []).map((n) => n.id);
}

/**
 * Return the descendants of one node (used to prevent dropping a node
 * into its own subtree). Includes the starting node.
 */
export function collectSubtree(
  nodes: readonly SidebarNode[],
  rootId: string
): Set<string> {
  const groups = groupByParent(nodes);
  const out = new Set<string>();
  const stack = [rootId];
  while (stack.length) {
    const id = stack.pop() as string;
    if (out.has(id)) continue;
    out.add(id);
    const group = groups.get(id);
    if (!group) continue;
    for (const child of group.children) {
      stack.push(child.id);
    }
  }
  return out;
}

/**
 * Apply a local move optimistically. Used by the UI hook before the
 * server ACK arrives. Deliberately pure — returns a new array so
 * React's identity-based rerender triggers.
 */
export function applyMove(
  nodes: readonly SidebarNode[],
  id: string,
  newParentId: string | null,
  newPosition: number,
  now: string
): SidebarNode[] {
  const moved = nodes.find((n) => n.id === id);
  if (!moved) return nodes.slice();

  const remaining = nodes.filter((n) => n.id !== id);
  const siblings = remaining
    .filter((n) => n.parent_id === newParentId)
    .sort((a, b) => a.position - b.position || (a.id < b.id ? -1 : 1));

  const inserted: SidebarNode[] = [];
  const clampedPosition = Math.min(Math.max(newPosition, 0), siblings.length);
  for (let i = 0; i < siblings.length; i++) {
    if (i === clampedPosition) {
      inserted.push({ ...moved, parent_id: newParentId, position: i, updated_at: now });
    }
    inserted.push({ ...siblings[i], position: inserted.length });
  }
  if (inserted.length === siblings.length) {
    inserted.push({ ...moved, parent_id: newParentId, position: inserted.length, updated_at: now });
  }

  const others = remaining.filter((n) => n.parent_id !== newParentId);
  return [...others, ...inserted];
}

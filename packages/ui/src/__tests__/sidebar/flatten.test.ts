/**
 * Unit tests for sidebar tree flattening utilities.
 * These run in Node (no DOM) — pure functional tests only.
 */
import { flattenTree, applyMove, siblingIds, collectSubtree } from "../../sidebar/flatten.js";
import type { SidebarNode } from "../../sidebar/types.js";

function makeNode(
  id: string,
  parent_id: string | null = null,
  position = 0
): SidebarNode {
  return {
    id,
    parent_id,
    kind: "folder",
    title: id,
    path: `/${id}`,
    position,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  };
}

describe("flattenTree", () => {
  const nodes = [
    makeNode("root", null, 0),
    makeNode("child1", "root", 0),
    makeNode("child2", "root", 1),
    makeNode("grandchild", "child1", 0),
  ];

  it("emits root as visible with depth 0", () => {
    const rows = flattenTree(nodes, new Set());
    const root = rows.find((r) => r.node.id === "root");
    expect(root).toBeDefined();
    expect(root!.depth).toBe(0);
    expect(root!.visible).toBe(true);
  });

  it("marks children as invisible when parent is not expanded", () => {
    const rows = flattenTree(nodes, new Set());
    const child1 = rows.find((r) => r.node.id === "child1");
    expect(child1!.visible).toBe(false);
  });

  it("marks children as visible when parent is expanded", () => {
    const rows = flattenTree(nodes, new Set(["root"]));
    const child1 = rows.find((r) => r.node.id === "child1");
    expect(child1!.visible).toBe(true);
  });

  it("does not make grandchildren visible if only root is expanded", () => {
    const rows = flattenTree(nodes, new Set(["root"]));
    const grandchild = rows.find((r) => r.node.id === "grandchild");
    expect(grandchild!.visible).toBe(false);
  });

  it("makes grandchildren visible when root and child1 are expanded", () => {
    const rows = flattenTree(nodes, new Set(["root", "child1"]));
    const grandchild = rows.find((r) => r.node.id === "grandchild");
    expect(grandchild!.visible).toBe(true);
    expect(grandchild!.depth).toBe(2);
  });

  it("sets childCount correctly", () => {
    const rows = flattenTree(nodes, new Set());
    const root = rows.find((r) => r.node.id === "root")!;
    const child1 = rows.find((r) => r.node.id === "child1")!;
    const child2 = rows.find((r) => r.node.id === "child2")!;
    expect(root.childCount).toBe(2);
    expect(child1.childCount).toBe(1);
    expect(child2.childCount).toBe(0);
  });

  it("sets expanded correctly when id is in expandedIds", () => {
    const rows = flattenTree(nodes, new Set(["root"]));
    const root = rows.find((r) => r.node.id === "root")!;
    expect(root.expanded).toBe(true);
    const child1 = rows.find((r) => r.node.id === "child1")!;
    expect(child1.expanded).toBe(false);
  });
});

describe("siblingIds", () => {
  const nodes = [
    makeNode("root", null, 0),
    makeNode("a", "root", 0),
    makeNode("b", "root", 1),
  ];

  it("returns ordered sibling ids including the node itself", () => {
    expect(siblingIds(nodes, "root")).toEqual(["a", "b"]);
  });

  it("returns root ids when parentId is null", () => {
    expect(siblingIds(nodes, null)).toEqual(["root"]);
  });
});

describe("collectSubtree", () => {
  const nodes = [
    makeNode("root", null, 0),
    makeNode("a", "root", 0),
    makeNode("b", "a", 0),
  ];

  it("includes root and all descendants", () => {
    const result = collectSubtree(nodes, "root");
    expect(result.has("root")).toBe(true);
    expect(result.has("a")).toBe(true);
    expect(result.has("b")).toBe(true);
  });

  it("is bounded to subtree — does not include unrelated nodes", () => {
    const result = collectSubtree(nodes, "a");
    expect(result.has("root")).toBe(false);
    expect(result.has("a")).toBe(true);
    expect(result.has("b")).toBe(true);
  });
});

describe("applyMove", () => {
  const nodes = [
    makeNode("root", null, 0),
    makeNode("a", "root", 0),
    makeNode("b", "root", 1),
    makeNode("c", "root", 2),
  ];
  const now = "2026-04-22T00:00:00Z";

  it("reorders siblings without changing parent", () => {
    const result = applyMove(nodes, "a", "root", 2, now);
    const siblings = result
      .filter((n) => n.parent_id === "root")
      .sort((x, y) => x.position - y.position);
    expect(siblings.map((n) => n.id)).toEqual(["b", "c", "a"]);
  });

  it("reparents a node to a new parent", () => {
    const withGrandchild = [...nodes, makeNode("d", "a", 0)];
    const result = applyMove(withGrandchild, "d", "root", 0, now);
    const dNode = result.find((n) => n.id === "d");
    expect(dNode!.parent_id).toBe("root");
  });
});

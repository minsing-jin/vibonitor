/**
 * GET /api/vibo/kanban/project/[id]
 *
 * Load every kanban issue for the project identified by `[id]`.
 * `[id]` refers to the project's `tree_nodes.id` — the repository
 * layer links issues to projects via `kanban_issues.tree_node_id`.
 */

import { NextResponse } from "next/server";
import { getRepositoryRegistry } from "../../../../../../lib/db/registry";

export const runtime = "nodejs";

interface RouteParams {
  params: Promise<{ id: string }>;
}

export async function GET(_: Request, { params }: RouteParams) {
  try {
    const { id } = await params;
    if (!id) {
      return NextResponse.json(
        { ok: false, message: "project id required" },
        { status: 400 }
      );
    }
    const registry = await getRepositoryRegistry();
    const issues = await registry.kanbanIssues.listByTreeNode(id);
    return NextResponse.json({ ok: true, issues });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ ok: false, message, issues: [] }, { status: 500 });
  }
}

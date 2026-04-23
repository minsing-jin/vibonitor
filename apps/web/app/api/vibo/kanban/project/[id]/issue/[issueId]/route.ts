/**
 * PATCH /api/vibo/kanban/project/[id]/issue/[issueId]
 *
 * Update one `kanban_issues` row from the card-detail panel. Accepts a
 * partial patch `{ title?, body?, labels?, milestone?, assignees?, status? }`
 * and flips the corresponding `sync_state` row to `dirty_local` on any
 * successful change so the push path (AC 6) picks it up.
 *
 * Gap #14: the detail panel previously advertised editability but had
 * no write-back path. This endpoint closes that loop.
 */

import { NextResponse } from "next/server";
import { getRepositoryRegistry } from "../../../../../../../../lib/db/registry";

export const runtime = "nodejs";

interface PatchBody {
  title?: unknown;
  body?: unknown;
  labels?: unknown;
  milestone?: unknown;
  assignees?: unknown;
  status?: unknown;
}

interface RouteParams {
  params: Promise<{ id: string; issueId: string }>;
}

function asStringArray(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item === "string" && item.trim().length > 0) {
      out.push(item.trim());
    }
  }
  return out;
}

export async function PATCH(req: Request, { params }: RouteParams) {
  const { id: projectId, issueId } = await params;
  if (!projectId || !issueId) {
    return NextResponse.json(
      { ok: false, message: "project id and issue id are required" },
      { status: 400 }
    );
  }

  let body: PatchBody;
  try {
    body = (await req.json()) as PatchBody;
  } catch {
    return NextResponse.json({ ok: false, message: "Invalid JSON body." }, { status: 400 });
  }

  const patch: {
    title?: string;
    body?: string;
    labels?: string[];
    milestone?: string | null;
    assignees?: string[];
    status?: string;
  } = {};
  if (typeof body.title === "string") patch.title = body.title;
  if (typeof body.body === "string") patch.body = body.body;
  if (typeof body.status === "string" && body.status.trim().length > 0) {
    patch.status = body.status.trim();
  }
  if (typeof body.milestone === "string") {
    patch.milestone = body.milestone.trim().length > 0 ? body.milestone.trim() : null;
  } else if (body.milestone === null) {
    patch.milestone = null;
  }
  const labels = asStringArray(body.labels);
  if (labels) patch.labels = labels;
  const assignees = asStringArray(body.assignees);
  if (assignees) patch.assignees = assignees;

  if (Object.keys(patch).length === 0) {
    return NextResponse.json(
      { ok: false, message: "no updatable fields in patch" },
      { status: 400 }
    );
  }

  try {
    const registry = await getRepositoryRegistry();
    const issue = await registry.kanbanIssues.findById(issueId);
    if (!issue || issue.tree_node_id !== projectId) {
      return NextResponse.json(
        { ok: false, message: `issue "${issueId}" not found in project "${projectId}"` },
        { status: 404 }
      );
    }

    const updated = await registry.transaction(async (tx) => {
      const next = await tx.kanbanIssues.update(issueId, patch);
      await tx.syncState.upsertByEntity({
        id: `sync-${issueId}`,
        entity_type: "kanban_issue",
        entity_id: issueId,
        tree_node_id: projectId,
        status: "dirty_local",
        direction: "push",
      });
      return next;
    });

    if (!updated) {
      return NextResponse.json({ ok: false, message: "update failed" }, { status: 500 });
    }
    return NextResponse.json({ ok: true, issue: updated });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ ok: false, message }, { status: 500 });
  }
}

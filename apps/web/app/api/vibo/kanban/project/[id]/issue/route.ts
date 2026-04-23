/**
 * POST /api/vibo/kanban/project/[id]/issue
 *
 * Create a new kanban issue under the project identified by `[id]`.
 * The issue is inserted into SQLite and mirrored into `sync_state`
 * with `status = "dirty_local"` so the push-to-GitHub path picks it
 * up on the next sync tick (the push path itself is out of scope for
 * AC 4 — that lives in AC 6).
 *
 * Validation:
 *   - `tree_node_id = projectId` must exist in `tree_nodes`. A stale
 *     URL (e.g. a project that was deleted in another tab) returns 400
 *     with a clear message so the UI can prompt the user to refresh.
 *
 * Request body shape:
 *   { title: string, body?: string, status: string }
 */

import { NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import { getRepositoryRegistry } from "../../../../../../../lib/db/registry";

export const runtime = "nodejs";

interface CreateBody {
  title?: unknown;
  body?: unknown;
  status?: unknown;
}

interface RouteParams {
  params: Promise<{ id: string }>;
}

export async function POST(req: Request, { params }: RouteParams) {
  const { id: projectId } = await params;
  if (!projectId) {
    return NextResponse.json(
      { ok: false, message: "project id required" },
      { status: 400 }
    );
  }

  let body: CreateBody;
  try {
    body = (await req.json()) as CreateBody;
  } catch {
    return NextResponse.json({ ok: false, message: "Invalid JSON body." }, { status: 400 });
  }

  const title = typeof body.title === "string" ? body.title.trim() : "";
  const status = typeof body.status === "string" ? body.status.trim() : "";
  const bodyText = typeof body.body === "string" ? body.body : "";
  if (!title) {
    return NextResponse.json(
      { ok: false, message: "`title` is required." },
      { status: 400 }
    );
  }
  if (!status) {
    return NextResponse.json(
      { ok: false, message: "`status` is required." },
      { status: 400 }
    );
  }

  try {
    const registry = await getRepositoryRegistry();

    // FK validation — pre-flight the parent project before we open the
    // write transaction so we do not litter `sync_state` with rows
    // pointing at a ghost tree_node.
    const parent = await registry.treeNodes.findById(projectId);
    if (!parent) {
      return NextResponse.json(
        {
          ok: false,
          message: `project "${projectId}" does not exist — refresh the sidebar or create the project first.`,
        },
        { status: 400 }
      );
    }

    const issueId = randomUUID();
    const issue = await registry.transaction(async (tx) => {
      // Count existing cards in the column so the new one lands at tail.
      const existing = await tx.kanbanIssues.listByStatus(projectId, status);
      const inserted = await tx.kanbanIssues.insert({
        id: issueId,
        tree_node_id: projectId,
        title,
        body: bodyText,
        status,
        column_position: existing.length,
      });

      // Mark the row as dirty so a subsequent AC 6 sync cycle pushes
      // it to GitHub. Upsert keyed by (entity_type, entity_id) makes
      // this operation idempotent.
      await tx.syncState.upsertByEntity({
        id: `sync-${issueId}`,
        entity_type: "kanban_issue",
        entity_id: issueId,
        tree_node_id: projectId,
        status: "dirty_local",
        direction: "push",
      });

      return inserted;
    });

    return NextResponse.json({ ok: true, issue });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ ok: false, message }, { status: 500 });
  }
}

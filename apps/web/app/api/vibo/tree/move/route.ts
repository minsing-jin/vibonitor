/**
 * POST /api/vibo/tree/move
 *
 * Persist a sidebar drag-drop into the `tree_nodes` projection.
 * Scope per AC 2:
 *   - `project` / `folder` / `daily_note` nodes → only SQLite is
 *     updated (parent_id + position). No FS side-effect — the manifest
 *     file owned by the project is rewritten lazily by the watcher.
 *   - `file` nodes → desktop IPC performs the on-disk rename. When the
 *     request reaches this route, the file *is* on disk at its new
 *     location (the desktop shell ACKs IPC before posting) and we
 *     still only update SQLite. The web host rejects `file` moves
 *     upstream in `useTreeNodes` via an unsupported-toast path, so we
 *     don't need a web-specific branch here — but we log a warning
 *     header so an observer can spot drift.
 *
 * Request body shape:
 *   { id: string, parent_id: string | null, position: number, kind?: string }
 */

import { NextResponse } from "next/server";
import { getRepositoryRegistry } from "../../../../../lib/db/registry";

export const runtime = "nodejs";

interface MoveBody {
  id?: unknown;
  parent_id?: unknown;
  position?: unknown;
  kind?: unknown;
}

function normalizeParentId(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string" && value.trim() === "") return null;
  if (typeof value === "string") return value;
  throw new Error("parent_id must be string or null");
}

export async function POST(req: Request) {
  let body: MoveBody;
  try {
    body = (await req.json()) as MoveBody;
  } catch {
    return NextResponse.json({ ok: false, message: "Invalid JSON body." }, { status: 400 });
  }

  if (typeof body.id !== "string" || body.id.length === 0) {
    return NextResponse.json(
      { ok: false, message: "`id` is required." },
      { status: 400 }
    );
  }
  if (typeof body.position !== "number" || !Number.isFinite(body.position)) {
    return NextResponse.json(
      { ok: false, message: "`position` (number) is required." },
      { status: 400 }
    );
  }

  let parentId: string | null;
  try {
    parentId = normalizeParentId(body.parent_id);
  } catch (e) {
    return NextResponse.json(
      { ok: false, message: e instanceof Error ? e.message : "parent_id invalid" },
      { status: 400 }
    );
  }

  try {
    const registry = await getRepositoryRegistry();
    const updated = await registry.transaction(async (tx) => {
      const node = await tx.treeNodes.findById(body.id as string);
      if (!node) return null;

      // Renumber siblings in the destination parent so positions remain
      // contiguous — the application layer owns this invariant (see
      // migration 0002 comment).
      const siblings = (await tx.treeNodes.listChildren(parentId)).filter(
        (n) => n.id !== body.id
      );
      const insertAt = Math.max(0, Math.min(body.position as number, siblings.length));
      const reordered = [...siblings];
      reordered.splice(insertAt, 0, {
        ...node,
        parent_id: parentId,
        position: insertAt,
      });

      for (let i = 0; i < reordered.length; i++) {
        const target = reordered[i];
        await tx.treeNodes.update(target.id, {
          parent_id: i === insertAt ? parentId : target.parent_id,
          position: i,
        });
      }

      return tx.treeNodes.findById(body.id as string);
    });

    if (!updated) {
      return NextResponse.json({ ok: false, message: "node not found" }, { status: 404 });
    }
    const warn = body.kind === "file" ? "file-move: FS rename not performed server-side" : undefined;
    return NextResponse.json({ ok: true, node: updated, warn });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ ok: false, message }, { status: 500 });
  }
}

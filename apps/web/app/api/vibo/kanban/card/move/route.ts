/**
 * POST /api/vibo/kanban/card/move
 *
 * Update `kanban_issues.status` + `column_position` after a user
 * drops a card in a new column or reorders within one.
 *
 * Request body shape:
 *   { issueId: string, fromStatus: string, toStatus: string, newPosition: number }
 *
 * The server-side position assignment mirrors the sidebar move
 * handler: we renumber the destination column so positions remain
 * contiguous, and we flag the issue as `dirty_local` in `sync_state`
 * so the push path (AC 6) knows to propagate the state change to
 * GitHub Projects / labels later.
 */

import { NextResponse } from "next/server";
import { getRepositoryRegistry } from "../../../../../../lib/db/registry";

export const runtime = "nodejs";

interface MoveBody {
  issueId?: unknown;
  fromStatus?: unknown;
  toStatus?: unknown;
  newPosition?: unknown;
  mapping?: unknown;
}

function parseMapping(
  raw: unknown
): { githubState: "open" | "closed"; label?: string } | null {
  if (!raw || typeof raw !== "object") return null;
  const candidate = raw as { githubState?: unknown; label?: unknown };
  if (candidate.githubState !== "open" && candidate.githubState !== "closed") {
    return null;
  }
  const label =
    typeof candidate.label === "string" && candidate.label.trim().length > 0
      ? candidate.label.trim()
      : undefined;
  return { githubState: candidate.githubState, label };
}

export async function POST(req: Request) {
  let body: MoveBody;
  try {
    body = (await req.json()) as MoveBody;
  } catch {
    return NextResponse.json({ ok: false, message: "Invalid JSON body." }, { status: 400 });
  }

  const issueId = typeof body.issueId === "string" ? body.issueId : "";
  const toStatus = typeof body.toStatus === "string" ? body.toStatus : "";
  const rawPos = body.newPosition;
  const newPosition = typeof rawPos === "number" && Number.isFinite(rawPos) ? rawPos : null;
  const mapping = parseMapping(body.mapping);

  if (!issueId) {
    return NextResponse.json({ ok: false, message: "`issueId` is required." }, { status: 400 });
  }
  if (!toStatus) {
    return NextResponse.json({ ok: false, message: "`toStatus` is required." }, { status: 400 });
  }
  if (newPosition === null) {
    return NextResponse.json(
      { ok: false, message: "`newPosition` (number) is required." },
      { status: 400 }
    );
  }

  try {
    const registry = await getRepositoryRegistry();
    const result = await registry.transaction(async (tx) => {
      const card = await tx.kanbanIssues.findById(issueId);
      if (!card) return null;

      // Pull destination column members and remove the moved card (if
      // it happens to be in-column already — intra-column reorder).
      const destination = (await tx.kanbanIssues.listByStatus(card.tree_node_id, toStatus)).filter(
        (i) => i.id !== issueId
      );
      const insertAt = Math.max(0, Math.min(newPosition, destination.length));
      destination.splice(insertAt, 0, { ...card, status: toStatus, column_position: insertAt });

      for (let i = 0; i < destination.length; i++) {
        const row = destination[i];
        if (row.id === issueId) {
          const patch: {
            status: string;
            column_position: number;
            github_state?: string;
            labels?: string[];
          } = { status: toStatus, column_position: i };
          if (mapping) {
            patch.github_state = mapping.githubState;
            if (mapping.label) {
              const nextLabels = Array.from(
                new Set([...card.labels, mapping.label])
              );
              patch.labels = nextLabels;
            }
          }
          await tx.kanbanIssues.update(row.id, patch);
        } else {
          await tx.kanbanIssues.update(row.id, { column_position: i });
        }
      }

      // If the move crossed columns, renumber the source column too so
      // positions there stay contiguous.
      if (card.status !== toStatus) {
        const source = await tx.kanbanIssues.listByStatus(card.tree_node_id, card.status);
        const filtered = source.filter((i) => i.id !== issueId);
        for (let i = 0; i < filtered.length; i++) {
          await tx.kanbanIssues.update(filtered[i].id, { column_position: i });
        }
      }

      // Flag for the push path. Upsert so we don't duplicate rows on
      // repeated local writes.
      await tx.syncState.upsertByEntity({
        id: `sync-${issueId}`,
        entity_type: "kanban_issue",
        entity_id: issueId,
        tree_node_id: card.tree_node_id,
        status: "dirty_local",
        direction: "push",
      });

      return tx.kanbanIssues.findById(issueId);
    });

    if (!result) {
      return NextResponse.json({ ok: false, message: "card not found" }, { status: 404 });
    }
    return NextResponse.json({ ok: true, issue: result });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ ok: false, message }, { status: 500 });
  }
}

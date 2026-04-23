/**
 * POST /api/vibo/sync/resolve
 *
 * Apply a user-chosen merge proposal for one conflicting entity.
 * Body:
 *   {
 *     projectId: string,
 *     entity_type: string,
 *     entity_id: string,
 *     merged_content: string,
 *     proposal_id: string
 *   }
 *
 * Steps:
 *   1. Write the merged content into the local SSOT (kanban_issues
 *      body/title/labels/... for `kanban_issue` entities).
 *   2. Overwrite the base snapshot at `.vibomonitor/.sync/<id>.base.md`
 *      with the merged content.
 *   3. Issue a GitHub PATCH with the merged content so the remote
 *      side becomes authoritative.
 *   4. Reset `sync_state` to `idle` with fresh hashes + timestamps.
 */

import { NextResponse } from "next/server";

import { hashContent, writeBaseSnapshot } from "@vibonitor/db/sync";

import { loadProjectContext } from "../_lib/context";
import {
  patchIssue,
  GitHubApiError,
} from "@vibonitor/core/github";

export const runtime = "nodejs";

interface ResolveBody {
  projectId?: unknown;
  entity_type?: unknown;
  entity_id?: unknown;
  merged_content?: unknown;
  proposal_id?: unknown;
}

/**
 * Split a "rendered issue body" produced by `renderIssueBody` back into
 * title + body. The format is deterministic enough for a few simple
 * regexes; any field we cannot parse is left untouched.
 */
function parseRenderedIssue(merged: string): {
  title?: string;
  body?: string;
  state?: "open" | "closed";
  labels?: string[];
  assignees?: string[];
  milestone?: string;
} {
  const lines = merged.split("\n");
  const out: ReturnType<typeof parseRenderedIssue> = {};
  let cursor = 0;

  const firstLine = lines[cursor]?.trim() ?? "";
  if (firstLine.startsWith("# ")) {
    out.title = firstLine.slice(2).trim();
    cursor += 1;
  }
  // Skip blank line after the title.
  while (cursor < lines.length && lines[cursor].trim() === "") cursor += 1;

  while (cursor < lines.length) {
    const line = lines[cursor];
    const match = /^([a-zA-Z_]+):\s*(.*)$/.exec(line);
    if (!match) break;
    const [, key, value] = match;
    if (key === "state") {
      if (value === "open" || value === "closed") out.state = value;
    } else if (key === "labels") {
      out.labels = value
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    } else if (key === "assignees") {
      out.assignees = value
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    } else if (key === "milestone") {
      out.milestone = value.trim();
    } else {
      break; // Unknown preamble key — the rest is body.
    }
    cursor += 1;
  }

  // Skip blank separator between preamble and body.
  while (cursor < lines.length && lines[cursor].trim() === "") cursor += 1;

  out.body = lines.slice(cursor).join("\n").trim();
  return out;
}

export async function POST(req: Request) {
  let body: ResolveBody;
  try {
    body = (await req.json()) as ResolveBody;
  } catch {
    return NextResponse.json(
      { ok: false, message: "Invalid JSON body." },
      { status: 400 }
    );
  }

  const projectId = typeof body.projectId === "string" ? body.projectId : "";
  const entityType =
    typeof body.entity_type === "string" ? body.entity_type : "";
  const entityId = typeof body.entity_id === "string" ? body.entity_id : "";
  const merged =
    typeof body.merged_content === "string" ? body.merged_content : "";
  const proposalId =
    typeof body.proposal_id === "string" ? body.proposal_id : "";

  if (!projectId || !entityType || !entityId || !merged) {
    return NextResponse.json(
      {
        ok: false,
        message:
          "`projectId`, `entity_type`, `entity_id`, and `merged_content` are required.",
      },
      { status: 400 }
    );
  }

  try {
    const ctx = await loadProjectContext(projectId);
    const row = await ctx.registry.syncState.findByEntity(
      entityType,
      entityId
    );
    if (!row) {
      return NextResponse.json(
        { ok: false, message: "sync_state row not found" },
        { status: 404 }
      );
    }

    if (entityType === "kanban_issue") {
      const issue = await ctx.registry.kanbanIssues.findById(entityId);
      if (!issue) {
        return NextResponse.json(
          { ok: false, message: "issue not found" },
          { status: 404 }
        );
      }
      const parsed = parseRenderedIssue(merged);
      await ctx.registry.kanbanIssues.update(entityId, {
        title: parsed.title ?? issue.title,
        body: parsed.body ?? issue.body,
        labels: parsed.labels ?? issue.labels,
        assignees: parsed.assignees ?? issue.assignees,
        milestone: parsed.milestone ?? issue.milestone,
        github_state: parsed.state ?? issue.github_state,
      });

      await writeBaseSnapshot(ctx.projectRoot, entityId, merged);

      // PATCH the remote if we have a link. Otherwise we mark the row
      // dirty_local so a subsequent push picks it up once GitHub
      // linkage is available.
      if (
        row.remote_owner &&
        row.remote_repo &&
        row.remote_number !== null
      ) {
        try {
          const patched = await patchIssue({
            owner: row.remote_owner,
            repo: row.remote_repo,
            number: row.remote_number,
            title: parsed.title ?? issue.title,
            body: parsed.body ?? issue.body,
            state: parsed.state,
            labels: parsed.labels,
            assignees: parsed.assignees,
          });
          const mergedHash = hashContent(merged);
          await ctx.registry.syncState.update(row.id, {
            status: "idle",
            direction: null,
            conflict_id: null,
            last_error: null,
            local_hash: mergedHash,
            remote_hash: mergedHash,
            base_hash: mergedHash,
            etag: patched.etag,
            last_modified: patched.lastModified,
            last_pushed_at: new Date().toISOString(),
            last_synced_at: new Date().toISOString(),
          });
        } catch (err) {
          if (err instanceof GitHubApiError) {
            await ctx.registry.syncState.update(row.id, {
              status: "error",
              last_error: err.message,
              retry_count: row.retry_count + 1,
            });
            return NextResponse.json(
              { ok: false, message: err.message },
              { status: err.status }
            );
          }
          throw err;
        }
      } else {
        await ctx.registry.syncState.update(row.id, {
          status: "dirty_local",
          conflict_id: null,
          last_error: null,
        });
      }

      return NextResponse.json({ ok: true, proposal_id: proposalId });
    }

    console.warn(
      `[sync/resolve] unsupported entity_type "${entityType}" (id=${entityId}) — MVP scope is kanban_issue only`
    );
    return NextResponse.json(
      {
        ok: false,
        message: `unsupported entity_type: ${entityType}`,
        skipped: [
          {
            entity_id: entityId,
            entity_type: entityType,
            skipped_reason: "non_kanban_sync_not_supported_in_mvp",
          },
        ],
      },
      { status: 400 }
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ ok: false, message }, { status: 500 });
  }
}

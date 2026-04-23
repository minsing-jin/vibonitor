/**
 * POST /api/vibo/sync/pull
 *
 * Body: `{ projectId: string }`
 *
 * For each `sync_state` row with `dirty_remote`:
 *   1. Fetch the remote issue.
 *   2. If local is clean (hash matches `local_hash`), apply the
 *      remote changes to `kanban_issues` + update the base snapshot
 *      + reset `sync_state` to `idle`.
 *   3. If local is also dirty, compute the 3-way triple, ask the
 *      agent for a merge summary + proposals, and return a 409 with
 *      the first conflict payload. The UI surfaces the proposals and
 *      the user picks one via `/api/vibo/sync/resolve`.
 */

import { NextResponse } from "next/server";

import {
  buildThreeWayTripleFromDisk,
  hashContent,
  writeBaseSnapshot,
} from "@vibonitor/db/sync";

import {
  loadProjectContext,
  renderIssueBody,
  renderRemoteBody,
} from "../_lib/context";
import { runAgentMerge } from "../_lib/agent";
import { getIssue, GitHubApiError } from "@vibonitor/core/github";
import type { SyncConflict, SyncStatusRow } from "@vibonitor/ui";

export const runtime = "nodejs";

export async function POST(req: Request) {
  let body: { projectId?: unknown };
  try {
    body = (await req.json()) as { projectId?: unknown };
  } catch {
    return NextResponse.json(
      { ok: false, message: "Invalid JSON body." },
      { status: 400 }
    );
  }
  const projectId = typeof body.projectId === "string" ? body.projectId : "";
  if (!projectId) {
    return NextResponse.json(
      { ok: false, message: "`projectId` is required." },
      { status: 400 }
    );
  }

  try {
    const ctx = await loadProjectContext(projectId);
    const syncRows = await ctx.registry.syncState.listByTreeNode(projectId);
    const issueMap = new Map(
      (await ctx.registry.kanbanIssues.listByTreeNode(projectId)).map((i) => [
        i.id,
        i,
      ])
    );

    const conflicts: SyncConflict[] = [];
    const statusRows: SyncStatusRow[] = [];
    const errors: Array<{
      entity_id: string;
      entity_type: string;
      message: string;
      status_code?: number;
    }> = [];
    const skipped: Array<{
      entity_id: string;
      entity_type: string;
      skipped_reason: string;
    }> = [];

    for (const row of syncRows) {
      if (row.entity_type !== "kanban_issue") {
        // MVP sync scope is kanban_issue only — see three-way-merge
        // runtime assertion + CLAUDE.md "MVP sync scope" section.
        console.warn(
          `[sync/pull] skipping non-kanban entity_type "${row.entity_type}" (id=${row.entity_id}) — not supported in MVP`
        );
        skipped.push({
          entity_id: row.entity_id,
          entity_type: row.entity_type,
          skipped_reason: "non_kanban_sync_not_supported_in_mvp",
        });
        continue;
      }
      if (
        !row.remote_owner ||
        !row.remote_repo ||
        row.remote_number === null
      ) {
        continue;
      }
      const issue = issueMap.get(row.entity_id);
      if (!issue) continue;

      let remote;
      try {
        // Conditional GET: when the server responds 304 we echo the
        // cached kanban row as `previous` so the returned detail has
        // real title/body/labels. The diff pipeline below can then
        // treat the response as a clean "nothing changed" without
        // synthesizing an empty remote that would trigger false
        // conflicts (finding #19/20, batch D).
        remote = await getIssue({
          owner: row.remote_owner,
          repo: row.remote_repo,
          number: row.remote_number,
          etag: row.etag,
          lastModified: row.last_modified,
          previous: {
            title: issue.title,
            body: issue.body,
            state: issue.github_state ?? "",
            labels: issue.labels,
            assignees: issue.assignees,
            milestone: issue.milestone,
            nodeId: issue.github_node_id ?? "",
            htmlUrl: row.remote_url ?? "",
            updatedAt: issue.updated_at,
          },
        });
      } catch (err) {
        if (err instanceof GitHubApiError) {
          await ctx.registry.syncState.update(row.id, {
            status: "error",
            last_error: err.message,
            retry_count: row.retry_count + 1,
          });
          errors.push({
            entity_id: row.entity_id,
            entity_type: row.entity_type,
            message: err.message,
            status_code: err.status,
          });
          continue;
        }
        throw err;
      }

      const localContent = renderIssueBody(issue);
      const remoteContent = renderRemoteBody({
        title: remote.title,
        body: remote.body,
        state: remote.state,
        labels: remote.labels,
        assignees: remote.assignees,
        milestone: remote.milestone,
      });

      const triple = await buildThreeWayTripleFromDisk({
        projectRoot: ctx.projectRoot,
        entityId: row.entity_id,
        local: localContent,
        remote: remoteContent,
      });

      if (!triple.remoteDirty) {
        // Remote is the base — nothing to pull for this row.
        await ctx.registry.syncState.update(row.id, {
          etag: remote.etag,
          last_modified: remote.lastModified,
        });
        continue;
      }

      if (!triple.localDirty) {
        // Fast-forward: apply remote onto local + update the base.
        await ctx.registry.kanbanIssues.update(issue.id, {
          title: remote.title,
          body: remote.body,
          labels: remote.labels,
          assignees: remote.assignees,
          milestone: remote.milestone,
          github_state: remote.state,
        });
        await writeBaseSnapshot(
          ctx.projectRoot,
          row.entity_id,
          remoteContent
        );
        await ctx.registry.syncState.update(row.id, {
          status: "idle",
          direction: null,
          conflict_id: null,
          last_error: null,
          local_hash: hashContent(remoteContent),
          remote_hash: triple.remoteHash,
          base_hash: triple.remoteHash,
          etag: remote.etag,
          last_modified: remote.lastModified,
          last_pulled_at: new Date().toISOString(),
          last_synced_at: new Date().toISOString(),
        });
        statusRows.push({
          id: row.id,
          entity_type: row.entity_type,
          entity_id: row.entity_id,
          tree_node_id: row.tree_node_id,
          remote_owner: row.remote_owner,
          remote_repo: row.remote_repo,
          remote_number: row.remote_number,
          remote_url: remote.htmlUrl,
          state: "idle",
          local_dirty: false,
          remote_dirty: false,
          title: remote.title,
          last_error: null,
        });
        continue;
      }

      // Conflict path — run the agent and return the conflict payload.
      const resolver = await runAgentMerge({
        entityType: row.entity_type,
        entityId: row.entity_id,
        entityLabel: issue.title,
        triple,
      });
      await ctx.registry.syncState.update(row.id, {
        status: "conflict",
        direction: "pull",
        conflict_id: `conf-${Date.now()}`,
        etag: remote.etag,
        last_modified: remote.lastModified,
      });
      conflicts.push({
        entity_type: row.entity_type,
        entity_id: row.entity_id,
        title: issue.title,
        local: triple.local,
        remote: triple.remote,
        base: triple.base,
        summary: resolver.summary,
        proposals: resolver.proposals,
      });
    }

    if (conflicts.length > 0) {
      return NextResponse.json(
        {
          ok: false,
          message: "conflict",
          conflict: conflicts[0],
          conflicts,
          rows: statusRows,
          errors,
          skipped,
        },
        { status: 409 }
      );
    }
    // Keep happy-path shape stable: rows is the primary field the UI
    // reads; errors/skipped are optional supplements the toast layer
    // can use for partial-failure rendering (gap #20).
    return NextResponse.json({ ok: true, rows: statusRows, errors, skipped });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ ok: false, message }, { status: 500 });
  }
}

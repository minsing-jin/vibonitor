/**
 * POST /api/vibo/sync/push
 *
 * Body: `{ projectId: string }`
 *
 * For each `sync_state` row with `dirty_local`:
 *   1. Fetch the current remote content.
 *   2. If remote is clean (matches `remote_hash`), PATCH the remote
 *      with the local content + update the base snapshot + reset
 *      `sync_state` to `idle`.
 *   3. If remote is also dirty, build the 3-way triple, ask the agent
 *      for merge proposals, and return 409 with the conflict payload.
 *   4. New local issues (no `remote_number` yet) cannot be pushed by
 *      this MVP endpoint — creating remote issues is out of scope for
 *      AC 6; we surface them with `last_error` instead of failing.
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
import {
  getIssue,
  GitHubApiError,
  patchIssue,
} from "@vibonitor/core/github";
import { isGithubWriteEnabled } from "../../../../../lib/write-flags";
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
        console.warn(
          `[sync/push] skipping non-kanban entity_type "${row.entity_type}" (id=${row.entity_id}) — not supported in MVP`
        );
        skipped.push({
          entity_id: row.entity_id,
          entity_type: row.entity_type,
          skipped_reason: "non_kanban_sync_not_supported_in_mvp",
        });
        continue;
      }
      if (row.status !== "dirty_local" && row.status !== "conflict") {
        continue;
      }
      const issue = issueMap.get(row.entity_id);
      if (!issue) continue;

      if (
        !row.remote_owner ||
        !row.remote_repo ||
        row.remote_number === null
      ) {
        await ctx.registry.syncState.update(row.id, {
          last_error:
            "Pushing brand-new issues is not yet wired in MVP. Create the issue on GitHub first, then link it here.",
        });
        continue;
      }

      let remote;
      try {
        // Conditional GET + `previous` echo so a 304 does not synthesize
        // an empty remote that would cause false conflicts. See batch-D
        // finding #19/20 and the getIssue() JSDoc.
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

      if (!triple.localDirty) {
        // Nothing to push — local matches base.
        await ctx.registry.syncState.update(row.id, {
          status: "idle",
          direction: null,
          etag: remote.etag,
          last_modified: remote.lastModified,
        });
        continue;
      }

      if (triple.remoteDirty) {
        const resolver = await runAgentMerge({
          entityType: row.entity_type,
          entityId: row.entity_id,
          entityLabel: issue.title,
          triple,
        });
        await ctx.registry.syncState.update(row.id, {
          status: "conflict",
          direction: "push",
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
        continue;
      }

      // Fast-forward: PATCH the remote — gated by VIBO_GITHUB_WRITE_ENABLED
      // (default false). When disabled we still refresh the sync row so
      // the UI shows a dry-run success, and we surface the intent via
      // `statusRows` so a future reviewer can audit the would-be patch.
      if (!isGithubWriteEnabled()) {
        await ctx.registry.syncState.update(row.id, {
          last_error:
            "GitHub writes are disabled (VIBO_GITHUB_WRITE_ENABLED=false). Set the env var to opt in.",
        });
        statusRows.push({
          id: row.id,
          entity_type: row.entity_type,
          entity_id: row.entity_id,
          tree_node_id: row.tree_node_id,
          remote_owner: row.remote_owner,
          remote_repo: row.remote_repo,
          remote_number: row.remote_number,
          remote_url: row.remote_url,
          state: "dirty_local",
          local_dirty: true,
          remote_dirty: false,
          title: issue.title,
          last_error:
            "dry-run: VIBO_GITHUB_WRITE_ENABLED=false; patch skipped",
        });
        continue;
      }
      try {
        const patched = await patchIssue({
          owner: row.remote_owner,
          repo: row.remote_repo,
          number: row.remote_number,
          title: issue.title,
          body: issue.body,
          state:
            issue.github_state === "open" ||
            issue.github_state === "closed"
              ? issue.github_state
              : undefined,
          labels: issue.labels,
          assignees: issue.assignees,
        });
        await writeBaseSnapshot(
          ctx.projectRoot,
          row.entity_id,
          localContent
        );
        await ctx.registry.syncState.update(row.id, {
          status: "idle",
          direction: null,
          conflict_id: null,
          last_error: null,
          local_hash: triple.localHash,
          remote_hash: triple.localHash,
          base_hash: triple.localHash,
          etag: patched.etag,
          last_modified: patched.lastModified,
          last_pushed_at: new Date().toISOString(),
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
          remote_url: patched.htmlUrl,
          state: "idle",
          local_dirty: false,
          remote_dirty: false,
          title: issue.title,
          last_error: null,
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
    return NextResponse.json({ ok: true, rows: statusRows, errors, skipped });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ ok: false, message }, { status: 500 });
  }
}

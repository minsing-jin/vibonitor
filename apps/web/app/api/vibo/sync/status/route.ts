/**
 * GET /api/vibo/sync/status?projectId=...
 *
 * For each `sync_state` row associated with the project, return:
 *   - local_dirty: true iff the current content hash != `local_hash`
 *   - remote_dirty: true iff a conditional GET against `etag`/
 *     `last_modified` returns 200 (and content hash != `remote_hash`)
 *
 * We purposefully issue the HEAD-style conditional GETs in parallel
 * with `Promise.allSettled` so one rate-limited row does not block the
 * whole dashboard. When `VIBONITOR_GITHUB_OWNER` / `VIBONITOR_GITHUB_REPO`
 * are unset the route returns local-only state.
 */

import { NextResponse } from "next/server";

import { hashContent } from "@vibonitor/db/sync";

import { loadProjectContext, renderIssueBody } from "../_lib/context";
import { getIssue, GitHubApiError } from "@vibonitor/core/github";
import type { SyncStatusRow } from "@vibonitor/ui";

export const runtime = "nodejs";

export async function GET(req: Request) {
  const url = new URL(req.url);
  const projectId = url.searchParams.get("projectId");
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

    const results = await Promise.allSettled(
      syncRows.map(async (row): Promise<SyncStatusRow> => {
        const base: SyncStatusRow = {
          id: row.id,
          entity_type: row.entity_type,
          entity_id: row.entity_id,
          tree_node_id: row.tree_node_id,
          remote_owner: row.remote_owner,
          remote_repo: row.remote_repo,
          remote_number: row.remote_number,
          remote_url: row.remote_url,
          state: (row.status as SyncStatusRow["state"]) ?? "idle",
          local_dirty: row.status === "dirty_local",
          remote_dirty: row.status === "dirty_remote",
          title: null,
          last_error: row.last_error,
          last_pulled_at: row.last_pulled_at,
          last_pushed_at: row.last_pushed_at,
        };

        // Local dirty: compare the current SSOT hash vs stored.
        if (row.entity_type === "kanban_issue") {
          const issue = issueMap.get(row.entity_id);
          if (issue) {
            base.title = issue.title;
            const localNow = hashContent(renderIssueBody(issue));
            if (row.local_hash && localNow !== row.local_hash) {
              base.local_dirty = true;
            } else if (!row.local_hash) {
              // First-ever sync: treat non-empty content as dirty.
              base.local_dirty = true;
            }
          }
        }

        // Remote dirty: only attempt the conditional GET when we have
        // a remote reference. This keeps the status endpoint zero-cost
        // for issues that have not been pushed yet.
        if (
          row.remote_owner &&
          row.remote_repo &&
          row.remote_number !== null &&
          row.remote_kind === "github_issue"
        ) {
          try {
            const remote = await getIssue({
              owner: row.remote_owner,
              repo: row.remote_repo,
              number: row.remote_number,
              etag: row.etag,
              lastModified: row.last_modified,
            });
            // 304 → remote is identical to the cached version; skip
            // the hash comparison entirely. (See getIssue docs on the
            // notModified discriminator — finding #19/20 from batch D.)
            if (remote.notModified) {
              base.remote_dirty = false;
            } else {
              const remoteHash = hashContent(remote.body);
              if (row.remote_hash && remoteHash !== row.remote_hash) {
                base.remote_dirty = true;
              } else if (!row.remote_hash) {
                base.remote_dirty = true;
              }
            }
          } catch (err) {
            if (err instanceof GitHubApiError && err.status === 401) {
              base.last_error = "GitHub auth failed";
            } else if (err instanceof GitHubApiError) {
              base.last_error = err.message;
            }
          }
        }

        if (base.local_dirty && base.remote_dirty) base.state = "conflict";
        else if (base.local_dirty) base.state = "dirty_local";
        else if (base.remote_dirty) base.state = "dirty_remote";
        else base.state = "idle";
        return base;
      })
    );

    const rows: SyncStatusRow[] = results
      .filter(
        (r): r is PromiseFulfilledResult<SyncStatusRow> =>
          r.status === "fulfilled"
      )
      .map((r) => r.value);

    return NextResponse.json({ ok: true, rows });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json(
      { ok: false, message, rows: [] },
      { status: 500 }
    );
  }
}

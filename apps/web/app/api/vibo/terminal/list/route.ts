/**
 * GET /api/vibo/terminal/list?scope=...&scopeId=...
 *
 * List terminal sessions for one scope. The list is the union of
 * in-memory sessions (live) + DB rows (so the UI can see suspended
 * sessions that need a respawn).
 */

import { NextResponse } from "next/server";

import { getRepositoryRegistry } from "../../../../../lib/db/registry";
import { getTerminalSessionManager } from "@vibonitor/runtime/node/terminal-session-manager";
import { ensureTerminalHydration } from "../_lib/hydrate";

export const runtime = "nodejs";

export async function GET(req: Request) {
  const url = new URL(req.url);
  const scope = url.searchParams.get("scope");
  const scopeId = url.searchParams.get("scopeId");
  if (scope !== "project" && scope !== "kanban_card") {
    return NextResponse.json(
      { ok: false, message: "`scope` must be 'project' or 'kanban_card'." },
      { status: 400 }
    );
  }
  if (!scopeId) {
    return NextResponse.json(
      { ok: false, message: "`scopeId` is required." },
      { status: 400 }
    );
  }

  try {
    await ensureTerminalHydration();
    const manager = getTerminalSessionManager();
    const liveSessions =
      scope === "project"
        ? manager.list({ treeNodeId: scopeId })
        : manager.list({ kanbanIssueId: scopeId });
    const liveIds = new Set(liveSessions.map((s) => s.id));

    const registry = await getRepositoryRegistry();
    const rows =
      scope === "project"
        ? await registry.terminalSessions.listByTreeNode(scopeId)
        : await registry.terminalSessions.listByKanbanIssue(scopeId);

    const persistedOnly = rows
      .filter((row) => !liveIds.has(row.id))
      .filter((row) => row.status !== "exited");

    const combined = [
      ...liveSessions.map((s) => ({
        id: s.id,
        shell: s.shell,
        cwd: s.cwd,
        cols: s.cols,
        rows: s.rows,
        status: s.status,
        pid: s.pid ?? null,
        exitCode: s.exitCode,
        signal: s.signal,
        createdAt: s.createdAt,
        lastActivityAt: s.lastActivityAt,
        title: s.title,
        treeNodeId: s.treeNodeId,
        kanbanIssueId: s.kanbanIssueId,
      })),
      ...persistedOnly.map((row) => ({
        id: row.id,
        shell: row.shell,
        cwd: row.cwd,
        cols: 80,
        rows: 24,
        status: "suspended" as const,
        pid: row.pid,
        exitCode: row.exit_code,
        signal: null,
        createdAt: new Date(row.created_at).getTime(),
        lastActivityAt: new Date(row.last_active_at).getTime(),
        title: row.title,
        treeNodeId: row.tree_node_id,
        kanbanIssueId: row.kanban_issue_id,
      })),
    ];

    return NextResponse.json({ ok: true, sessions: combined });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json(
      { ok: false, message, sessions: [] },
      { status: 500 }
    );
  }
}

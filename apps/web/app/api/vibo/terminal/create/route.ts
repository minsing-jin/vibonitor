/**
 * POST /api/vibo/terminal/create
 *
 * Spawn a new PTY session via the in-process session manager, persist
 * a matching `terminal_sessions` row, and return the session summary
 * to the client.
 *
 * Request body:
 *   {
 *     scope: { kind: "project" | "kanban_card", id: string },
 *     cwd?: string,
 *     shell?: string
 *   }
 *
 * Response:
 *   { ok: true, session: TerminalSessionSummary }
 */

import { NextResponse } from "next/server";
import * as path from "node:path";

import { getRepositoryRegistry } from "../../../../../lib/db/registry";
import { getTerminalSessionManager } from "@vibonitor/runtime/node/terminal-session-manager";
import { ensureTerminalHydration } from "../_lib/hydrate";

export const runtime = "nodejs";

interface CreateBody {
  scope?: {
    kind?: unknown;
    id?: unknown;
  };
  cwd?: unknown;
  shell?: unknown;
}

function workspaceRoot(): string {
  return path.resolve(process.cwd(), "..", "..");
}

export async function POST(req: Request) {
  let body: CreateBody;
  try {
    body = (await req.json()) as CreateBody;
  } catch {
    return NextResponse.json(
      { ok: false, message: "Invalid JSON body." },
      { status: 400 }
    );
  }

  const kind = body.scope?.kind;
  const id = body.scope?.id;
  if (kind !== "project" && kind !== "kanban_card") {
    return NextResponse.json(
      { ok: false, message: "`scope.kind` must be 'project' or 'kanban_card'." },
      { status: 400 }
    );
  }
  if (typeof id !== "string" || !id) {
    return NextResponse.json(
      { ok: false, message: "`scope.id` is required." },
      { status: 400 }
    );
  }

  const cwd =
    typeof body.cwd === "string" && body.cwd ? body.cwd : workspaceRoot();
  const shell =
    typeof body.shell === "string" && body.shell ? body.shell : undefined;

  const registry = await getRepositoryRegistry();

  // Reject sentinel ids (e.g. "__default__" emitted by TerminalDock
  // when no project segment is in the URL). The session row carries
  // `tree_node_id` as a foreign reference; orphaning rows against an
  // id that is not in `tree_nodes` would silently break every
  // downstream `list({ treeNodeId })` filter. For project scopes we
  // confirm the tree node actually exists; kanban_card scopes are
  // left untouched because they key off `kanban_issue_id` instead.
  if (kind === "project") {
    const node = await registry.treeNodes.findById(id);
    if (!node) {
      return NextResponse.json(
        {
          ok: false,
          message:
            "Terminal scope must reference an existing tree node. Navigate to a project first.",
        },
        { status: 400 }
      );
    }
  }

  try {
    await ensureTerminalHydration();
    const manager = getTerminalSessionManager();
    const snapshot = manager.create({
      cwd,
      shell,
      treeNodeId: kind === "project" ? id : null,
      kanbanIssueId: kind === "kanban_card" ? id : null,
      title: kind === "project" ? "project" : "issue",
    });

    await registry.terminalSessions.insert({
      id: snapshot.id,
      tree_node_id: snapshot.treeNodeId,
      kanban_issue_id: snapshot.kanbanIssueId,
      title: snapshot.title,
      shell: snapshot.shell,
      cwd: snapshot.cwd,
      env: {},
      command_history: [],
      scrollback_buffer: "",
      scrollback_cursor: 0,
      status: "active",
      pid: snapshot.pid ?? null,
    });

    return NextResponse.json({
      ok: true,
      session: {
        id: snapshot.id,
        shell: snapshot.shell,
        cwd: snapshot.cwd,
        cols: snapshot.cols,
        rows: snapshot.rows,
        status: snapshot.status,
        pid: snapshot.pid ?? null,
        exitCode: snapshot.exitCode,
        signal: snapshot.signal,
        createdAt: snapshot.createdAt,
        lastActivityAt: snapshot.lastActivityAt,
        title: snapshot.title,
        treeNodeId: snapshot.treeNodeId,
        kanbanIssueId: snapshot.kanbanIssueId,
      },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ ok: false, message }, { status: 500 });
  }
}

/**
 * DELETE /api/vibo/terminal/[id]
 *
 * Close a terminal session:
 *   1. Optionally accept a `{ scrollback: string }` body emitted by the
 *      xterm-addon-serialize addon on unmount. We persist it to disk +
 *      SQLite before killing the PTY so a later session list can show
 *      the last-known scrollback even though the shell is dead.
 *   2. Snapshot the recorded command history to disk.
 *   3. Kill the PTY process and drop the entry from the in-memory pool.
 *   4. Update the SQLite row with `status: 'exited'`.
 */

import { NextResponse } from "next/server";

import { getRepositoryRegistry } from "../../../../../lib/db/registry";
import { getTerminalSessionManager } from "@vibonitor/runtime/node/terminal-session-manager";
import {
  persistSessionHistory,
  persistSessionScrollback,
} from "../_lib/hydrate";

export const runtime = "nodejs";

interface RouteParams {
  params: Promise<{ id: string }>;
}

interface DeleteBody {
  scrollback?: unknown;
}

export async function DELETE(req: Request, { params }: RouteParams) {
  const { id } = await params;
  if (!id) {
    return NextResponse.json(
      { ok: false, message: "session id required" },
      { status: 400 }
    );
  }

  let body: DeleteBody = {};
  try {
    body = (await req.json()) as DeleteBody;
  } catch {
    // empty body is fine — we just won't have a serialized scrollback.
  }
  const scrollback =
    typeof body.scrollback === "string" ? body.scrollback : null;

  try {
    const manager = getTerminalSessionManager();
    const live = manager.get(id);
    const history = manager.commandHistory(id);
    const existingScrollback = manager.scrollback(id);

    if (scrollback) {
      manager.replaceScrollback(id, scrollback);
      await persistSessionScrollback(id, scrollback);
    } else if (existingScrollback) {
      await persistSessionScrollback(id, existingScrollback);
    }
    if (history.length > 0) {
      await persistSessionHistory(id, history);
    }

    manager.destroy(id);

    try {
      const registry = await getRepositoryRegistry();
      await registry.terminalSessions.update(id, {
        status: "exited",
        exit_code: live?.exitCode ?? 0,
        pid: null,
        scrollback_buffer: scrollback ?? existingScrollback ?? "",
        command_history: history,
        last_active_at: new Date().toISOString(),
      });
    } catch {
      // Best-effort persistence — the row may already have been deleted.
    }

    return NextResponse.json({ ok: true });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ ok: false, message }, { status: 500 });
  }
}

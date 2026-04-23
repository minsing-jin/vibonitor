/**
 * GET /api/vibo/terminal/[id]/snapshot
 *
 * Return the current scrollback buffer + command history so a newly-
 * mounted xterm instance can hydrate without waiting for the SSE
 * stream's first push.
 *
 * The in-memory pool is consulted first; if the session has been
 * persisted to SQLite (app restart, or active session list across
 * tabs) we fall back to the DB row + the durable file on disk.
 */

import { NextResponse } from "next/server";

import { getRepositoryRegistry } from "../../../../../../lib/db/registry";
import { getTerminalSessionManager } from "@vibonitor/runtime/node/terminal-session-manager";
import {
  persistSessionHistory,
  persistSessionScrollback,
  readPersistedHistory,
  readPersistedScrollback,
} from "../../_lib/hydrate";

export const runtime = "nodejs";

interface RouteParams {
  params: Promise<{ id: string }>;
}

interface SnapshotPostBody {
  scrollback?: unknown;
  history?: unknown;
  /**
   * When true, flip the `terminal_sessions` row's `status` to `"suspended"`
   * so `ensureTerminalHydration()` can label it as needing a respawn on
   * next boot. The PTY itself is NOT killed — for that the caller must use
   * DELETE /api/vibo/terminal/[id].
   */
  suspend?: unknown;
}

export async function GET(_req: Request, { params }: RouteParams) {
  const { id } = await params;
  if (!id) {
    return NextResponse.json(
      { ok: false, message: "session id required" },
      { status: 400 }
    );
  }

  try {
    const manager = getTerminalSessionManager();
    const live = manager.get(id);

    const inMemoryScrollback = manager.scrollback(id);
    const inMemoryHistory = manager.commandHistory(id);

    if (live && (inMemoryScrollback || inMemoryHistory.length > 0)) {
      return NextResponse.json({
        ok: true,
        scrollback: inMemoryScrollback,
        history: inMemoryHistory,
      });
    }

    // Fall back to the durable snapshot on disk / in SQLite.
    const [diskScrollback, diskHistory] = await Promise.all([
      readPersistedScrollback(id),
      readPersistedHistory(id),
    ]);

    let scrollback = diskScrollback;
    let history = diskHistory;

    if (!scrollback || history.length === 0) {
      try {
        const registry = await getRepositoryRegistry();
        const row = await registry.terminalSessions.findById(id);
        if (row) {
          if (!scrollback) scrollback = row.scrollback_buffer;
          if (history.length === 0) history = row.command_history;
        }
      } catch {
        /* no db — use whatever we have */
      }
    }

    return NextResponse.json({ ok: true, scrollback, history });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json(
      { ok: false, message, scrollback: "", history: [] },
      { status: 500 }
    );
  }
}

/**
 * POST /api/vibo/terminal/[id]/snapshot
 *
 * Persist a scrollback + command-history snapshot WITHOUT killing the PTY.
 * This is the "detach" path from `TerminalAdapter.detach()`; it exists so
 * route changes, tab switches, and component re-keys can save state and
 * let the PTY keep running. The user-visible "Close session" button still
 * hits DELETE /api/vibo/terminal/[id].
 *
 * Body:
 *   {
 *     scrollback?: string,   // xterm-addon-serialize blob
 *     history?: string[],    // last commands captured by the session mgr
 *     suspend?: boolean      // flip status to "suspended" in SQLite
 *   }
 */
export async function POST(req: Request, { params }: RouteParams) {
  const { id } = await params;
  if (!id) {
    return NextResponse.json(
      { ok: false, message: "session id required" },
      { status: 400 }
    );
  }

  let body: SnapshotPostBody = {};
  try {
    body = (await req.json()) as SnapshotPostBody;
  } catch {
    // empty body is fine
  }

  const scrollback =
    typeof body.scrollback === "string" ? body.scrollback : null;
  const history = Array.isArray(body.history)
    ? body.history.filter((entry): entry is string => typeof entry === "string")
    : null;
  const suspend = body.suspend === true;

  try {
    const manager = getTerminalSessionManager();
    // Mirror whatever the client sent into the in-memory pool so that the
    // next `snapshot()` GET on the same session — whether from a remount
    // or a sibling tab — sees the freshest bytes without waiting for disk.
    if (scrollback !== null) {
      try {
        manager.replaceScrollback(id, scrollback);
      } catch {
        /* manager may not know this id after a restart; durable write below is enough */
      }
      await persistSessionScrollback(id, scrollback);
    }
    if (history && history.length > 0) {
      await persistSessionHistory(id, history);
    }

    if (suspend || scrollback !== null || (history && history.length > 0)) {
      try {
        const registry = await getRepositoryRegistry();
        await registry.terminalSessions.update(id, {
          status: suspend ? "suspended" : undefined,
          scrollback_buffer: scrollback ?? undefined,
          command_history: history ?? undefined,
          last_active_at: new Date().toISOString(),
        });
      } catch {
        // Best-effort persistence; the disk snapshot is the authoritative copy.
      }
    }

    return NextResponse.json({
      ok: true,
      suspended: suspend,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ ok: false, message }, { status: 500 });
  }
}

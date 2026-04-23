/**
 * POST /api/vibo/terminal/[id]/input
 *
 * Write stdin data to a running terminal, or resize the PTY. The body
 * accepts either:
 *   { data: string }                       — stdin bytes
 *   { resize: { cols: number, rows: number } } — resize hint
 *
 * A single endpoint is used so the client only needs one adapter method
 * for both concerns (matches the IPC shape on the desktop side).
 */

import { NextResponse } from "next/server";

import { getTerminalSessionManager } from "@vibonitor/runtime/node/terminal-session-manager";

export const runtime = "nodejs";

interface RouteParams {
  params: Promise<{ id: string }>;
}

interface InputBody {
  data?: unknown;
  resize?: { cols?: unknown; rows?: unknown } | unknown;
}

export async function POST(req: Request, { params }: RouteParams) {
  const { id } = await params;
  if (!id) {
    return NextResponse.json(
      { ok: false, message: "session id required" },
      { status: 400 }
    );
  }

  let body: InputBody;
  try {
    body = (await req.json()) as InputBody;
  } catch {
    return NextResponse.json(
      { ok: false, message: "Invalid JSON body." },
      { status: 400 }
    );
  }

  const manager = getTerminalSessionManager();

  try {
    if (typeof body.data === "string") {
      manager.write(id, body.data);
    }
    if (body.resize && typeof body.resize === "object") {
      const r = body.resize as { cols?: unknown; rows?: unknown };
      if (
        typeof r.cols === "number" &&
        Number.isFinite(r.cols) &&
        typeof r.rows === "number" &&
        Number.isFinite(r.rows)
      ) {
        manager.resize(id, Math.floor(r.cols), Math.floor(r.rows));
      }
    }
    return NextResponse.json({ ok: true });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json(
      { ok: false, message },
      { status: 404 }
    );
  }
}

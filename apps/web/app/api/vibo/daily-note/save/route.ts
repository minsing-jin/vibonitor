/**
 * POST /api/vibo/daily-note/save
 *
 * Persist the markdown of the current daily note to the workspace
 * filesystem. The file is the SSOT for daily notes; SQLite only
 * indexes it (future migration) — so this route writes directly to
 * `.vibomonitor/today.md` at the monorepo root.
 *
 * Request body shape:
 *   { date: string, markdown: string }
 *
 * Write-enable semantics (see `lib/write-flags.ts`):
 *   - `VIBO_LOCAL_WRITE_ENABLED` (default **true**) gates this route.
 *   - `VIBO_WRITE_ENABLED` (legacy) still wins if explicitly set.
 * When writes are disabled we return a dry-run patch-style response
 * so the UI still shows a checkmark without touching disk.
 */

import { NextResponse } from "next/server";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { isLocalWriteEnabled } from "../../../../../lib/write-flags";

export const runtime = "nodejs";

interface SaveBody {
  date?: unknown;
  markdown?: unknown;
  /** Optional override — defaults to `.vibomonitor/today.md` */
  relativePath?: unknown;
}

function resolveWorkspaceRoot(): string {
  // apps/web runs from `apps/web/`. The monorepo root is two levels up.
  return path.resolve(process.cwd(), "..", "..");
}

export async function POST(req: Request) {
  let body: SaveBody;
  try {
    body = (await req.json()) as SaveBody;
  } catch {
    return NextResponse.json({ ok: false, message: "Invalid JSON body." }, { status: 400 });
  }

  const markdown = typeof body.markdown === "string" ? body.markdown : "";
  const date =
    typeof body.date === "string" && body.date.length > 0
      ? body.date
      : new Date().toISOString().slice(0, 10);
  const relative =
    typeof body.relativePath === "string" && body.relativePath.length > 0
      ? body.relativePath
      : ".vibomonitor/today.md";

  const root = resolveWorkspaceRoot();
  const target = path.resolve(root, relative);
  // Safety check: refuse traversal outside the workspace.
  if (!target.startsWith(root + path.sep) && target !== root) {
    return NextResponse.json(
      { ok: false, message: "path escapes workspace root" },
      { status: 400 }
    );
  }

  if (!isLocalWriteEnabled()) {
    return NextResponse.json({
      ok: true,
      mode: "dry-run",
      date,
      path: relative,
      patch: `--- ${relative}\n+++ ${relative}\n${markdown}`,
    });
  }

  try {
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, markdown, "utf-8");
    return NextResponse.json({ ok: true, mode: "write", date, path: relative });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ ok: false, message }, { status: 500 });
  }
}

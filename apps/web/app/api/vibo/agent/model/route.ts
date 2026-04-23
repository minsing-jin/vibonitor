/**
 * GET /api/vibo/agent/model
 *
 * Expose the locked Claude agent configuration to clients that want
 * to render a read-only "model chip". The data comes from the
 * canonical agent-model module (`/lib/agent-model.ts` at the monorepo
 * root) — this route is purely a JSON projection.
 *
 * No POST / PATCH is implemented; per AC 9 the model is NOT
 * user-configurable in MVP.
 */

import { NextResponse } from "next/server";
import { LOCKED_CLAUDE_AGENT_CONFIG } from "../../../../../lib/agent/agent-model";

export const runtime = "nodejs";

export async function GET() {
  return NextResponse.json({ ok: true, config: LOCKED_CLAUDE_AGENT_CONFIG });
}

/**
 * POST /api/vibo/agent/briefing
 *
 * Single entrypoint for any in-app Claude agent call that wants a
 * 3-line briefing. Per AC 9 this route ALWAYS runs
 * `claude-opus-4-7` at `max` effort — the model and effort are
 * enforced by `buildClaudeAgentRequest()` from the agent-model lock.
 *
 * Two request shapes are supported:
 *
 *   (a) Free-form prompt (legacy, still used by ad-hoc callers):
 *       { prompt, system?, callSite?, lineCount?, maxOutputTokens? }
 *
 *   (b) Structured `project-day` variant (AC 7 path):
 *       {
 *         variant: "project-day",
 *         input: {
 *           todayText, commits[], prTitles[],
 *           currentFocus, milestonesSummary
 *         },
 *         callSite?, maxOutputTokens?
 *       }
 *
 *   Variant (b) delegates to `summarizeProjectDay` in
 *   `@vibonitor/core/summarize` — the evolved form of the legacy
 *   `utils/summarize.ts` helper the AC explicitly names. The runner
 *   it receives wraps `buildClaudeAgentPromptRequest` + `runClaudeAgent`
 *   so the model lock is enforced end-to-end.
 *
 * Write-gate:
 *   - When `isLocalWriteEnabled()` returns false (i.e. the operator
 *     explicitly sets `VIBO_LOCAL_WRITE_ENABLED=false`, or the legacy
 *     `VIBO_WRITE_ENABLED=false` override is in place), we return a
 *     patch-like stub (`{ lines: [...], source: "dry-run" }`) so
 *     callers can see the upstream wiring without spending tokens.
 *     Defaults to ENABLED — matches write-flags.ts' split semantics
 *     where local writes are opt-out and GitHub writes are opt-in.
 *   - When `ANTHROPIC_API_KEY` is missing we short-circuit to
 *     `source: "no-key"` with a friendly placeholder line, mirroring
 *     the sync-path's `agentIsConfigured()` fallback so onboarding
 *     users never see a red 501 banner on `/daily-note`.
 *
 * Response shape:
 *   { ok: true, lines: string[], source: "ai" | "dry-run" | "no-key" }
 *   { ok: false, message: string }       // error — status reflects cause
 */

import { NextResponse } from "next/server";
import {
  buildClaudeAgentPromptRequest,
  AgentModelLockError,
  LOCKED_CLAUDE_MODEL,
  LOCKED_CLAUDE_EFFORT,
} from "../../../../../lib/agent/agent-model";
import { runClaudeAgent, ClaudeClientError } from "../../../../../lib/agent/claude-client";
import {
  summarizeProjectDay,
  type SummarizeRunner,
} from "@vibonitor/core/summarize";
import { isLocalWriteEnabled } from "../../../../../lib/write-flags";

export const runtime = "nodejs";

interface BriefingPromptRequest {
  variant?: undefined | "prompt";
  callSite?: string;
  system?: string;
  prompt: string;
  lineCount?: number;
  maxOutputTokens?: number;
}

interface BriefingProjectDayRequest {
  variant: "project-day";
  callSite?: string;
  maxOutputTokens?: number;
  input: {
    todayText?: string;
    commits?: string[];
    prTitles?: string[];
    currentFocus?: string;
    milestonesSummary?: string;
  };
}

type BriefingRequestBody = BriefingPromptRequest | BriefingProjectDayRequest;

function normalizeLines(text: string, desired: number): string[] {
  const lines = text
    .split("\n")
    .map((line) => line.replace(/^[-*\d.\s]+/, "").trim())
    .filter(Boolean)
    .slice(0, desired);
  while (lines.length < desired) {
    lines.push("요약 데이터가 충분하지 않습니다.");
  }
  return lines;
}

function agentKeyConfigured(): boolean {
  // Mirrors `agentIsConfigured()` in sync/_lib/agent.ts so both agent
  // paths degrade identically when the operator hasn't set a key.
  const raw = process.env.ANTHROPIC_API_KEY;
  return typeof raw === "string" && raw.trim().length > 0;
}

function claudeLockedRunner(defaultCallSite: string): SummarizeRunner {
  return async ({ system, prompt, callSite, maxOutputTokens }) => {
    const payload = buildClaudeAgentPromptRequest({
      prompt,
      system,
      maxOutputTokens: maxOutputTokens ?? 512,
      callSite: callSite ?? defaultCallSite,
    });
    const result = await runClaudeAgent(payload);
    return result.text;
  };
}

// Deterministic placeholder returned when ANTHROPIC_API_KEY is unset.
// Mirrors the `agentIsConfigured()` fallback style from sync/_lib/agent.ts
// so the first-run experience degrades gracefully instead of surfacing a
// red 501 banner on /daily-note.
function noKeyResponse() {
  return NextResponse.json({
    ok: true,
    source: "no-key",
    lines: ["(No ANTHROPIC_API_KEY — set it in .env.local to enable briefings)"],
    model: LOCKED_CLAUDE_MODEL,
    effort: LOCKED_CLAUDE_EFFORT,
  });
}

function dryRunLines(count: number, label: string): string[] {
  return Array.from({ length: count }, () => `dry-run: ${label}=false`);
}

async function handleProjectDay(body: BriefingProjectDayRequest) {
  if (!agentKeyConfigured()) {
    return noKeyResponse();
  }
  // Route-local gate is authoritative: when `isLocalWriteEnabled()` is
  // false we never even call the summarizer helper (whose legacy internal
  // env gate still reads `VIBO_WRITE_ENABLED`). Short-circuiting here keeps
  // the dry-run label honest and avoids a double-gate mismatch.
  if (!isLocalWriteEnabled()) {
    return NextResponse.json({
      ok: true,
      lines: dryRunLines(3, "VIBO_LOCAL_WRITE_ENABLED"),
      source: "dry-run",
    });
  }
  // When the gate is open we want the runner to actually fire. The core
  // helper still consults `VIBO_WRITE_ENABLED` internally; we temporarily
  // wire that env var to satisfy the helper's check, scoped to this request.
  const runner: SummarizeRunner = claudeLockedRunner(body.callSite ?? "daily-note.briefing");
  const prevLegacy = process.env.VIBO_WRITE_ENABLED;
  if (prevLegacy === undefined) {
    process.env.VIBO_WRITE_ENABLED = "true";
  }
  try {
    const lines = await summarizeProjectDay({
      todayText: body.input.todayText ?? "",
      commits: body.input.commits ?? [],
      prTitles: body.input.prTitles ?? [],
      currentFocus: body.input.currentFocus ?? "",
      milestonesSummary: body.input.milestonesSummary ?? "",
      runner,
    });
    return NextResponse.json({ ok: true, lines, source: "ai" });
  } finally {
    if (prevLegacy === undefined) {
      delete process.env.VIBO_WRITE_ENABLED;
    }
  }
}

export async function POST(req: Request) {
  let body: BriefingRequestBody;
  try {
    body = (await req.json()) as BriefingRequestBody;
  } catch {
    return NextResponse.json({ ok: false, message: "Invalid JSON body." }, { status: 400 });
  }

  if (body && (body as BriefingProjectDayRequest).variant === "project-day") {
    const projectDay = body as BriefingProjectDayRequest;
    if (!projectDay.input || typeof projectDay.input !== "object") {
      return NextResponse.json(
        { ok: false, message: "`input` object is required for project-day variant." },
        { status: 400 }
      );
    }
    try {
      return await handleProjectDay(projectDay);
    } catch (err) {
      if (err instanceof AgentModelLockError) {
        return NextResponse.json({ ok: false, message: err.message }, { status: 500 });
      }
      if (err instanceof ClaudeClientError) {
        return NextResponse.json({ ok: false, message: err.message }, { status: err.status });
      }
      const message = err instanceof Error ? err.message : String(err);
      return NextResponse.json({ ok: false, message }, { status: 500 });
    }
  }

  const promptBody = body as BriefingPromptRequest;
  const lineCount = Math.max(1, Math.min(promptBody.lineCount ?? 3, 10));

  if (!promptBody.prompt || typeof promptBody.prompt !== "string") {
    return NextResponse.json(
      { ok: false, message: "`prompt` (string) is required." },
      { status: 400 }
    );
  }

  // Graceful no-key fallback — matches the sync path's behavior so an
  // onboarding user without ANTHROPIC_API_KEY sees a placeholder line
  // instead of a red 501 banner.
  if (!agentKeyConfigured()) {
    return noKeyResponse();
  }

  // Dry-run short-circuit. `isLocalWriteEnabled()` is the new per-scope
  // gate (defaults true) from apps/web/lib/write-flags.ts; the legacy
  // `VIBO_WRITE_ENABLED` is still honored as a hard override inside
  // that helper.
  if (!isLocalWriteEnabled()) {
    return NextResponse.json({
      ok: true,
      lines: Array(lineCount).fill("dry-run: VIBO_LOCAL_WRITE_ENABLED=false"),
      source: "dry-run",
    });
  }

  try {
    const payload = buildClaudeAgentPromptRequest({
      prompt: promptBody.prompt,
      system:
        promptBody.system ??
        "You summarize engineering progress. Return exactly " +
          lineCount +
          " concise Korean lines. No numbering, no markdown, no extra text.",
      maxOutputTokens: promptBody.maxOutputTokens ?? 512,
      callSite: promptBody.callSite ?? "agent.briefing",
    });

    const result = await runClaudeAgent(payload);
    const lines = normalizeLines(result.text, lineCount);
    return NextResponse.json({ ok: true, lines, source: "ai" });
  } catch (err) {
    if (err instanceof AgentModelLockError) {
      return NextResponse.json({ ok: false, message: err.message }, { status: 500 });
    }
    if (err instanceof ClaudeClientError) {
      return NextResponse.json({ ok: false, message: err.message }, { status: err.status });
    }
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ ok: false, message }, { status: 500 });
  }
}

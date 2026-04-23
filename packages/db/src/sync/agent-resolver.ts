/**
 * Agent-driven 3-way merge resolver.
 *
 * Given a `ThreeWayTriple` + entity metadata, produce a summary +
 * 3–4 merge proposals that the UI can show the user.
 *
 * Guardrails (AC 9):
 *   - The Claude model and effort are pinned by `lib/agent-model.ts`.
 *     We inject `buildClaudeAgentRequest` + `runClaudeAgent` rather than
 *     import them directly so this package stays monorepo-root free.
 *   - One proposal MUST preserve the local version unchanged.
 *   - One proposal MUST preserve the remote version unchanged.
 *   - The remaining 1–2 proposals are creative merges emitted by the
 *     agent. When the agent fails or returns unparsable JSON the
 *     resolver falls back to a deterministic "union" merge that
 *     concatenates local + remote with a clear separator. This keeps
 *     the UX non-blocking even without the API key configured.
 */

import type { ThreeWayTriple } from "./three-way-merge";

// Minimal duck-type for the Claude agent request builder. Declared
// here so the package does not have to import `lib/agent-model.ts`.
export interface AgentRequestPayload {
  model: string;
  effort: string;
  system?: string;
  messages: ReadonlyArray<{ role: "user" | "assistant"; content: string }>;
  maxOutputTokens?: number;
  callSite?: string;
}

export interface AgentRequestBuilder {
  (init: {
    system?: string;
    messages: ReadonlyArray<{ role: "user" | "assistant"; content: string }>;
    maxOutputTokens?: number;
    callSite?: string;
  }): AgentRequestPayload;
}

export interface AgentCompletionResult {
  text: string;
}

export interface AgentRunner {
  (payload: AgentRequestPayload): Promise<AgentCompletionResult>;
}

export interface ResolverProposal {
  id: string;
  title: string;
  rationale: string;
  content: string;
}

export interface ResolverResult {
  summary: string;
  proposals: ResolverProposal[];
  agentEcho?: string;
}

export interface ResolveConflictArgs {
  entityType: string;
  entityId: string;
  /** Free-form label for the entity (e.g. issue title). */
  entityLabel: string;
  triple: ThreeWayTriple;
  /** Extra context for the agent (e.g. "GitHub issue body"). */
  context?: string;
}

export interface ConflictResolverDeps {
  buildRequest: AgentRequestBuilder;
  runAgent: AgentRunner;
  /** Optional sink for observability — receives the final result before return. */
  onResult?: (args: ResolveConflictArgs, result: ResolverResult) => void;
  /** Optional console / logger for warnings. */
  logger?: { warn?: (msg: string) => void };
}

const SYSTEM_PROMPT = `You are Vibonitor's 3-way merge assistant for GitHub issue content.
Given a common ANCESTOR (base), a LOCAL version, and a REMOTE version that both diverged from the ancestor,
propose 3-4 merge options for the user to pick from. You MUST return strict JSON that matches this shape:
{
  "summary": string,
  "proposals": [
    { "id": string, "title": string, "rationale": string, "content": string }
  ]
}

Rules:
- Return ONLY the JSON object. No prose, no markdown fences.
- Always include exactly one proposal whose id is "keep_local" and whose content is the LOCAL version verbatim.
- Always include exactly one proposal whose id is "accept_remote" and whose content is the REMOTE version verbatim.
- The remaining 1-2 proposals MUST reconcile both sides. Prefer keeping the user's intent from both sides visible; do not silently drop content.
- Keep titles under 60 characters.
- rationale should be 1-3 sentences explaining when the user would pick this proposal.`;

function stripJsonFence(text: string): string {
  const trimmed = text.trim();
  if (!trimmed.startsWith("```")) return trimmed;
  // Drop leading fence (```json or ```) and trailing fence.
  return trimmed
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/```$/i, "")
    .trim();
}

function safeJsonParse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    const trimmed = stripJsonFence(text);
    try {
      return JSON.parse(trimmed);
    } catch {
      // Try to locate the first {...} object.
      const match = trimmed.match(/\{[\s\S]*\}/);
      if (match) {
        try {
          return JSON.parse(match[0]);
        } catch {
          return null;
        }
      }
      return null;
    }
  }
}

function coerceProposal(raw: unknown, index: number): ResolverProposal | null {
  if (!raw || typeof raw !== "object") return null;
  const candidate = raw as Record<string, unknown>;
  const id = typeof candidate.id === "string" && candidate.id ? candidate.id : `proposal_${index + 1}`;
  const title = typeof candidate.title === "string" && candidate.title ? candidate.title : `Option ${index + 1}`;
  const rationale = typeof candidate.rationale === "string" ? candidate.rationale : "";
  const content = typeof candidate.content === "string" ? candidate.content : "";
  if (!content) return null;
  return { id, title, rationale, content };
}

function validateAndNormalize(
  triple: ThreeWayTriple,
  parsed: unknown,
  fallback: ResolverResult
): ResolverResult {
  if (!parsed || typeof parsed !== "object") return fallback;
  const record = parsed as Record<string, unknown>;
  const summary =
    typeof record.summary === "string" && record.summary.trim().length > 0
      ? record.summary
      : fallback.summary;
  const rawProposals = Array.isArray(record.proposals) ? record.proposals : [];
  const proposals: ResolverProposal[] = [];
  for (let i = 0; i < rawProposals.length; i++) {
    const p = coerceProposal(rawProposals[i], i);
    if (p) proposals.push(p);
  }
  // Ensure keep_local + accept_remote exist and point at verbatim content.
  const keepLocalIdx = proposals.findIndex((p) => p.id === "keep_local");
  if (keepLocalIdx === -1) {
    proposals.unshift({
      id: "keep_local",
      title: "Keep the local version",
      rationale:
        "Discard the remote changes and keep the local copy verbatim. Useful when the remote was edited by mistake.",
      content: triple.local,
    });
  } else {
    // Force the content to match local exactly so the agent cannot drift.
    proposals[keepLocalIdx] = {
      ...proposals[keepLocalIdx],
      content: triple.local,
    };
  }
  const acceptRemoteIdx = proposals.findIndex((p) => p.id === "accept_remote");
  if (acceptRemoteIdx === -1) {
    proposals.push({
      id: "accept_remote",
      title: "Accept the remote version",
      rationale:
        "Discard the local changes and accept the remote copy verbatim. Useful when the remote contains authoritative updates.",
      content: triple.remote,
    });
  } else {
    proposals[acceptRemoteIdx] = {
      ...proposals[acceptRemoteIdx],
      content: triple.remote,
    };
  }
  if (proposals.length === 0) return fallback;
  // Keep at most 4 proposals to honor the AC.
  return {
    summary,
    proposals: proposals.slice(0, 4),
    agentEcho: fallback.agentEcho,
  };
}

function deterministicFallback(args: ResolveConflictArgs): ResolverResult {
  const { triple } = args;
  const unionContent =
    triple.local.trim() === triple.remote.trim()
      ? triple.local
      : `${triple.local}\n\n<!-- vibonitor:union-merge -->\n\n${triple.remote}`;
  return {
    summary: `The local and remote versions of "${args.entityLabel}" both diverged from the last known sync point. The agent was unavailable, so a deterministic fallback is shown.`,
    proposals: [
      {
        id: "keep_local",
        title: "Keep the local version",
        rationale:
          "Discard the remote changes and keep the local copy verbatim. Use when the remote was edited by mistake.",
        content: triple.local,
      },
      {
        id: "accept_remote",
        title: "Accept the remote version",
        rationale:
          "Discard the local changes and accept the remote copy verbatim. Use when the remote is authoritative.",
        content: triple.remote,
      },
      {
        id: "union",
        title: "Union: append remote below local",
        rationale:
          "Keep both sides visible with a separator so you can manually reconcile them later.",
        content: unionContent,
      },
    ],
  };
}

function buildUserPrompt(args: ResolveConflictArgs): string {
  const { triple } = args;
  return [
    `Entity type: ${args.entityType}`,
    `Entity id: ${args.entityId}`,
    `Entity label: ${args.entityLabel}`,
    args.context ? `Context: ${args.context}` : null,
    "",
    "=== BASE (last synced ancestor) ===",
    triple.base || "(empty)",
    "",
    "=== LOCAL (on disk) ===",
    triple.local || "(empty)",
    "",
    "=== REMOTE (currently on GitHub) ===",
    triple.remote || "(empty)",
    "",
    "Return the merge JSON now.",
  ]
    .filter((line) => line !== null)
    .join("\n");
}

export async function resolveConflictWithAgent(
  args: ResolveConflictArgs,
  deps: ConflictResolverDeps
): Promise<ResolverResult> {
  const fallback = deterministicFallback(args);
  try {
    const payload = deps.buildRequest({
      system: SYSTEM_PROMPT,
      messages: [{ role: "user", content: buildUserPrompt(args) }],
      maxOutputTokens: 4096,
      callSite: "conflict-merge-resolver",
    });
    const result = await deps.runAgent(payload);
    const parsed = safeJsonParse(result.text);
    const normalized = validateAndNormalize(args.triple, parsed, {
      ...fallback,
      agentEcho: result.text,
    });
    deps.onResult?.(args, normalized);
    return normalized;
  } catch (err) {
    deps.logger?.warn?.(
      `[agent-resolver] fallback used: ${err instanceof Error ? err.message : String(err)}`
    );
    deps.onResult?.(args, fallback);
    return fallback;
  }
}

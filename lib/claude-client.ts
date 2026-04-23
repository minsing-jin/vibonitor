/**
 * Claude client shared by both the legacy (/app) and workspace
 * (apps/web) briefing routes.
 *
 * Talks to the Anthropic Messages API over plain fetch so this module
 * compiles without an installed `@anthropic-ai/sdk` — we reach the
 * same public endpoint the SDK wraps. Callers MUST route through
 * `buildClaudeAgentRequest()` from the agent-model lock (AC 9); this
 * client enforces the lock a second time defensively.
 */

import {
  assertLockedClaudeEffort,
  assertLockedClaudeModel,
  LOCKED_CLAUDE_EFFORT,
  LOCKED_CLAUDE_MODEL,
  type ClaudeAgentRequestPayload,
} from "@/lib/agent-model";

const ANTHROPIC_API_URL = "https://api.anthropic.com/v1/messages";
const ANTHROPIC_API_VERSION = "2023-06-01";

export interface ClaudeCompletionResult {
  text: string;
  modelEcho?: string;
  stopReason?: string;
}

export class ClaudeClientError extends Error {
  readonly status: number;
  constructor(message: string, status = 500) {
    super(message);
    this.name = "ClaudeClientError";
    this.status = status;
  }
}

function getApiKey(): string {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) {
    throw new ClaudeClientError("ANTHROPIC_API_KEY is not configured.", 501);
  }
  return key;
}

function thinkingBudgetFor(effort: string): number {
  switch (effort) {
    case "max":
      return 8192;
    default:
      throw new ClaudeClientError(`Unknown effort tier "${effort}".`);
  }
}

export async function runClaudeAgent(
  payload: ClaudeAgentRequestPayload
): Promise<ClaudeCompletionResult> {
  assertLockedClaudeModel(payload.model);
  assertLockedClaudeEffort(payload.effort);
  const apiKey = getApiKey();

  // Anthropic requires `max_tokens > budget_tokens` when extended
  // thinking is enabled, so we floor the output allocation at
  // budget + 1024 even if the caller asked for less.
  const thinkingBudget = thinkingBudgetFor(LOCKED_CLAUDE_EFFORT);
  const requestedMax = payload.maxOutputTokens ?? 2048;
  const maxTokens = Math.max(requestedMax, thinkingBudget + 1024);

  const body = {
    model: LOCKED_CLAUDE_MODEL,
    max_tokens: maxTokens,
    system: payload.system ?? undefined,
    thinking: {
      type: "enabled" as const,
      budget_tokens: thinkingBudget,
    },
    messages: payload.messages.map((m) => ({
      role: m.role,
      content: m.content,
    })),
  };

  const res = await fetch(ANTHROPIC_API_URL, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": ANTHROPIC_API_VERSION,
    },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    let details = "";
    try {
      const err = (await res.json()) as { error?: { message?: string } };
      if (err.error?.message) details = `: ${err.error.message}`;
    } catch {
      // ignore
    }
    throw new ClaudeClientError(`Claude API error (${res.status})${details}`, res.status);
  }

  interface AnthropicResponse {
    model?: string;
    stop_reason?: string;
    content: Array<{ type: string; text?: string }>;
  }
  const data = (await res.json()) as AnthropicResponse;
  const text = (data.content ?? [])
    .filter((block) => block.type === "text")
    .map((block) => block.text ?? "")
    .join("\n")
    .trim();

  return { text, modelEcho: data.model, stopReason: data.stop_reason };
}

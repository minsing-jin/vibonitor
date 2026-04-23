/**
 * Bridge the agent-model lock + Claude client into the db-layer
 * `resolveConflictWithAgent` helper.
 *
 * The `@vibonitor/db` package does not depend on the monorepo-root
 * `lib/agent-model.ts` (by design — keeping packages/** free of the
 * root import). We wire the two sides together from the web app,
 * which already imports both.
 */

import {
  resolveConflictWithAgent,
  type ConflictResolverDeps,
  type ResolveConflictArgs,
  type ResolverResult,
} from "@vibonitor/db/sync";

import {
  buildClaudeAgentRequest,
} from "../../../../../lib/agent/agent-model";
import {
  runClaudeAgent,
  ClaudeClientError,
} from "../../../../../lib/agent/claude-client";

const logger = {
  warn(msg: string) {
    // Observable from the dev server logs and from platform log sinks.
    // Intentionally `console.warn` — no structured logger available yet.
    console.warn(msg);
  },
};

/**
 * Feature flag: if `ANTHROPIC_API_KEY` is missing we always fall back
 * to the deterministic merge so dev setups without credentials still
 * see a working UI.
 */
export function agentIsConfigured(): boolean {
  return Boolean(process.env.ANTHROPIC_API_KEY);
}

const deps: ConflictResolverDeps = {
  buildRequest: (init) => {
    const payload = buildClaudeAgentRequest(init);
    return {
      model: payload.model,
      effort: payload.effort,
      system: payload.system,
      messages: payload.messages,
      maxOutputTokens: payload.maxOutputTokens,
      callSite: payload.callSite,
    };
  },
  runAgent: async (payload) => {
    if (!agentIsConfigured()) {
      throw new ClaudeClientError(
        "ANTHROPIC_API_KEY is not configured; falling back to deterministic merge.",
        501
      );
    }
    return runClaudeAgent({
      model: payload.model as "claude-opus-4-7",
      effort: payload.effort as "max",
      system: payload.system,
      messages: payload.messages,
      maxOutputTokens: payload.maxOutputTokens,
      callSite: payload.callSite,
    });
  },
  logger,
  onResult(args, result) {
    console.log(
      `[vibonitor.sync] agent merge for ${args.entityType}:${args.entityId} → ${result.proposals.length} proposals (summary length ${result.summary.length})`
    );
  },
};

export async function runAgentMerge(
  args: ResolveConflictArgs
): Promise<ResolverResult> {
  return resolveConflictWithAgent(args, deps);
}

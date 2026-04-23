/**
 * Agent-model lock re-export for the apps/web Next.js app.
 *
 * The single source of truth lives at `/lib/agent-model.ts` (top-level
 * monorepo module, per AC 9 guardrail). That module is shared by both
 * the top-level Next.js app and this workspace-scoped app; we re-export
 * instead of copy-pasting so every call site sees the same `readonly`
 * constants and the same `AgentModelLockError` class identity.
 *
 * Do not copy / extend this module. If the lock ever needs to change,
 * delete the top-level `lib/agent-model.ts` — that is the documented
 * way out.
 */

export {
  LOCKED_CLAUDE_MODEL,
  LOCKED_CLAUDE_EFFORT,
  LOCKED_CLAUDE_DISPLAY_LABEL,
  MODEL_PICKER_ENABLED,
  LOCKED_CLAUDE_AGENT_CONFIG,
  AgentModelLockError,
  assertLockedClaudeModel,
  assertLockedClaudeEffort,
  buildClaudeAgentRequest,
  buildClaudeAgentPromptRequest,
  type LockedClaudeAgentConfig,
  type LockedClaudeModel,
  type LockedClaudeEffort,
  type ClaudeAgentRequestInit,
  type ClaudeAgentRequestPayload,
} from "../../../../lib/agent-model";

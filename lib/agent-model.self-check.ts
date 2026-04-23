/**
 * Self-check for the agent-model lock (AC 9).
 *
 * This file runs its assertions at *import time* so that any build pipeline
 * that loads `lib/agent-model.ts` alongside this self-check will hard-fail
 * if someone accidentally changes the locked model / effort / picker flag.
 *
 * It is intentionally a standalone file rather than a test framework suite so
 * Vibonitor can enforce the guard without adding a test runner dependency
 * before MVP. To run it manually:
 *
 *   tsx lib/agent-model.self-check.ts
 *
 * CI can import it from any bootstrap file to get the same effect.
 */

import {
  AgentModelLockError,
  LOCKED_CLAUDE_AGENT_CONFIG,
  LOCKED_CLAUDE_EFFORT,
  LOCKED_CLAUDE_MODEL,
  MODEL_PICKER_ENABLED,
  assertLockedClaudeEffort,
  assertLockedClaudeModel,
  buildClaudeAgentPromptRequest,
  buildClaudeAgentRequest,
} from "@/lib/agent-model";

function invariant(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(`[agent-model.self-check] invariant failed: ${message}`);
  }
}

// 1. Locked constants are exactly the seed-supplement values.
invariant(LOCKED_CLAUDE_MODEL === "claude-opus-4-7", `expected claude-opus-4-7, got ${LOCKED_CLAUDE_MODEL}`);
invariant(LOCKED_CLAUDE_EFFORT === "max", `expected max effort, got ${LOCKED_CLAUDE_EFFORT}`);
invariant(MODEL_PICKER_ENABLED === false, "model picker must be disabled in MVP");

// 2. The canonical descriptor is frozen and matches the constants.
invariant(Object.isFrozen(LOCKED_CLAUDE_AGENT_CONFIG), "LOCKED_CLAUDE_AGENT_CONFIG must be frozen");
invariant(LOCKED_CLAUDE_AGENT_CONFIG.model === LOCKED_CLAUDE_MODEL, "config.model drift");
invariant(LOCKED_CLAUDE_AGENT_CONFIG.effort === LOCKED_CLAUDE_EFFORT, "config.effort drift");
invariant(LOCKED_CLAUDE_AGENT_CONFIG.pickerEnabled === MODEL_PICKER_ENABLED, "config.pickerEnabled drift");

// 3. Asserts reject wrong values.
let sawModelError = false;
try {
  assertLockedClaudeModel("claude-haiku-4-5");
} catch (err) {
  sawModelError = err instanceof AgentModelLockError;
}
invariant(sawModelError, "assertLockedClaudeModel must reject non-locked models");

let sawEffortError = false;
try {
  assertLockedClaudeEffort("low");
} catch (err) {
  sawEffortError = err instanceof AgentModelLockError;
}
invariant(sawEffortError, "assertLockedClaudeEffort must reject non-max effort");

// 4. Happy-path build routes through the lock unchanged.
const payload = buildClaudeAgentRequest({
  system: "test-system",
  messages: [{ role: "user", content: "hello" }],
  callSite: "self-check",
});
invariant(payload.model === LOCKED_CLAUDE_MODEL, "build leaked non-locked model");
invariant(payload.effort === LOCKED_CLAUDE_EFFORT, "build leaked non-locked effort");
invariant(Object.isFrozen(payload), "built payload must be frozen");

const promptPayload = buildClaudeAgentPromptRequest({ prompt: "hi", callSite: "self-check" });
invariant(promptPayload.model === LOCKED_CLAUDE_MODEL, "prompt-build leaked non-locked model");
invariant(promptPayload.messages.length === 1, "prompt-build must produce a single user message");

// 5. Payload type does NOT allow caller-supplied model/effort (compile-time
//    guarantee — enforced by TS types above; this runtime check is a smoke
//    test that the shape remains as expected).
invariant(!("modelOverride" in payload), "payload must not carry an override channel");

// eslint-disable-next-line no-console
console.log("[agent-model.self-check] OK — claude-opus-4-7 @ max, picker disabled");

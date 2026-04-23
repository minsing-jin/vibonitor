/**
 * Vibonitor In-App Agent Model Lock (AC 9)
 * ----------------------------------------
 * Every Claude Code / in-app Claude agent invocation in Vibonitor MUST run
 * `claude-opus-4-7` at maximum effort. This is a hard MVP constraint derived
 * from the seed supplement — see `.ouroboros/seed-supplement.md` (Gap E).
 *
 * This module is the SINGLE source of truth for:
 *   - the Claude model identifier used by any in-app agent path
 *   - the reasoning / thinking effort tier ("max")
 *   - the runtime assertion that prevents silent downgrades
 *
 * Design notes:
 *   - The constants are `readonly` / `as const` and are exported directly so
 *     UI / API layers can render them as a read-only chip (not a selector).
 *   - `buildClaudeAgentRequest()` is the ONLY sanctioned way to construct a
 *     Claude agent invocation payload inside Vibonitor. It ignores any caller-
 *     supplied `model` / `effort` hint in MVP (no model picker) and throws on
 *     attempts to target anything other than the locked model.
 *   - `assertLockedClaudeModel(id)` is a cheap guard usable from tests, API
 *     routes, and any edge/server function that touches Claude agent config.
 *   - Non-Claude paths (Codex CLI, OpenAI summarization) are intentionally NOT
 *     covered here — the seed supplement only locks the Claude Code path.
 *
 * If MVP ever ships a model picker, it must FIRST delete this module and every
 * `assertLockedClaudeModel` call site, not patch around it. The lock is
 * explicit by design.
 */

export const LOCKED_CLAUDE_MODEL = "claude-opus-4-7" as const;
export type LockedClaudeModel = typeof LOCKED_CLAUDE_MODEL;

export const LOCKED_CLAUDE_EFFORT = "max" as const;
export type LockedClaudeEffort = typeof LOCKED_CLAUDE_EFFORT;

/**
 * Human-readable display label for the read-only "model chip" shown in the UI.
 * Intentionally not localized — matches the Ouroboros supplement wording.
 */
export const LOCKED_CLAUDE_DISPLAY_LABEL = "Claude Opus 4.7 · max effort" as const;

/**
 * In MVP the model picker is disabled by product decision (AC 9). This flag
 * is surfaced to the client so any would-be UI renders a read-only chip and
 * never a <select>. Flipping it requires deleting this module.
 */
export const MODEL_PICKER_ENABLED = false as const;

/**
 * Canonical, serializable descriptor of the locked agent configuration.
 * Safe to ship to the client over `/api/vibo/agent/model` (it contains no
 * secrets — just the public model ID and effort tier).
 */
export interface LockedClaudeAgentConfig {
  readonly model: LockedClaudeModel;
  readonly effort: LockedClaudeEffort;
  readonly displayLabel: typeof LOCKED_CLAUDE_DISPLAY_LABEL;
  readonly pickerEnabled: typeof MODEL_PICKER_ENABLED;
  readonly rationale: string;
}

export const LOCKED_CLAUDE_AGENT_CONFIG: LockedClaudeAgentConfig = Object.freeze({
  model: LOCKED_CLAUDE_MODEL,
  effort: LOCKED_CLAUDE_EFFORT,
  displayLabel: LOCKED_CLAUDE_DISPLAY_LABEL,
  pickerEnabled: MODEL_PICKER_ENABLED,
  rationale:
    "Vibonitor MVP pins all Claude Code / in-app agent calls to claude-opus-4-7 at max effort per seed supplement Gap E (2026-04-21). No silent downgrade, no user-facing picker.",
});

export class AgentModelLockError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AgentModelLockError";
  }
}

/**
 * Throws if `model` is not the locked value. Used as a defense-in-depth check
 * in every path that speaks to Claude Code / the Anthropic SDK.
 */
export function assertLockedClaudeModel(model: string | undefined | null): asserts model is LockedClaudeModel {
  if (model !== LOCKED_CLAUDE_MODEL) {
    throw new AgentModelLockError(
      `Refusing to run Claude agent with model="${String(model)}". ` +
        `Vibonitor MVP locks the in-app Claude path to "${LOCKED_CLAUDE_MODEL}" at "${LOCKED_CLAUDE_EFFORT}" effort.`
    );
  }
}

/**
 * Throws if `effort` is not the locked value. Claude's SDK accepts several
 * effort tiers; Vibonitor MVP only permits "max".
 */
export function assertLockedClaudeEffort(effort: string | undefined | null): asserts effort is LockedClaudeEffort {
  if (effort !== LOCKED_CLAUDE_EFFORT) {
    throw new AgentModelLockError(
      `Refusing to run Claude agent with effort="${String(effort)}". ` +
        `Vibonitor MVP locks the in-app Claude path to "${LOCKED_CLAUDE_EFFORT}" effort.`
    );
  }
}

export interface ClaudeAgentRequestInit {
  /**
   * System prompt / instructions sent alongside the locked config. The agent
   * identity is caller-controlled; the *model* is not.
   */
  readonly system?: string;
  /**
   * Multi-turn user messages. Passed through unchanged.
   */
  readonly messages: ReadonlyArray<{ readonly role: "user" | "assistant"; readonly content: string }>;
  /**
   * Max output tokens. Defaults to a generous ceiling since we're locked to
   * max effort and expect long chain-of-thought answers.
   */
  readonly maxOutputTokens?: number;
  /**
   * Optional metadata tag (call-site name, e.g. "conflict-merge-proposer").
   * Purely for observability — does not affect the payload's model/effort.
   */
  readonly callSite?: string;
}

export interface ClaudeAgentRequestPayload extends ClaudeAgentRequestInit {
  readonly model: LockedClaudeModel;
  readonly effort: LockedClaudeEffort;
}

/**
 * Canonical constructor for an in-app Claude agent request. Every in-app
 * Claude invocation path (conflict merge proposer, issue reconstruction,
 * daily-note enrichment, ...) MUST go through this function so the model
 * lock is enforced centrally.
 *
 * Deliberately DOES NOT accept `model` or `effort` parameters — callers can
 * never request a different model.
 */
export function buildClaudeAgentRequest(init: ClaudeAgentRequestInit): ClaudeAgentRequestPayload {
  // Belt-and-suspenders: re-assert at build time so a bad refactor still trips
  // the guard even if TypeScript's const types are erased at runtime.
  assertLockedClaudeModel(LOCKED_CLAUDE_MODEL);
  assertLockedClaudeEffort(LOCKED_CLAUDE_EFFORT);

  return Object.freeze({
    model: LOCKED_CLAUDE_MODEL,
    effort: LOCKED_CLAUDE_EFFORT,
    system: init.system,
    messages: init.messages,
    maxOutputTokens: init.maxOutputTokens,
    callSite: init.callSite,
  });
}

/**
 * Convenience wrapper for the common case where callers already have a
 * "prompt" string. Still routes through `buildClaudeAgentRequest` so the
 * lock is enforced.
 */
export function buildClaudeAgentPromptRequest(args: {
  readonly prompt: string;
  readonly system?: string;
  readonly maxOutputTokens?: number;
  readonly callSite?: string;
}): ClaudeAgentRequestPayload {
  return buildClaudeAgentRequest({
    system: args.system,
    messages: [{ role: "user", content: args.prompt }],
    maxOutputTokens: args.maxOutputTokens,
    callSite: args.callSite,
  });
}

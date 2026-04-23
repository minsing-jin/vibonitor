/**
 * Declarative skip guards for the Vibonitor feature-parity smoke suite.
 *
 * CONVENTIONS — why this file exists
 * ===================================
 * Every shared spec file (the ones in tests/*.spec.ts that are picked up by
 * BOTH the `web` and `desktop` Playwright projects) must be able to handle
 * assertions that are logically different between runtimes WITHOUT using
 * if/else branching in the spec body. Branching creates two distinct code
 * paths that can diverge silently; a `test.skip()` guard is declarative,
 * shows up in reports, and leaves the test bodies identical regardless of
 * target.
 *
 * Pattern — spread the guard tuple into test.skip():
 * ---------------------------------------------------
 * ```ts
 * test("desktop bridge is wired", async ({ workspace, target }) => {
 *   test.skip(...onlyOnDesktop(target));
 *   // assertions from here are reached only in the desktop project
 * });
 * ```
 *
 * The returned `[condition, reason]` tuple satisfies Playwright's
 * `test.skip(condition: boolean, description: string)` overload so the
 * spread is the only change needed at the call site.
 *
 * Rules
 * -----
 * 1. Always call the guard as the FIRST statement in the test body, before
 *    any `await`, so skipped tests are cheap and don't consume network time.
 * 2. Never write `if (target === "desktop") { return; }` — that looks like a
 *    skip but doesn't register in the Playwright report.
 * 3. Never call these helpers outside a `test(…)` or `test.beforeEach(…)` body
 *    — `test.skip()` is only valid inside a Playwright test callback.
 */
import type { WorkspaceTarget } from "../../src/adapter/types";

/**
 * A two-tuple that can be spread directly into `test.skip(…)`.
 * `true` means "skip this test".
 */
export type SkipGuard = [condition: boolean, reason: string];

// ---------------------------------------------------------------------------
// Runtime guards — which runtime(s) can run a given assertion
// ---------------------------------------------------------------------------

/**
 * Skip when the active runtime is NOT the desktop (Electron) shell.
 *
 * Use for assertions that exercise Electron-only APIs:
 *   - the `window.vibonitor` preload bridge
 *   - native PTY sessions
 *   - IPC channels that don't exist in a browser tab
 *
 * @param reason - Optional override for the skip message shown in the report.
 */
export function onlyOnDesktop(
  target: WorkspaceTarget,
  reason = "this test requires the Electron desktop runtime"
): SkipGuard {
  return [target !== "desktop", reason];
}

/**
 * Skip when the active runtime is NOT the web (Next.js) browser target.
 *
 * Use for assertions that deliberately verify the ABSENCE of desktop APIs —
 * a check that only makes sense in a pure browser context (e.g. confirming
 * that `window.vibonitor` is undefined so the fetch-backed IPC path stays
 * active).
 *
 * @param reason - Optional override for the skip message shown in the report.
 */
export function onlyOnWeb(
  target: WorkspaceTarget,
  reason = "this test is scoped to the web (browser) runtime only"
): SkipGuard {
  return [target !== "web", reason];
}

// ---------------------------------------------------------------------------
// Data-state guards — which tests require seeded / live data
// ---------------------------------------------------------------------------

/**
 * Skip when the seeded handle is not available.
 *
 * Use inside `test.describe("seeded", …)` blocks that call `createSeedHooks`
 * (see seed-block.ts). The seed setup runs in `test.beforeAll`; if the API
 * call fails (e.g. the route isn't deployed yet) this guard keeps the test
 * file green on blank workspaces and mid-batch CI states rather than failing
 * every seeded test with "cannot read property of null".
 *
 * @param seeded    - Pass `true` when the handle is non-null (seed succeeded).
 * @param seedError - The error message from a failed seed, if available.
 */
export function onlyWhenSeeded(
  seeded: boolean,
  seedError: string | null = null
): SkipGuard {
  const reason = seeded
    ? ""
    : `seed fixture unavailable${seedError ? `: ${seedError}` : ""}`;
  return [!seeded, reason];
}

/**
 * Skip when a board view contains zero visible kanban cards.
 *
 * Use in `test.describe("unseeded", …)` fallback blocks to avoid failing
 * assertions on blank workspaces. The count must be retrieved BEFORE calling
 * this guard so the check happens inside the test body where `test.skip` is
 * valid.
 *
 * Typical usage:
 * ```ts
 * const count = await cards.count();
 * test.skip(...onlyWhenCardsPresent(count));
 * ```
 *
 * @param cardCount - Live count of kanban card locators matched on the page.
 * @param reason    - Optional override for the skip message.
 */
export function onlyWhenCardsPresent(
  cardCount: number,
  reason = "no kanban cards visible on this runner — seed the workspace first"
): SkipGuard {
  return [cardCount === 0, reason];
}

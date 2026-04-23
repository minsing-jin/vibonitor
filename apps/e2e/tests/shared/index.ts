/**
 * Shared spec-file conventions for the Vibonitor feature-parity smoke suite.
 *
 * This barrel is the single import line that shared spec files need to access
 * all conventions that let identical test bodies run against both the `web`
 * (Next.js browser) and `desktop` (Electron shell) Playwright projects without
 * any branching logic.
 *
 * WHAT "NO BRANCHING LOGIC" MEANS
 * ================================
 * A spec file that contains branching logic looks like this:
 *
 * ```ts
 * // BAD — branching. The two runtimes exercise different code paths.
 * if (target === "desktop") {
 *   await expect(page.locator(".bridge")).toBeVisible();
 * } else {
 *   await expect(page.locator(".no-bridge")).toBeVisible();
 * }
 * ```
 *
 * A spec file written to the Vibonitor convention looks like this:
 *
 * ```ts
 * // GOOD — declarative skip. Both runtimes run the file; one skips.
 * test("desktop bridge is exposed", async ({ workspace, target }) => {
 *   test.skip(...onlyOnDesktop(target));
 *   await expect(workspace.page.locator(".bridge")).toBeVisible();
 * });
 *
 * test("web runtime lacks the bridge", async ({ workspace, target }) => {
 *   test.skip(...onlyOnWeb(target));
 *   await expect(workspace.page.locator(".no-bridge")).toBeVisible();
 * });
 * ```
 *
 * Both tests appear in the report for every runtime; skipped ones are clearly
 * labelled "skipped" with the reason, so parity drift is visible without
 * having to diff spec files by hand.
 *
 * IMPORT PATTERN
 * ==============
 * Shared spec files should start with:
 *
 * ```ts
 * import { test, expect } from "../../src/fixtures";
 * import { PILLAR_HEADINGS, PILLAR_BODY_KEYWORDS, WORKSPACE_ROUTES } from "../../src/adapter";
 * import {
 *   onlyOnDesktop,
 *   onlyOnWeb,
 *   onlyWhenSeeded,
 *   onlyWhenCardsPresent,
 *   createSeedHooks,
 * } from "../shared";
 * ```
 *
 * The split between `src/` imports (runtime fixtures + selectors) and
 * `tests/shared` imports (convention helpers) is intentional:
 *   - `src/` owns the adapter contract and Playwright fixture extensions.
 *   - `tests/shared/` owns the spec-authoring conventions.
 *
 * DIRECTORY LAYOUT RULES
 * ======================
 * To keep the Playwright project filter logic in playwright.config.ts simple,
 * spec files must live in the right directory:
 *
 *   tests/*.spec.ts          → run by BOTH `web` and `desktop` projects.
 *                              Use helpers from this module.
 *
 *   tests/web/*.spec.ts      → run ONLY by the `web` project.
 *                              May rely on browser-only APIs; no desktop guard
 *                              needed because the desktop project ignores them.
 *
 *   tests/desktop/*.spec.ts  → run ONLY by the `desktop` project.
 *                              May rely on Electron APIs; no web guard needed.
 *
 *   tests/parity/*.spec.ts   → run ONLY by the `parity-matrix` project.
 *                              These are API-level cross-runtime comparisons;
 *                              they use `request` contexts, not `workspace`.
 *
 * SKIP GUARD PLACEMENT RULE
 * =========================
 * Always place `test.skip(…)` calls as the FIRST statement in the test body,
 * before any `await`. This keeps skipped tests cheap — they don't consume
 * network round-trips and their trace is empty.
 */

// Skip guards ---------------------------------------------------------------
export {
  onlyOnDesktop,
  onlyOnWeb,
  onlyWhenSeeded,
  onlyWhenCardsPresent,
  type SkipGuard,
} from "./skip-guards";

// Seed lifecycle ------------------------------------------------------------
export { createSeedHooks, type SeedHooks } from "./seed-block";

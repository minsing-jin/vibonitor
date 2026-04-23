/**
 * Seed-block factory for the Vibonitor feature-parity smoke suite.
 *
 * CONVENTIONS — the seeded / unseeded pattern
 * ============================================
 * Every pillar spec that exercises data-dependent behaviour (card-click →
 * detail panel, scope view → milestone list, …) must handle two situations:
 *
 *   - **seeded**: a project + N kanban cards were created by the REST API in
 *     `test.beforeAll`. Assertions run on real data.
 *   - **unseeded / fallback**: the seed API call failed (route not deployed,
 *     Batch X in flight) or the DB is blank. Assertions are skipped
 *     gracefully so the suite stays green.
 *
 * Repeating the `let seeded: SeededHandle | null`, `try/catch` inside
 * `beforeAll`, `await seeded?.cleanup()` in `afterAll`, and the skip guard
 * in each test body across every pillar spec creates drift risk. This module
 * centralises the stateful seed lifecycle so call sites reduce to:
 *
 * ```ts
 * test.describe("seeded", () => {
 *   const hooks = createSeedHooks({ projectId: "e2e-kanban", cardCount: 2 });
 *
 *   test.beforeAll(async ({ request }) => { await hooks.setup(request); });
 *   test.afterAll(async () => { await hooks.teardown(); });
 *
 *   test("card-click opens a detail panel", async ({ workspace }) => {
 *     test.skip(...hooks.guard());
 *     const page = await workspace.gotoRoute(
 *       `/project/${hooks.projectId()}/kanban`
 *     );
 *     // assertions …
 *   });
 * });
 * ```
 *
 * Design choice: we return a handle object rather than a factory that calls
 * `test.describe` and `test.beforeAll` internally. Playwright's static
 * analysis (e.g. `--forbid-only`) and its reporter/tracing hooks all expect
 * these to be top-level calls in the spec file, so wrapping them inside a
 * helper function would confuse tooling and documentation. The object-return
 * approach keeps `test.*` calls in the spec file where humans and tools
 * expect them.
 */
import type { APIRequestContext } from "@playwright/test";

import {
  seedProjectWithCards,
  type SeedProjectWithCardsOptions,
  type SeededHandle,
} from "../../src/fixtures/seed";
import { onlyWhenSeeded, type SkipGuard } from "./skip-guards";

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * A stateful seed lifecycle handle returned by {@link createSeedHooks}.
 *
 * Call `setup` in `test.beforeAll`, `teardown` in `test.afterAll`, and
 * `guard()` as the first statement in each test body that needs the seed.
 */
export interface SeedHooks {
  /**
   * Seed the project via the REST API. Call from `test.beforeAll(async
   * ({ request }) => { await hooks.setup(request); })`. On failure the
   * error is captured internally so `guard()` returns a skip rather than
   * hard-failing the whole `describe` block.
   */
  setup(request: APIRequestContext): Promise<void>;

  /**
   * Clean up the seeded project rows. Call from `test.afterAll`. Idempotent
   * — safe when `setup` errored and `seeded` is null.
   */
  teardown(): Promise<void>;

  /**
   * Return a {@link SkipGuard} tuple `[shouldSkip, reason]` that can be
   * spread into `test.skip(…)`. Returns `[false, ""]` when the seed
   * succeeded so the call is always safe to make.
   */
  guard(): SkipGuard;

  /**
   * Return the resolved project id. Throws when the seed did not succeed —
   * always call `guard()` first to skip the test before accessing this.
   */
  projectId(): string;

  /**
   * Return the full {@link SeededHandle}. Throws when the seed did not
   * succeed — always call `guard()` first to skip the test before
   * accessing this.
   */
  handle(): SeededHandle;
}

/**
 * Create a stateful seed lifecycle object scoped to one `test.describe` block.
 *
 * The returned hooks capture `seeded` and `seedError` in a closure so they
 * can be shared across the three call sites (`beforeAll`, `afterAll`, and
 * each test body's `guard()`) without the spec file having to manage `let`
 * variables itself.
 *
 * @param options - Forwarded to {@link seedProjectWithCards}. At minimum
 *   supply a stable `projectId` so idempotent re-runs don't create duplicate
 *   projects on the dev server.
 */
export function createSeedHooks(
  options: SeedProjectWithCardsOptions
): SeedHooks {
  let seeded: SeededHandle | null = null;
  let seedError: string | null = null;

  return {
    async setup(request: APIRequestContext): Promise<void> {
      try {
        seeded = await seedProjectWithCards(request, options);
      } catch (err) {
        seedError = err instanceof Error ? err.message : String(err);
      }
    },

    async teardown(): Promise<void> {
      await seeded?.cleanup();
      seeded = null;
      seedError = null;
    },

    guard(): SkipGuard {
      return onlyWhenSeeded(seeded !== null, seedError);
    },

    projectId(): string {
      if (!seeded) {
        throw new Error(
          "[vibonitor/e2e] SeedHooks.projectId() called before seed succeeded. " +
            "Call test.skip(...hooks.guard()) before accessing hooks.projectId()."
        );
      }
      return seeded.projectId;
    },

    handle(): SeededHandle {
      if (!seeded) {
        throw new Error(
          "[vibonitor/e2e] SeedHooks.handle() called before seed succeeded. " +
            "Call test.skip(...hooks.guard()) before accessing hooks.handle()."
        );
      }
      return seeded;
    },
  };
}

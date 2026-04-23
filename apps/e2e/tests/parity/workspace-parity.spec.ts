/**
 * Cross-runtime parity matrix — scaffold + fingerprint smoke.
 *
 * These specs run in the `parity-matrix` Playwright project, which is
 * declared in `playwright.config.ts` with `dependencies: ["web",
 * "desktop"]` so the runtime projects always finish first.
 *
 * Responsibilities of the matrix:
 *   - Assert the shared API surface (`/api/vibo/*`) returns the same
 *     shape regardless of which runtime produced the data. Parity at
 *     the data layer is the cheapest way to prove the two UIs are not
 *     silently drifting.
 *   - Exercise the shared seed fixture (`src/fixtures/seed.ts`) so a
 *     broken seed helper is caught once, here, instead of showing up
 *     as flakiness across every pillar spec.
 *   - Exercise the shared parity module under `./shared/`. The richer
 *     cross-runtime assertions live in `feature-parity.spec.ts` and
 *     `cross-runtime-identity.spec.ts`; this file keeps a minimal
 *     "can the shared module be imported + run" smoke so a
 *     build-time regression in the module surfaces as an isolated
 *     failure rather than cascading through the richer matrix.
 */
import { test, expect, request as playwrightRequest } from "@playwright/test";

import { seedProjectWithCards } from "../../src/fixtures/seed";
import {
  captureFeatureFingerprint,
  runRuntimeScenario,
  todayIso,
} from "./shared";

test.describe("parity-matrix scaffold", () => {
  test("shared seed fixture is callable against the API surface", async ({
    baseURL,
  }) => {
    // The matrix project does not take a browser `page`, so we build an
    // API-only request context by hand. Reusing `baseURL` keeps us
    // aligned with the web server the runtime projects targeted.
    expect(baseURL, "parity-matrix project must receive baseURL").toBeTruthy();
    const context = await playwrightRequest.newContext({ baseURL });
    try {
      const handle = await seedProjectWithCards(context, {
        projectId: "e2e-parity-matrix",
        projectTitle: "E2E Parity Matrix",
        cardCount: 1,
      });
      expect(handle.projectId).toBeTruthy();
      expect(handle.cardIds).toHaveLength(1);
      await handle.cleanup();
    } finally {
      await context.dispose();
    }
  });

  test("shared fingerprint module captures a non-empty feature payload", async ({
    baseURL,
  }) => {
    // Minimal smoke on the shared module itself — seed one project,
    // capture its fingerprint, and assert every pillar populated.
    expect(baseURL, "parity-matrix project must receive baseURL").toBeTruthy();
    const context = await playwrightRequest.newContext({ baseURL });
    try {
      const projectId = "e2e-parity-matrix-smoke";
      await seedProjectWithCards(context, {
        projectId,
        projectTitle: "E2E Parity Matrix Smoke",
        cardCount: 1,
      });
      const fingerprint = await captureFeatureFingerprint({
        request: context,
        projectId,
        date: todayIso(),
      });
      expect(fingerprint.tree.length).toBeGreaterThanOrEqual(1);
      expect(fingerprint.kanban.length).toBe(1);
      expect(fingerprint.dailyNote.hasDateEcho).toBe(true);
      expect(fingerprint.dailyNote.kanbanMovesIsArray).toBe(true);
      expect(fingerprint.dailyNote.terminalActivityIsArray).toBe(true);
      expect(fingerprint.dailyNote.githubActivityNullable).toBe(true);
    } finally {
      await context.dispose();
    }
  });

  test("shared runtime scenario is runnable for a single runtime", async ({
    baseURL,
  }) => {
    // Per-runtime scenario smoke — confirms the factory exported by
    // the shared module builds a working pipeline. The "two runtimes
    // produce identical fingerprints" assertion lives in
    // `feature-parity.spec.ts`; we only want the single-runtime
    // plumbing here.
    expect(baseURL, "parity-matrix project must receive baseURL").toBeTruthy();
    const context = await playwrightRequest.newContext({ baseURL });
    try {
      const result = await runRuntimeScenario({
        request: context,
        runtime: "web",
        scenario: {
          id: "scaffold",
          cardCount: 1,
          date: todayIso(),
        },
      });
      expect(result.runtime).toBe("web");
      expect(result.projectId).toContain("e2e-parity-scaffold-web");
      expect(result.fingerprint.tree.length).toBeGreaterThanOrEqual(1);
      expect(result.fingerprint.kanban).toHaveLength(1);
    } finally {
      await context.dispose();
    }
  });
});

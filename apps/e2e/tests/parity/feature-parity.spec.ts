/**
 * Parity matrix — feature-outcome equality across runtimes.
 *
 * Sub-AC 4 scope: "run a shared test module against both web and
 * desktop projects and assert identical feature outcomes across
 * runtimes". This spec is the direct implementation of that contract.
 *
 * How it works:
 *   1. We enumerate the two runtime labels — `web` + `desktop` — and
 *      invoke `runRuntimeScenario()` once per runtime with the SAME
 *      scenario definition.
 *   2. Each invocation seeds an isolated project on the shared
 *      backend (`e2e-parity-<scenarioId>-<runtime>`) and captures a
 *      `FeatureFingerprint`.
 *   3. We strip the two runtime-identifying substrings from the
 *      fingerprints (project titles carry the runtime name) and
 *      assert the structural payload is identical.
 *
 * This is deliberately API-level. The Playwright `parity-matrix`
 * project (see playwright.config.ts) `dependencies: ["web",
 * "desktop"]` so the runtime projects have already exercised their
 * UI paths against the same backend before we run; if the backend
 * disagrees with itself depending on which runtime drove it, that
 * bug surfaces here.
 *
 * Adding a new runtime (Tauri, a native shell, …):
 *   - Extend `ParityRuntime` in `shared/scenarios.ts`.
 *   - Add the runtime to the `RUNTIMES` tuple below.
 *   - No other changes required — the assertions pairwise-compare
 *     every runtime, so adding a third automatically extends the
 *     matrix to three pairs.
 */
import { expect, request as playwrightRequest, test } from "@playwright/test";

import {
  captureFeatureFingerprint,
  normaliseRuntimeTitles,
  runRuntimeScenarios,
  todayIso,
  type FeatureFingerprint,
  type ParityRuntime,
  type RuntimeScenarioResult,
} from "./shared";

/** Runtimes the matrix covers today. Extend to add a third target. */
const RUNTIMES: readonly ParityRuntime[] = ["web", "desktop"] as const;

/**
 * Scenario definition — identical operations every runtime executes.
 * Changing `cardCount` cascades to every matrix assertion; keep it
 * stable unless you deliberately want to shift the parity contract.
 */
const SCENARIO = {
  id: "baseline",
  cardCount: 2,
  date: todayIso(),
};

test.describe("parity-matrix: shared scenario across runtimes", () => {
  let results: RuntimeScenarioResult[] = [];
  let capturedBaseURL: string | undefined;

  test.beforeAll(async ({ baseURL }) => {
    capturedBaseURL = baseURL;
    expect(
      baseURL,
      "parity-matrix project must receive baseURL from playwright.config.ts"
    ).toBeTruthy();

    const context = await playwrightRequest.newContext({ baseURL });
    try {
      results = await runRuntimeScenarios({
        request: context,
        runtimes: RUNTIMES,
        scenario: SCENARIO,
      });
    } finally {
      await context.dispose();
    }

    expect(
      results.map((r) => r.runtime),
      "shared scenario must have produced one result per runtime in order"
    ).toEqual(RUNTIMES);
  });

  test("every runtime produced a non-empty feature fingerprint", () => {
    for (const { runtime, fingerprint, projectId } of results) {
      expect(
        fingerprint.tree.length,
        `[${runtime}] tree fingerprint must include the seeded project "${projectId}"`
      ).toBeGreaterThanOrEqual(1);
      expect(
        fingerprint.kanban.length,
        `[${runtime}] kanban fingerprint must include the seeded cards`
      ).toBe(SCENARIO.cardCount);
      expect(
        fingerprint.dailyNote.hasDateEcho,
        `[${runtime}] daily-note aggregate must echo the requested date`
      ).toBe(true);
    }
  });

  test("tree structure is identical across runtimes (modulo runtime label)", () => {
    const [first, ...rest] = results.map((r) =>
      normaliseRuntimeTitles(r.fingerprint, RUNTIMES).tree
    );
    for (let i = 0; i < rest.length; i++) {
      expect(
        rest[i],
        `tree structure for runtime "${results[i + 1].runtime}" must match "${results[0].runtime}"`
      ).toEqual(first);
    }
  });

  test("kanban issue list is identical across runtimes (modulo runtime label)", () => {
    const [first, ...rest] = results.map((r) =>
      normaliseRuntimeTitles(r.fingerprint, RUNTIMES).kanban
    );
    for (let i = 0; i < rest.length; i++) {
      expect(
        rest[i],
        `kanban list for runtime "${results[i + 1].runtime}" must match "${results[0].runtime}"`
      ).toEqual(first);
    }
  });

  test("daily-note aggregate envelope is identical across runtimes", () => {
    const [first, ...rest] = results.map((r) => r.fingerprint.dailyNote);
    for (let i = 0; i < rest.length; i++) {
      expect(
        rest[i],
        `daily-note envelope for runtime "${results[i + 1].runtime}" must match "${results[0].runtime}"`
      ).toEqual(first);
    }
  });

  test("pair-wise fingerprint equality holds for every runtime pair", () => {
    // Belt-and-braces: the per-feature asserts above compare against
    // `results[0]` only; this one compares every pair. On a 2-runtime
    // matrix that is redundant with the above, but on a 3-runtime
    // matrix it catches a three-way inconsistency that first-vs-rest
    // would miss (e.g. A=B=X but C=Y; first-vs-rest would still fail
    // but the report would not clearly list which pair is broken).
    const fingerprints = results.map((r) =>
      normaliseRuntimeTitles(r.fingerprint, RUNTIMES)
    );
    for (let i = 0; i < fingerprints.length; i++) {
      for (let j = i + 1; j < fingerprints.length; j++) {
        assertFingerprintEqual(
          fingerprints[i],
          fingerprints[j],
          results[i].runtime,
          results[j].runtime
        );
      }
    }
  });

  test("fingerprints are stable when re-captured without a new seed", async () => {
    // Re-running the capture must return the same fingerprint — the
    // API surface must not be mutating state on read, nor returning a
    // non-deterministic projection. We re-capture both runtimes to
    // catch a runtime-correlated ordering bug (e.g. a seeded-insert
    // order that only manifests when the driving runtime was web).
    const context = await playwrightRequest.newContext({ baseURL: capturedBaseURL });
    try {
      for (const { runtime, projectId, fingerprint: before } of results) {
        const after = await captureFeatureFingerprint({
          request: context,
          projectId,
          date: SCENARIO.date,
        });
        // Compare the normalised payload — it's identical by
        // construction, but strip the daily-note date so a
        // midnight-UTC boundary race between the seed time and the
        // re-capture time does not flake. The matrix already proved
        // the envelope shape in the assertion above.
        expect(
          { tree: after.tree, kanban: after.kanban },
          `[${runtime}] re-captured fingerprint drifted between reads for project "${projectId}"`
        ).toEqual({ tree: before.tree, kanban: before.kanban });
      }
    } finally {
      await context.dispose();
    }
  });
});

function assertFingerprintEqual(
  a: FeatureFingerprint,
  b: FeatureFingerprint,
  labelA: string,
  labelB: string
): void {
  expect(
    a.tree,
    `tree fingerprints diverge between runtimes "${labelA}" and "${labelB}"`
  ).toEqual(b.tree);
  expect(
    a.kanban,
    `kanban fingerprints diverge between runtimes "${labelA}" and "${labelB}"`
  ).toEqual(b.kanban);
  expect(
    a.dailyNote,
    `daily-note fingerprints diverge between runtimes "${labelA}" and "${labelB}"`
  ).toEqual(b.dailyNote);
}

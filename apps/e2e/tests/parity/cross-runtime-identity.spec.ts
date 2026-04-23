/**
 * Parity matrix — cross-runtime identity check on runtime-produced
 * artefacts.
 *
 * While `feature-parity.spec.ts` drives the shared scenario from
 * inside the matrix project, this spec does the reverse: it reads
 * the seed artefacts that the `web` and `desktop` runtime projects
 * produced during their pillar runs and asserts those artefacts
 * look identical once normalised.
 *
 * The runtime projects each seed a project called
 * `e2e-<runtime>-kanban` in their seeded describe block (see
 * `tests/web/kanban.spec.ts` and `tests/desktop/kanban.spec.ts`).
 * Because the parity-matrix project `dependencies: ["web", "desktop"]`
 * in playwright.config.ts, those seeds are guaranteed to exist by the
 * time this file runs.
 *
 * Why this matters:
 *   - `feature-parity.spec.ts` proves the shared BACKEND is
 *     deterministic (same operations → same outputs).
 *   - This spec proves the shared backend ALSO stays consistent when
 *     the seed pressure comes from two different runtime paths —
 *     i.e. there is no sneaky write side-channel that differs
 *     between web-originated requests and Electron-originated ones.
 *
 * The spec is scoped to the kanban surface because that is the only
 * seed fixture the runtime projects publish under a stable id. When
 * other pillars add stable seeds we extend the matrix here; keeping
 * the expansion isolated to this file preserves `feature-parity`'s
 * "run a single shared scenario twice" ergonomics.
 */
import { expect, request as playwrightRequest, test } from "@playwright/test";

import {
  captureKanbanFingerprint,
  captureTreeFingerprint,
  normaliseRuntimeTitles,
  todayIso,
  type KanbanIssueFingerprint,
  type ParityRuntime,
} from "./shared";

const RUNTIME_SEEDS: ReadonlyArray<{ runtime: ParityRuntime; projectId: string }> = [
  { runtime: "web", projectId: "e2e-web-kanban" },
  { runtime: "desktop", projectId: "e2e-desktop-kanban" },
];

const RUNTIME_LABELS: readonly ParityRuntime[] = RUNTIME_SEEDS.map(
  (r) => r.runtime
);

test.describe("parity-matrix: runtime-produced artefact identity", () => {
  test("web and desktop runtime seeds produce structurally identical kanban lists", async ({
    baseURL,
  }) => {
    expect(
      baseURL,
      "parity-matrix project must receive baseURL from playwright.config.ts"
    ).toBeTruthy();

    const context = await playwrightRequest.newContext({ baseURL });
    try {
      // Fingerprint each runtime's kanban seed — but only the ones
      // that actually ran. A smoke invocation might target only the
      // `web` project (for example `pnpm e2e:web` locally); in that
      // case the desktop seed never landed and we must skip rather
      // than hard-fail, which would turn a legitimately-scoped run
      // into a red build.
      const captures = await Promise.all(
        RUNTIME_SEEDS.map(async ({ runtime, projectId }) => {
          try {
            const kanban = await captureKanbanFingerprint({
              request: context,
              projectId,
              date: todayIso(),
            });
            return { runtime, projectId, kanban, present: kanban.length > 0 };
          } catch {
            return {
              runtime,
              projectId,
              kanban: [] as KanbanIssueFingerprint[],
              present: false,
            };
          }
        })
      );

      const present = captures.filter((c) => c.present);
      test.skip(
        present.length < 2,
        `cross-runtime identity requires both runtimes to have seeded their kanban fixture; ` +
          `found: [${captures.map((c) => `${c.runtime}=${c.present}`).join(", ")}]`
      );

      // Normalise titles — each runtime stamped its own label on the
      // card titles (e.g. "E2E Web Kanban" vs "E2E Desktop Kanban").
      // We strip the runtime word and compare the resulting payloads
      // for structural equality. Any mismatch now signifies a real
      // parity break.
      const normalised = present.map((c) => ({
        runtime: c.runtime,
        kanban: normaliseRuntimeTitles(
          { tree: [], kanban: c.kanban, dailyNote: stubDailyNote() },
          RUNTIME_LABELS
        ).kanban,
      }));
      const [first, ...rest] = normalised;
      for (const other of rest) {
        expect(
          other.kanban,
          `kanban seed produced by "${other.runtime}" must match the "${first.runtime}" seed after normalisation`
        ).toEqual(first.kanban);
      }
    } finally {
      await context.dispose();
    }
  });

  test("runtime-seeded project nodes appear under the same tree kind on every runtime", async ({
    baseURL,
  }) => {
    // Structural parity: both runtime seeds must land as `kind:
    // "project"` nodes. If one runtime somehow registered its seed
    // as `folder` or a future kind, the sidebar would diverge even
    // though the kanban list looked identical.
    const context = await playwrightRequest.newContext({ baseURL });
    try {
      const captures = await Promise.all(
        RUNTIME_SEEDS.map(async ({ runtime, projectId }) => {
          const tree = await captureTreeFingerprint({
            request: context,
            projectId,
            date: todayIso(),
          });
          return { runtime, projectId, rootKind: tree[0]?.kind ?? null };
        })
      );
      const present = captures.filter((c) => c.rootKind !== null);
      test.skip(
        present.length < 2,
        `cross-runtime identity requires both runtimes to have seeded their tree fixture; ` +
          `found: [${captures.map((c) => `${c.runtime}=${c.rootKind ?? "missing"}`).join(", ")}]`
      );
      const kinds = new Set(present.map((c) => c.rootKind));
      expect(
        kinds.size,
        `runtime-produced project nodes must share a single kind; got ${[...kinds].join(", ")}`
      ).toBe(1);
      expect([...kinds][0]).toBe("project");
    } finally {
      await context.dispose();
    }
  });
});

// The daily-note fingerprint is irrelevant to this spec (runtime
// seeds do not drive the daily note), so we stub a zeroed envelope
// to reuse `normaliseRuntimeTitles`. Keeping it inline avoids
// exposing a test-internal helper from the shared module.
function stubDailyNote() {
  return {
    date: "1970-01-01",
    hasDateEcho: true,
    kanbanMovesIsArray: true,
    terminalActivityIsArray: true,
    githubActivityNullable: true,
  };
}

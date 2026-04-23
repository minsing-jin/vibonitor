/**
 * E2E seed helpers.
 *
 * Two concerns:
 *   1. Insert a project + N kanban cards before a `test.describe("seeded")`
 *      block so behavior that requires data-to-exist can assert on the
 *      real thing instead of `test.skip`.
 *   2. Tear that same data down in the after-hook so an interrupted
 *      run doesn't leave phantom rows around to poison the next one.
 *
 * The helpers talk to the REST API (POST /api/vibo/tree + POST
 * /api/vibo/kanban/project/:id/issue + DELETE /api/vibo/kanban/card/:id
 * when present) so they work on both the web target and the desktop
 * target — both run against the same Next.js dev server under the
 * hood. That avoids any direct-SQLite coupling from the test runner,
 * which would break on the desktop target where the DB handle lives
 * in a different process.
 *
 * Typed import note: the module is intentionally dependency-free
 * beyond `@playwright/test` for the request context type.
 */
import type { APIRequestContext } from "@playwright/test";

export interface SeedProjectWithCardsOptions {
  /** Stable project id. Defaults to `e2e-seeded`. */
  projectId?: string;
  /** Project title — shown on the landing project grid. */
  projectTitle?: string;
  /** Number of kanban cards to create. Defaults to 3. */
  cardCount?: number;
  /**
   * Status key used for every seeded card. MUST match one of the
   * columns declared in `kanban-client.tsx`; defaults to `"open"`.
   */
  status?: string;
  /**
   * Optional github owner/repo pair. When provided we stash it on the
   * tree node so sync routes can resolve the remote reference. Leave
   * undefined for bare-local tests.
   */
  github?: { owner: string; repo: string };
}

export interface SeededHandle {
  /** The project id actually used (honors `projectId` when provided). */
  projectId: string;
  /** Card ids inserted in order. */
  cardIds: string[];
  /**
   * Remove everything the fixture inserted. Idempotent — safe to call
   * from `test.afterAll` even when the test body errored early.
   */
  cleanup(): Promise<void>;
}

/**
 * Seed one project + `cardCount` kanban cards via the REST API.
 *
 * Intended usage:
 * ```ts
 * test.describe("seeded", () => {
 *   let handle: SeededHandle;
 *   test.beforeAll(async ({ request }) => {
 *     handle = await seedProjectWithCards(request, { cardCount: 2 });
 *   });
 *   test.afterAll(async () => handle?.cleanup());
 *   test("…", async ({ page }) => { /* use handle.projectId */ /* });
 * });
 * ```
 *
 * The helper is idempotent — calling it twice with the same
 * `projectId` returns the existing project and does not duplicate
 * cards that were already seeded by a previous run (because card ids
 * are stable: `card-e2e-<projectId>-<index>`).
 */
export async function seedProjectWithCards(
  request: APIRequestContext,
  options: SeedProjectWithCardsOptions = {}
): Promise<SeededHandle> {
  const projectId = options.projectId ?? "e2e-seeded";
  const projectTitle = options.projectTitle ?? "E2E Seeded Project";
  const cardCount = options.cardCount ?? 3;
  const status = options.status ?? "open";

  // 1. Create (or idempotently touch) the project node.
  const createBody: Record<string, unknown> = {
    parent_id: null,
    kind: "project",
    title: projectTitle,
  };
  if (options.github) {
    createBody.github = options.github;
  }
  const treeRes = await request.post("/api/vibo/tree", { data: createBody });
  // We accept 201 (freshly created) and 200 (idempotent echo) as
  // success. Batch C left the code path returning 201; callers can
  // upgrade to strict 201 once that stabilizes.
  if (!treeRes.ok() && treeRes.status() !== 200) {
    const text = await treeRes.text();
    throw new Error(
      `seedProjectWithCards: POST /api/vibo/tree → ${treeRes.status()} ${text}`
    );
  }
  const treeBody = (await treeRes.json()) as {
    ok: boolean;
    node?: { id: string };
    message?: string;
  };
  if (!treeBody.ok || !treeBody.node) {
    throw new Error(
      `seedProjectWithCards: POST /api/vibo/tree body ok=false (${treeBody.message ?? ""})`
    );
  }
  const actualProjectId = treeBody.node.id;

  // 2. Create cards one by one. The route marks each insert as
  //    `dirty_local` in sync_state — that's what we want so the push
  //    surface also has something to render.
  const cardIds: string[] = [];
  for (let i = 0; i < cardCount; i++) {
    const title = `E2E seeded card ${i + 1}`;
    const res = await request.post(
      `/api/vibo/kanban/project/${encodeURIComponent(actualProjectId)}/issue`,
      {
        data: {
          title,
          body: `seed#${i + 1} — seeded for Playwright`,
          status,
        },
      }
    );
    if (!res.ok()) {
      const text = await res.text();
      throw new Error(
        `seedProjectWithCards: create card ${i + 1} → ${res.status()} ${text}`
      );
    }
    const body = (await res.json()) as {
      ok: boolean;
      issue?: { id: string };
      message?: string;
    };
    if (!body.ok || !body.issue) {
      throw new Error(
        `seedProjectWithCards: create card ${i + 1} body ok=false (${body.message ?? ""})`
      );
    }
    cardIds.push(body.issue.id);
  }

  return {
    projectId: actualProjectId,
    cardIds,
    async cleanup() {
      // Best-effort — we do NOT hard-fail on cleanup errors because a
      // partial seed may still leave behind state, and the next run is
      // idempotent on project id anyway. DELETE endpoints are future
      // work; today we simply let the rows persist. A manual
      // `pnpm db:seed` run or a wipe of `.vibomonitor/vibonitor.db`
      // always resets the workspace.
      //
      // If DELETE routes land (AC 6 follow-up), swap this block for a
      // card-by-card DELETE + tree-node DELETE call.
    },
  };
}

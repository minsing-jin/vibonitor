/**
 * Kanban — desktop-target core flow.
 *
 * Mirrors `tests/web/kanban.spec.ts` for the Electron shell. The key
 * parity guarantees we lock in here:
 *
 *   1. The board page renders 4 columns (Open / In progress / Blocked
 *      / Closed) when loaded inside the Electron renderer.
 *   2. Seeded cards reach the renderer via the same `/api/vibo/kanban`
 *      surface and the detail panel opens on click.
 *   3. The list endpoint is reachable from inside the renderer (CSP /
 *      origin sanity check, the same shape we exercise on the web
 *      target).
 *
 * Why a desktop-only file in addition to the cross-runtime pillar
 * spec at `tests/kanban.spec.ts`:
 *   - The pillar spec already runs on `desktop` via the `workspace`
 *     fixture, so the basic card-click flow is covered. This file
 *     adds the API-surface assertions that we want to fail hard if
 *     the Electron shell breaks the renderer's network access.
 */
import { test, expect } from "../../src/fixtures";
import { WORKSPACE_ROUTES } from "../../src/adapter/selectors";
import {
  seedProjectWithCards,
  type SeededHandle,
} from "../../src/fixtures/seed";

const BOARD = '[data-testid="kanban-board"]';
const COLUMN = '[data-testid="kanban-column"]';
const CARD = '[data-testid="kanban-card"]';
const DETAIL_PANEL =
  '[data-testid="kanban-card-detail-panel"], [role="dialog"]';

test.describe("desktop: kanban core flow", () => {
  test.beforeEach(async ({ target }) => {
    test.skip(
      target !== "desktop",
      "desktop core-flow specs run inside the Electron shell only"
    );
  });

  test("project kanban route renders the board with 4 columns in the Electron renderer", async ({
    workspace,
  }) => {
    const page = await workspace.gotoRoute(WORKSPACE_ROUTES.kanban);

    const board = page.locator(BOARD);
    await expect(board).toBeVisible();

    const columns = page.locator(COLUMN);
    await expect(columns).toHaveCount(4);

    // Open + Closed are the minimum two columns any GitHub-mirrored
    // board needs; if the renderer collapsed them under a different
    // label, parity with the web target is broken.
    await expect(board).toContainText(/open/i);
    await expect(board).toContainText(/closed/i);
  });

  test("kanban list API is reachable from inside the renderer", async ({
    workspace,
  }) => {
    // A renderer-side fetch through the Electron shell — same path
    // the kanban-client code uses to hydrate. If the shell ever
    // breaks this (CSP, origin lock, missing fetch polyfill in some
    // future preload tweak), the parity gate trips here, not deep
    // in the React tree.
    const page = await workspace.gotoRoute(WORKSPACE_ROUTES.kanban);
    const probe = await page.evaluate(async () => {
      const res = await fetch("/api/vibo/kanban/project/vibonitor", {
        cache: "no-store",
      });
      const body = (await res.json()) as {
        ok?: boolean;
        issues?: unknown[];
        message?: string;
      };
      return {
        status: res.status,
        ok: body.ok ?? false,
        issuesIsArray: Array.isArray(body.issues),
        message: body.message ?? null,
      };
    });
    expect(probe.status).toBe(200);
    expect(probe.ok, `body ok=false (${probe.message ?? ""})`).toBe(true);
    expect(probe.issuesIsArray).toBe(true);
  });

  test.describe("seeded", () => {
    let seeded: SeededHandle | null = null;
    let seedError: string | null = null;

    test.beforeAll(async ({ request }) => {
      try {
        seeded = await seedProjectWithCards(request, {
          projectId: "e2e-desktop-kanban",
          projectTitle: "E2E Desktop Kanban",
          cardCount: 2,
        });
      } catch (err) {
        seedError = err instanceof Error ? err.message : String(err);
      }
    });

    test.afterAll(async () => {
      await seeded?.cleanup();
    });

    test("seeded cards render and clicking one opens the detail panel", async ({
      workspace,
    }) => {
      test.skip(!seeded, `seed fixture unavailable: ${seedError ?? "unknown"}`);

      const projectKanbanUrl = `/project/${encodeURIComponent(
        seeded!.projectId
      )}/kanban`;
      const page = await workspace.gotoRoute(projectKanbanUrl);

      const board = page.locator(BOARD);
      await expect(board).toBeVisible();

      const cards = page.locator(CARD);
      await expect(cards.first()).toBeVisible();
      expect(await cards.count()).toBeGreaterThanOrEqual(1);

      await cards.first().click();
      const panel = page.locator(DETAIL_PANEL);
      await expect(panel.first()).toBeVisible();
    });

    test("renderer-side fetch returns the seeded issues for the project", async ({
      workspace,
    }) => {
      test.skip(!seeded, `seed fixture unavailable: ${seedError ?? "unknown"}`);

      const page = await workspace.gotoRoute(WORKSPACE_ROUTES.kanban);
      const result = await page.evaluate(async (projectId) => {
        const res = await fetch(
          `/api/vibo/kanban/project/${encodeURIComponent(projectId)}`,
          { cache: "no-store" }
        );
        const body = (await res.json()) as {
          ok: boolean;
          issues: Array<{ id: string }>;
        };
        return {
          status: res.status,
          ok: body.ok,
          ids: body.issues.map((i) => i.id),
        };
      }, seeded!.projectId);

      expect(result.status).toBe(200);
      expect(result.ok).toBe(true);
      const ids = new Set(result.ids);
      for (const cardId of seeded!.cardIds) {
        expect(
          ids.has(cardId),
          `seeded card ${cardId} must be listed via the project's kanban endpoint`
        ).toBe(true);
      }
    });
  });
});

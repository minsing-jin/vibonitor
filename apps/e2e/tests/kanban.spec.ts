/**
 * Kanban pillar — feature-parity smoke.
 *
 * Two blocks:
 *   - "unseeded" preserves the original `test.skip` fallback so the
 *     suite still passes on a blank DB (and on runners where the API
 *     for seeding is not yet available — e.g. Batch C in flight).
 *   - "seeded" uses `createSeedHooks` to guarantee cards exist
 *     before asserting on card-click → detail-panel behavior.
 *
 * This spec uses the shared convention helpers from tests/shared/ to
 * keep its body branching-free — the same file runs against BOTH the
 * `web` and `desktop` Playwright projects.
 */
import { test, expect } from "../src/fixtures";
import { PILLAR_BODY_KEYWORDS, PILLAR_HEADINGS } from "../src/adapter";
import { createSeedHooks } from "./shared";

test.describe("pillar: kanban", () => {
  test("pillar card is visible on every runtime", async ({ workspace }) => {
    const page = await workspace.gotoRoute("/");

    const heading = page.getByRole("heading", {
      name: PILLAR_HEADINGS.kanban,
      exact: true
    });
    await expect(heading).toBeVisible();

    const article = heading.locator("xpath=ancestor::article[1]");
    await expect(article).toBeVisible();
    await expect(article).toContainText(PILLAR_BODY_KEYWORDS.kanban);
  });

  test("pillar copy mentions the core GitHub-sync fields", async ({
    workspace
  }) => {
    const page = await workspace.gotoRoute("/");

    const article = page
      .getByRole("heading", { name: PILLAR_HEADINGS.kanban, exact: true })
      .locator("xpath=ancestor::article[1]");

    for (const needle of ["title", "body", "state", "labels", "milestone", "assignee", "PR"]) {
      await expect(article).toContainText(needle, { ignoreCase: true });
    }
  });

  test("board page renders column headers (Open + Closed at minimum)", async ({
    workspace
  }) => {
    const page = await workspace.gotoRoute("/project/vibonitor/kanban");

    const board = page.locator('[data-testid="kanban-board"]');
    await expect(board).toBeVisible();

    const columns = page.locator('[data-testid="kanban-column"]');
    await expect(columns).toHaveCount(4);

    await expect(board).toContainText(/open/i);
    await expect(board).toContainText(/closed/i);
  });

  // -------------------------------------------------------------------------
  // Seeded flow — the fixture inserts a project + N cards first so we can
  // assert real card → panel behavior. Falls back to a runtime-detected
  // skip if the API call fails (e.g. Batch C is still in flight).
  // -------------------------------------------------------------------------
  test.describe("seeded", () => {
    const hooks = createSeedHooks({
      projectId: "e2e-kanban",
      projectTitle: "E2E Kanban",
      cardCount: 2,
    });

    test.beforeAll(async ({ request }) => { await hooks.setup(request); });
    test.afterAll(async () => { await hooks.teardown(); });

    test("card-click opens a detail panel", async ({ workspace }) => {
      test.skip(...hooks.guard());

      const page = await workspace.gotoRoute(
        `/project/${encodeURIComponent(hooks.projectId())}/kanban`
      );

      const board = page.locator('[data-testid="kanban-board"]');
      await expect(board).toBeVisible();

      const cards = page.locator('[data-testid="kanban-card"]');
      // Because the seed inserted at least one card, we expect >= 1.
      await expect(cards.first()).toBeVisible();

      await cards.first().click();
      const panel = page.locator(
        '[data-testid="kanban-card-detail-panel"], [role="dialog"]'
      );
      await expect(panel.first()).toBeVisible();
    });
  });

  // -------------------------------------------------------------------------
  // Unseeded fallback — preserves the `test.skip` contract so the suite
  // still passes on a blank workspace. Kept in its own describe block so
  // reporters label the skip clearly.
  // -------------------------------------------------------------------------
  test.describe("unseeded", () => {
    test("card-click opens a detail panel when cards are seeded (skipped on blank DB)", async ({
      workspace,
    }) => {
      const page = await workspace.gotoRoute("/project/vibonitor/kanban");

      const board = page.locator('[data-testid="kanban-board"]');
      await expect(board).toBeVisible();

      const cards = page.locator('[data-testid="kanban-card"]');
      const cardCount = await cards.count();
      test.skip(cardCount === 0, "no kanban cards seeded on this runner");

      await cards.first().click();
      const panel = page.locator(
        '[data-testid="kanban-card-detail-panel"], [role="dialog"]'
      );
      await expect(panel.first()).toBeVisible();
    });
  });
});

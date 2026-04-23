/**
 * Terminal pillar — feature-parity smoke.
 *
 * Embedded PTY sessions ship in a later sub-AC. Today the landing page
 * advertises the feature, and — critically for the smoke suite — the
 * desktop runtime exposes `window.vibonitor` with a "desktop" runtime
 * token because terminals are only usable through that native bridge.
 *
 * We therefore assert two things:
 *   1. Both runtimes render the pillar card with the feature copy.
 *   2. The desktop runtime actually exposes the preload bridge so the
 *      future terminal adapter has something to wire through. The web
 *      runtime must NOT expose that bridge (it has to fall back to the
 *      fetch-backed IPC adapter).
 *
 * This spec uses the shared convention helpers from tests/shared/ to
 * keep its body branching-free — the same file runs against BOTH the
 * `web` and `desktop` Playwright projects; runtime-specific assertions
 * use declarative skip guards rather than if/else forks.
 */
import { test, expect } from "../src/fixtures";
import { PILLAR_BODY_KEYWORDS, PILLAR_HEADINGS } from "../src/adapter";
import {
  onlyOnDesktop,
  onlyOnWeb,
  createSeedHooks,
} from "./shared";

test.describe("pillar: terminal", () => {
  test("pillar card is visible on every runtime", async ({ workspace }) => {
    const page = await workspace.gotoRoute("/");

    const heading = page.getByRole("heading", {
      name: PILLAR_HEADINGS.terminal,
      exact: true
    });
    await expect(heading).toBeVisible();

    const article = heading.locator("xpath=ancestor::article[1]");
    await expect(article).toContainText(PILLAR_BODY_KEYWORDS.terminal);
  });

  test("pillar copy promises cwd + history + scrollback survive restart", async ({
    workspace
  }) => {
    const page = await workspace.gotoRoute("/");
    const article = page
      .getByRole("heading", { name: PILLAR_HEADINGS.terminal, exact: true })
      .locator("xpath=ancestor::article[1]");

    for (const needle of ["cwd", "history", "scrollback", "restart"]) {
      await expect(article).toContainText(needle, { ignoreCase: true });
    }
  });

  test("desktop runtime exposes the preload bridge terminals will ride on", async ({
    workspace,
    target
  }) => {
    test.skip(...onlyOnDesktop(target, "preload bridge is desktop-only"));

    await workspace.gotoRoute("/");

    const bridge = await workspace.page.evaluate(() => {
      const w = window as unknown as {
        vibonitor?: {
          runtime?: string;
          ipc?: { invoke?: unknown; subscribe?: unknown };
        };
      };
      if (!w.vibonitor) return null;
      return {
        runtime: w.vibonitor.runtime ?? null,
        hasInvoke: typeof w.vibonitor.ipc?.invoke === "function",
        hasSubscribe: typeof w.vibonitor.ipc?.subscribe === "function"
      };
    });

    expect(bridge).not.toBeNull();
    expect(bridge?.runtime).toBe("desktop");
    expect(bridge?.hasInvoke).toBe(true);
    expect(bridge?.hasSubscribe).toBe(true);
  });

  test("web runtime deliberately lacks the desktop preload bridge", async ({
    workspace,
    target
  }) => {
    test.skip(...onlyOnWeb(target, "only the web runtime should lack the bridge"));

    await workspace.gotoRoute("/");
    const runtimeToken = await workspace.page.evaluate(() => {
      const w = window as unknown as { vibonitor?: { runtime?: string } };
      return w.vibonitor?.runtime ?? null;
    });

    expect(runtimeToken).not.toBe("desktop");
  });

  // -------------------------------------------------------------------------
  // Seeded flow — the fixture inserts a project + cards so we can assert
  // the kanban detail panel opens on real data. Falls back to skip if
  // the seed fails (Batch C might be in flight).
  // -------------------------------------------------------------------------
  test.describe("seeded", () => {
    const hooks = createSeedHooks({
      projectId: "e2e-terminal",
      projectTitle: "E2E Terminal",
      cardCount: 1,
    });

    test.beforeAll(async ({ request }) => { await hooks.setup(request); });
    test.afterAll(async () => { await hooks.teardown(); });

    test("opening a kanban card detail panel succeeds on seeded data", async ({
      workspace,
    }) => {
      test.skip(...hooks.guard());

      const page = await workspace.gotoRoute(
        `/project/${encodeURIComponent(hooks.projectId())}/kanban`
      );
      const board = page.locator('[data-testid="kanban-board"]');
      await expect(board).toBeVisible();

      const cards = page.locator('[data-testid="kanban-card"]');
      await expect(cards.first()).toBeVisible();

      await cards.first().click();
      const panel = page.locator('[data-testid="kanban-card-detail-panel"]');
      await expect(panel).toBeVisible();
      await expect(panel).toContainText(/issue/i);
    });
  });

  test.describe("unseeded", () => {
    test("opening a kanban card detail panel (skipped on blank DB)", async ({
      workspace,
    }) => {
      const page = await workspace.gotoRoute("/project/vibonitor/kanban");
      const board = page.locator('[data-testid="kanban-board"]');
      await expect(board).toBeVisible();

      const cards = page.locator('[data-testid="kanban-card"]');
      const cardCount = await cards.count();
      test.skip(cardCount === 0, "no kanban cards seeded on this runner");

      await cards.first().click();
      const panel = page.locator('[data-testid="kanban-card-detail-panel"]');
      await expect(panel).toBeVisible();
      await expect(panel).toContainText(/issue/i);
    });
  });
});

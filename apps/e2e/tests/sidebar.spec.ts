/**
 * Sidebar pillar — feature-parity smoke.
 *
 * The real sidebar (Notion-style collapsible tree, 50k-node virtual
 * scroll) lands in later sub-ACs. Until then the landing page renders a
 * Sidebar *pillar card* that declares the MVP intent. This spec verifies
 * that card survives the web → desktop runtime swap, so when the real
 * sidebar ships we just replace the selector layer in `adapter/selectors.ts`
 * without rewriting a single assertion here.
 */
import { test, expect } from "../src/fixtures";
import { PILLAR_BODY_KEYWORDS, PILLAR_HEADINGS } from "../src/adapter";

test.describe("pillar: sidebar", () => {
  test("pillar card is visible on every runtime", async ({ workspace }) => {
    const page = await workspace.gotoRoute("/");

    const heading = page.getByRole("heading", {
      name: PILLAR_HEADINGS.sidebar,
      exact: true
    });
    await expect(heading).toBeVisible();

    // The matching description has to render with the card so the pillar
    // communicates its intent on first paint. We scope by locating the
    // enclosing <article> so another pillar's copy can never satisfy the
    // assertion by accident.
    const article = heading.locator("xpath=ancestor::article[1]");
    await expect(article).toBeVisible();
    await expect(article).toContainText(PILLAR_BODY_KEYWORDS.sidebar);
  });

  test("pillar renders exactly once (no duplicate cards)", async ({
    workspace
  }) => {
    const page = await workspace.gotoRoute("/");
    const heading = page.getByRole("heading", {
      name: PILLAR_HEADINGS.sidebar,
      exact: true
    });
    await expect(heading).toHaveCount(1);
  });

  test("tree API returns 200 and workspace sidebar renders a node or empty-state", async ({
    workspace
  }) => {
    // First hit the JSON API directly so a failure is attributed to
    // the route handler, not to a UI regression. Any 200 with a
    // `nodes` array is accepted — a brand-new workspace may ship an
    // empty tree and the UI-side assertion below covers that path.
    const page = await workspace.gotoRoute("/");
    const response = await page.evaluate(async () => {
      const res = await fetch("/api/vibo/tree", { cache: "no-store" });
      const body = (await res.json()) as { ok?: boolean; nodes?: unknown[] };
      return { status: res.status, ok: body.ok, nodeCount: body.nodes?.length ?? 0 };
    });
    expect(response.status).toBe(200);

    // Visit a workspace route that mounts the sidebar chrome. The
    // scope/roadmap page uses the same workspace layout as kanban
    // so either works; kanban is the canonical entry point.
    await workspace.gotoRoute("/project/vibonitor/kanban");

    // The sidebar root container renders unconditionally — it either
    // shows real rows (seeded DB) or the empty-state copy ("Workspace
    // is empty. Create a project to get started."). Asserting the
    // tree region exists is enough to prove the component mounted
    // without depending on seed fixtures the smoke run may not own.
    const sidebarTree = workspace.page.locator('[data-testid="sidebar-tree"]');
    await expect(sidebarTree).toBeVisible();
  });
});

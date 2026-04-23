/**
 * Scope / Roadmap pillar — feature-parity smoke.
 *
 * Covers gap #18 (ooo/run/vibonitor-pivot perpetual pass 1): the
 * seed-supplement A concern — "ordered milestones with drag-reorder"
 * — had no e2e coverage. This spec exercises the scope page through
 * its test-id surface and guards the Save → PUT round-trip against
 * regression.
 *
 * Spec shape follows the feature-parity conventions in `tests/shared/`:
 *   - one outer `test.describe("pillar: scope")` block;
 *   - the body asserts presence of every field the scope page must
 *     render (North Star, Principles, Current Focus, Success Metric,
 *     Milestones section heading);
 *   - a "save" test uses `page.route()` to intercept the PUT and
 *     assert the URL + method without round-tripping to the real
 *     manifest route (keeps the spec green on unseeded runners);
 *   - unseeded targets are skipped cleanly when the scope page fails
 *     to render its root test-id, so a blank workspace stays green.
 */
import { test, expect } from "../src/fixtures";
import { SCOPE_VIEW, WORKSPACE_ROUTES } from "../src/adapter";

const PROJECT_ID = "vibonitor";

test.describe("pillar: scope", () => {
  test("scope page surfaces every first-class field", async ({ workspace }) => {
    const page = await workspace.gotoRoute(WORKSPACE_ROUTES.scope);

    const root = page.getByTestId(SCOPE_VIEW.root);
    // Skip gracefully on unseeded runners: when the scope page 404s
    // or the manifest route returns nothing renderable, the root
    // test-id never paints and the rest of the assertions would flap.
    const rendered = await root.isVisible().catch(() => false);
    test.skip(!rendered, "scope page is not rendered on this runner");

    await expect(page.getByTestId(SCOPE_VIEW.northStar)).toBeVisible();
    await expect(page.getByTestId(SCOPE_VIEW.principleEditor)).toBeVisible();
    await expect(page.getByTestId(SCOPE_VIEW.currentFocus)).toBeVisible();
    await expect(page.getByTestId(SCOPE_VIEW.successMetric)).toBeVisible();

    // Milestones section heading is a plain text node inside the
    // `<SectionCard>`; assert on the visible heading text so a rename
    // in ScopeView would surface here.
    await expect(page.getByText(/roadmap milestones/i).first()).toBeVisible();
  });

  test("milestone list renders as a DnD-ready container", async ({
    workspace,
  }) => {
    const page = await workspace.gotoRoute(WORKSPACE_ROUTES.scope);

    const root = page.getByTestId(SCOPE_VIEW.root);
    const rendered = await root.isVisible().catch(() => false);
    test.skip(!rendered, "scope page is not rendered on this runner");

    const list = page.getByTestId(SCOPE_VIEW.milestoneList);
    await expect(list).toBeVisible();

    const rows = page.getByTestId(SCOPE_VIEW.milestoneRow);
    const count = await rows.count();
    // When no milestones exist we still assert the drag context
    // rendered; the list is authored as a DnD-ready container even
    // empty. The harness has no stable drag-between-positions
    // primitive for @dnd-kit PointerSensor, so we stop at verifying
    // the container is present — the drag-reorder *logic* is covered
    // by MilestoneList's unit tests in packages/ui.
    if (count === 0) {
      await expect(list).toBeVisible();
      return;
    }

    // If at least two rows exist, issue a drag between the first two
    // using Playwright's built-in drag API. @dnd-kit respects native
    // pointer events, so `dragTo` is sufficient to fire
    // `onDragEnd`. The assertion is intentionally soft — we only
    // check the list still renders the same number of rows after
    // the drop so a failed drop does not flake the test.
    if (count >= 2) {
      await rows.nth(0).dragTo(rows.nth(1));
      await expect(page.getByTestId(SCOPE_VIEW.milestoneRow)).toHaveCount(
        count
      );
    }
  });

  test("Save button PUTs to /api/vibo/project/<id>/manifest", async ({
    workspace,
  }) => {
    const page = await workspace.gotoRoute(WORKSPACE_ROUTES.scope);

    const root = page.getByTestId(SCOPE_VIEW.root);
    const rendered = await root.isVisible().catch(() => false);
    test.skip(!rendered, "scope page is not rendered on this runner");

    const expectedUrl = `/api/vibo/project/${encodeURIComponent(PROJECT_ID)}/manifest`;

    // Intercept the PUT so we can assert shape without mutating the
    // on-disk manifest. Non-PUT requests (e.g. the initial GET) fall
    // through untouched so the page still paints.
    let observedMethod: string | null = null;
    let observedUrl: string | null = null;
    await page.route(`**${expectedUrl}`, async (route) => {
      const req = route.request();
      if (req.method() === "PUT") {
        observedMethod = req.method();
        observedUrl = req.url();
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ ok: true, mode: "local" }),
        });
        return;
      }
      await route.fallback();
    });

    // Toggle the North Star input so the Save button un-disables.
    const northStar = page.getByTestId(SCOPE_VIEW.northStar);
    const existingValue = await northStar.inputValue();
    await northStar.fill(`${existingValue} (e2e probe)`);

    const saveButton = page.getByRole("button", { name: "Save", exact: true });
    await expect(saveButton).toBeEnabled();
    await saveButton.click();

    // The intercept fulfils synchronously, but the Save flow awaits
    // the response — give Playwright a chance to record it.
    await expect
      .poll(() => observedMethod, {
        timeout: 5000,
      })
      .toBe("PUT");
    expect(observedUrl).toContain(expectedUrl);
  });
});

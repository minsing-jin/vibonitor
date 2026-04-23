/**
 * Landing / workspace-shell smoke.
 *
 * Before we trust per-pillar assertions, we verify the shared UI bundle
 * reaches a stable first paint on each runtime. If this fails on
 * `desktop` but passes on `web` (or vice versa), the root cause is
 * structural — the Electron preload, the Next.js bundle, or the runtime
 * DI — and every other spec in the suite will likely be flaky for the
 * same reason.
 */
import { test, expect } from "../src/fixtures";
import {
  PILLAR_HEADINGS,
  WORKSPACE_SECTIONS,
  WORKSPACE_SHELL
} from "../src/adapter";

test.describe("workspace landing", () => {
  test("shared UI bundle renders the hero on every runtime", async ({
    workspace
  }) => {
    const page = await workspace.gotoRoute("/");

    await expect(
      page.getByRole("heading", { name: WORKSPACE_SHELL.heroHeading })
    ).toBeVisible();

    // The shared-UI buttons verify `@vibonitor/ui` is actually consumed
    // — not just that some HTML rendered. If these regress we know the
    // workspace package linkage is broken on one target.
    const consumer = page.getByTestId(WORKSPACE_SHELL.uiConsumerTestId);
    await expect(consumer).toBeVisible();
    await expect(
      consumer.getByRole("button", { name: WORKSPACE_SHELL.openWorkspaceButton })
    ).toBeVisible();
    await expect(
      consumer.getByRole("button", { name: WORKSPACE_SHELL.dailyNoteButton })
    ).toBeVisible();
  });

  test("core pillars section lists all four MVP pillars", async ({
    workspace
  }) => {
    const page = await workspace.gotoRoute("/");

    const pillarsSection = page.getByRole("region", {
      name: WORKSPACE_SECTIONS.corePillars
    });
    await expect(pillarsSection).toBeVisible();

    // Assert each pillar is reachable from the landing. Missing any one
    // here means a runtime has regressed the shared bundle and feature
    // parity is broken at the shell level.
    for (const heading of Object.values(PILLAR_HEADINGS)) {
      await expect(
        pillarsSection.getByRole("heading", { name: heading, exact: true })
      ).toBeVisible();
    }
  });

  test("runtime label matches the project under test", async ({
    workspace,
    target
  }) => {
    // Defensive check: the fixture should have pinned the adapter to the
    // right target. If this fails the project / fixture wiring drifted.
    expect(workspace.target).toBe(target);
  });
});

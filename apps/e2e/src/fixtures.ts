/**
 * Playwright fixture extensions for the Vibonitor feature-parity smoke suite.
 *
 * The single customisation is a test-scoped `workspace` fixture whose
 * concrete implementation is selected by the Playwright `project.name` —
 * `web` projects get a browser-backed adapter, `desktop` projects get an
 * Electron-backed one. Every spec file imports this extended `test` so
 * there is a single seam where the target is chosen.
 *
 * Why a single `workspace` fixture instead of two specs?
 *   - Parity is our north star. The same assertions must pass on both
 *     targets; if they diverge, the bug is structural, not cosmetic.
 *   - Playwright's `projects` array then becomes the axis of parallelism:
 *     running `playwright test` exercises both web and desktop, and the
 *     HTML report lists each assertion once per runtime.
 */
import { test as base, expect, type Page } from "@playwright/test";

import { createWebAdapter } from "./adapter/web";
import { launchDesktopAdapter } from "./adapter/desktop";
import type {
  WorkspaceAdapter,
  WorkspaceFixtures,
  WorkspaceTarget,
  WorkspaceWorkerFixtures
} from "./adapter/types";

/**
 * Extended Playwright `test` that exposes a `workspace` adapter and a
 * `target` label derived from the active project name.
 *
 * Usage:
 * ```ts
 * import { test, expect } from "@e2e/fixtures";
 *
 * test("kanban pillar is present on every target", async ({ workspace }) => {
 *   await workspace.gotoRoute("/");
 *   await expect(workspace.page.getByRole("heading", { name: "Kanban" })).toBeVisible();
 * });
 * ```
 */
export const test = base.extend<WorkspaceFixtures, WorkspaceWorkerFixtures>({
  // ---------------------------------------------------------------------
  // Worker-scoped: the target is pinned for the lifetime of the worker so
  // reporters / hooks can label without re-reading testInfo every time.
  // ---------------------------------------------------------------------
  target: [
    async ({}, use, workerInfo) => {
      const raw = workerInfo.project.name;
      if (raw === "parity-matrix") {
        // Parity-matrix specs never consume a `WorkspaceAdapter` — they
        // talk to the shared HTTP API directly. If a parity spec ever
        // destructures `workspace` or `target` the `workspace` fixture
        // below will surface a targeted error; we stay out of the way
        // here by failing only if the target is actually read.
        throw new Error(
          "[vibonitor/e2e] project \"parity-matrix\" has no runtime target. " +
            "Parity specs must not destructure the `workspace` or `target` " +
            "fixtures — use a `request` context instead."
        );
      }
      if (raw !== "web" && raw !== "desktop") {
        throw new Error(
          `[vibonitor/e2e] unknown project "${raw}"; expected "web", "desktop", or "parity-matrix".`
        );
      }
      await use(raw as WorkspaceTarget);
    },
    { scope: "worker" }
  ],

  // ---------------------------------------------------------------------
  // Test-scoped: one adapter per test. The adapter owns any launched
  // Electron process so a failed test never leaves a zombie window open.
  // ---------------------------------------------------------------------
  workspace: async ({ target, page, baseURL }, use) => {
    let adapter: WorkspaceAdapter;
    let ownsElectron = false;

    if (target === "web") {
      if (!baseURL) {
        throw new Error(
          "[vibonitor/e2e] web project is missing baseURL — check playwright.config.ts"
        );
      }
      adapter = createWebAdapter({ page, baseURL });
    } else {
      const handle = await launchDesktopAdapter({
        // Prefer the project's baseURL so both runtimes agree on the web
        // origin the renderer should load.
        webUrl: baseURL
      });
      adapter = handle.adapter;
      ownsElectron = true;
    }

    try {
      await use(adapter);
    } finally {
      if (ownsElectron) {
        await adapter.dispose();
      }
    }
  }
});

/**
 * Re-export Playwright's expect so spec files only need a single import
 * line: `import { test, expect } from "@e2e/fixtures"`.
 */
export { expect };

/**
 * Shared helper used by every smoke spec: navigate to the landing shell
 * and return the underlying {@link Page}. Centralising this keeps the
 * spec bodies focused on their pillar's assertions.
 */
export async function gotoWorkspace(
  workspace: WorkspaceAdapter,
  path = "/"
): Promise<Page> {
  return workspace.gotoRoute(path);
}

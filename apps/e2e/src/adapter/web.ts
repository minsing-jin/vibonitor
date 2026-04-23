/**
 * Web target adapter — drives the Next.js dev server via a standard
 * Playwright browser context. The `page` fixture Playwright already
 * provides does 90% of the work; this adapter only adds the
 * {@link WorkspaceAdapter} shape so spec files never branch on the target.
 */
import type { Page } from "@playwright/test";

import type { WorkspaceAdapter } from "./types";
import { WORKSPACE_ROUTES } from "./selectors";

export interface CreateWebAdapterOptions {
  /** The browser page Playwright handed to the test. */
  page: Page;
  /**
   * Fully-qualified origin of the web dev server. Spec files never see
   * this — it only matters so `gotoRoute("/kanban")` resolves correctly
   * when `page.goto` is called with a relative path on a brand-new tab.
   */
  baseURL: string;
}

/**
 * Build the web-runtime adapter. The returned object is stateless aside
 * from the Playwright page it wraps; disposing is a no-op because
 * Playwright owns the browser context lifecycle.
 */
export function createWebAdapter(
  options: CreateWebAdapterOptions
): WorkspaceAdapter {
  const { page, baseURL } = options;

  return {
    target: "web",
    page,
    async gotoRoute(path = WORKSPACE_ROUTES.landing) {
      // Resolve relative paths against the configured dev server origin so
      // the same spec body works whether it calls `gotoRoute("/")` or
      // `gotoRoute("/kanban")` — both lower to an absolute navigation.
      const url = new URL(path, baseURL).toString();
      await page.goto(url, { waitUntil: "domcontentloaded" });
      return page;
    },
    async dispose() {
      // Playwright's `page`/`context` fixtures handle cleanup; nothing to
      // do here. Kept for interface symmetry with the desktop adapter.
    }
  };
}

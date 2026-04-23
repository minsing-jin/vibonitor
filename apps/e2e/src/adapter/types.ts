/**
 * Runtime-adapter contracts for the Vibonitor feature-parity smoke suite.
 *
 * The same spec files run against two targets:
 *   - `web`     — the Next.js dev server at apps/web (http://localhost:3100)
 *   - `desktop` — the Electron shell at apps/desktop, whose renderer loads
 *                 the *exact same* Next.js bundle from apps/web.
 *
 * Test bodies never import a target-specific driver. They receive a
 * `WorkspaceAdapter` via the Playwright `workspace` fixture and talk to it
 * through this interface so the assertions can stay identical and we can
 * prove feature parity by construction — if a spec fails on one target and
 * passes on the other, parity is broken.
 */
import type { Page } from "@playwright/test";

/**
 * Canonical identifiers for the runtime the current test is exercising.
 * Playwright's `project.name` is used as the source of truth so this stays
 * trivially serialisable into reporters / trace viewers.
 */
export type WorkspaceTarget = "web" | "desktop";

/**
 * Thin wrapper around a Playwright {@link Page} that exposes only the
 * operations the smoke suite needs. Keeping the surface narrow makes it
 * cheap to add a third target (Tauri, a future native shell) later without
 * rewriting every spec.
 */
export interface WorkspaceAdapter {
  /** Which runtime this adapter is driving. */
  readonly target: WorkspaceTarget;
  /**
   * The live Playwright {@link Page}. For the web target this is the
   * browser context's page; for desktop it is the first Electron
   * BrowserWindow returned by `electronApp.firstWindow()`.
   */
  readonly page: Page;
  /**
   * Navigate the underlying page to a workspace-relative route. Defaults to
   * `/` which renders the landing / workspace shell.
   *
   * Returning the underlying page keeps call sites ergonomic — specs can
   * either destructure `page` once at the top or chain from `gotoRoute()`.
   */
  gotoRoute(path?: string): Promise<Page>;
  /** Soft tear-down hook used when a per-test adapter owns resources. */
  dispose(): Promise<void>;
}

/**
 * Test-scoped fixtures exposed by {@link test} in fixtures.ts. Specs import
 * that `test` and receive `workspace` as a normal Playwright fixture.
 */
export interface WorkspaceFixtures {
  /** Runtime-agnostic adapter for the current Playwright project. */
  workspace: WorkspaceAdapter;
}

/**
 * Worker-scoped fixtures. The target string mirrors the project name so
 * hooks and reporters can label the current worker without digging into
 * `testInfo.project`.
 */
export interface WorkspaceWorkerFixtures {
  /** The runtime this worker is pinned to for the whole process. */
  target: WorkspaceTarget;
}

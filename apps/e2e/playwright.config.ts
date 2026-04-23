/**
 * Playwright configuration for the Vibonitor feature-parity smoke suite.
 *
 * Three projects run as a single matrix:
 *   - `web`            — drives the Next.js server directly via the browser
 *                        adapter in `src/adapter/web.ts`.
 *   - `desktop`        — launches the Electron shell in `src/adapter/desktop.ts`,
 *                        whose renderer loads the same Next.js bundle.
 *   - `parity-matrix`  — cross-runtime assertions that compare state produced
 *                        by the two runtime projects. Depends on `web` and
 *                        `desktop` via `dependencies`, so `playwright test`
 *                        runs pillar specs on each runtime first and only
 *                        then executes the matrix checks.
 *
 * The runtime projects (`web`, `desktop`) depend on `apps/web` being
 * available on `http://localhost:3100`, so the `webServer` block boots
 * it once and shares it across projects. The matrix project reuses the
 * same server because its API probes hit `/api/vibo/*` on the same
 * origin — it never opens a browser page.
 *
 * WEB RUNTIME SELECTION
 * ---------------------
 * The web project can drive either the Next.js dev server or the
 * production build. CI must run against the production artefact — that is
 * the shape users actually ship, and exercising it is the whole point of
 * Sub-AC 2 "wire the smoke test suite to run against [the production
 * Next.js 15 artifact] in CI". We therefore:
 *
 *   - default to `next start` (production) when CI is set, so the
 *     GitHub Actions workflow transparently hits the built artefact;
 *   - default to `next dev` locally so `pnpm e2e:web` keeps its
 *     instant-iteration story;
 *   - honour `VIBONITOR_E2E_WEB_TARGET=production|development` as an
 *     explicit override in either direction.
 *
 * When the target resolves to "production" we assume `next build` has
 * already produced `apps/web/.next/` — the root `e2e:web:prod` script
 * runs `pnpm web:build` first, and the CI workflow makes the same
 * guarantee via an earlier `pnpm web:build` step. The webServer block
 * only invokes `next start`, not `next build`, so a missing artefact
 * surfaces as a fast, clear "BUILD_ID not found" failure instead of a
 * mid-suite crash.
 *
 * Environment overrides:
 *   PLAYWRIGHT_BASE_URL   — redirect both runtimes at a different origin
 *                           (staging, alternate port).
 *   VIBONITOR_E2E_WEB_TARGET=production|development
 *                         — pin the webServer to `next start` or
 *                           `next dev` regardless of the CI flag.
 *   VIBONITOR_E2E_SKIP_DESKTOP_BUILD=1
 *                         — skip `pnpm --filter @vibonitor/desktop build`
 *                           during globalSetup when you know the
 *                           compiled main is current (fast-path for
 *                           local iteration).
 *   CI                    — when set, retries are enabled, the HTML
 *                           report is written in blob format for
 *                           multi-shard merging, and the default web
 *                           target flips to "production".
 */
import { defineConfig, devices } from "@playwright/test";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

const here = fileURLToPath(new URL(".", import.meta.url));
const repoRoot = resolve(here, "..", "..");

const BASE_URL = process.env.PLAYWRIGHT_BASE_URL ?? "http://localhost:3100";
const IS_CI = Boolean(process.env.CI);

// Resolve the web runtime target. Explicit env wins; otherwise CI implies
// production, local implies development. Anything else is rejected loudly
// so a typo in CI config can't silently boot the wrong server.
const WEB_TARGET_RAW = process.env.VIBONITOR_E2E_WEB_TARGET?.trim();
const WEB_TARGET: "production" | "development" = (() => {
  if (WEB_TARGET_RAW === "production" || WEB_TARGET_RAW === "development") {
    return WEB_TARGET_RAW;
  }
  if (WEB_TARGET_RAW && WEB_TARGET_RAW.length > 0) {
    throw new Error(
      `[vibonitor/e2e] VIBONITOR_E2E_WEB_TARGET="${WEB_TARGET_RAW}" is not a valid value. ` +
        `Use "production" or "development".`
    );
  }
  return IS_CI ? "production" : "development";
})();

// `next start` needs `.next/` on disk. `next dev` compiles on demand.
// Either way the command runs inside `apps/web` via the workspace filter
// so scripts like `start:ci`/`dev` resolve against apps/web's package.json.
const WEB_SERVER_COMMAND =
  WEB_TARGET === "production"
    ? "pnpm --filter @vibonitor/web start:ci"
    : "pnpm --filter @vibonitor/web dev";

// Production `next start` comes up faster than `next dev`, but CI cold
// starts can still hit 30–45s during the first boot of a packaged image.
// Give both modes a generous ceiling so slow CI runners don't flake the
// suite before the server finishes listening.
const WEB_SERVER_TIMEOUT_MS = WEB_TARGET === "production" ? 180_000 : 120_000;

export default defineConfig({
  testDir: "./tests",
  fullyParallel: true,
  forbidOnly: IS_CI,
  retries: IS_CI ? 2 : 0,
  workers: IS_CI ? 1 : undefined,
  timeout: 60_000,
  expect: {
    timeout: 10_000
  },
  reporter: IS_CI
    ? [["blob"], ["list"], ["github"]]
    : [
        ["list"],
        ["html", { outputFolder: "playwright-report", open: "never" }]
      ],

  // Single place that boots the Next.js server so both projects share it.
  // `reuseExistingServer: !IS_CI` keeps local iteration fast when a
  // developer already has `pnpm web:dev` running in another terminal. In
  // CI we always boot our own server so the suite is hermetic and the
  // webServer command reflects the target mode exactly.
  webServer: {
    command: WEB_SERVER_COMMAND,
    cwd: repoRoot,
    url: BASE_URL,
    reuseExistingServer: !IS_CI,
    timeout: WEB_SERVER_TIMEOUT_MS,
    stdout: "pipe",
    stderr: "pipe",
    env: {
      // `next start -p 3100` hard-codes 3100; passing PORT via env lets a
      // future workflow override the port without rewriting the script.
      PORT: new URL(BASE_URL).port || "3100"
    }
  },

  // Build apps/desktop/dist/main.js before any desktop-scoped test runs.
  globalSetup: "./src/global-setup.ts",

  use: {
    baseURL: BASE_URL,
    trace: "on-first-retry",
    screenshot: "only-on-failure",
    video: "retain-on-failure"
  },

  projects: [
    {
      name: "web",
      // Pillar specs live at the top level of `tests/`. Parity-matrix
      // specs live under `tests/parity/` and are owned by the
      // `parity-matrix` project; exclude them here so the runtime
      // projects don't double-run them. Web-only specs live under
      // `tests/web/` — the desktop project filters them out below so
      // they are exercised exclusively against the Next.js runtime on
      // port 3100, which is their scope by design. Symmetrically,
      // desktop-only specs live under `tests/desktop/` — they exercise
      // the preload bridge / native PTY path that only exists inside
      // the Electron shell, so the web project filters them out here
      // to avoid spurious "missing window.vibonitor" failures.
      testMatch: /.*\.spec\.ts$/,
      testIgnore: /(parity|desktop)\//,
      use: {
        ...devices["Desktop Chrome"],
        baseURL: BASE_URL
      },
      metadata: {
        // Exposed to reporters so CI logs and the HTML report clearly
        // distinguish a dev-mode local run from a production CI run.
        webTarget: WEB_TARGET
      }
    },
    {
      name: "desktop",
      testMatch: /.*\.spec\.ts$/,
      // Skip both the cross-runtime matrix (owned by `parity-matrix`)
      // and the web-only specs under `tests/web/`. The latter target
      // the Next.js browser runtime explicitly and deliberately rely
      // on the absence of the desktop preload bridge; running them on
      // the Electron project would produce spurious failures.
      // Specs under `tests/desktop/` are owned by THIS project — they
      // exercise the preload bridge + native PTY contract that only
      // the Electron shell provides.
      testIgnore: /(parity|web)\//,
      // The desktop target boots its own Electron renderer via the
      // fixture, so we do not configure a browser device here. The
      // baseURL still matters because the web dev server backing the
      // renderer lives at the same origin and `workspace.gotoRoute()`
      // composes relative paths against it.
      use: {
        baseURL: BASE_URL
      },
      metadata: {
        webTarget: WEB_TARGET
      }
    },
    {
      // Cross-runtime assertions. These specs do NOT use the
      // `workspace` fixture — they talk to the shared Next.js API
      // surface to verify that seeding, reads, and writes look
      // identical no matter which runtime drove them. The
      // `dependencies` field makes Playwright run the two runtime
      // projects first so the matrix checks only fire once both
      // targets have produced artefacts.
      name: "parity-matrix",
      testMatch: /parity\/.*\.spec\.ts$/,
      dependencies: ["web", "desktop"],
      use: {
        baseURL: BASE_URL
      },
      metadata: {
        webTarget: WEB_TARGET,
        role: "parity-matrix"
      }
    }
  ]
});

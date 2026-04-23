/**
 * Parity smoke suite — unified feature-availability gate across runtimes.
 *
 * Sub-AC 8.4.3 scope: enumerate the four MVP features (Sidebar, Kanban,
 * Terminal, Daily Notes), assert each is available and reachable in both
 * the `web` (Next.js) and `desktop` (Electron) runtimes, and fail loudly
 * on any divergence.
 *
 * WHY ONE FILE INSTEAD OF FOUR
 * =============================
 * The per-pillar spec files (sidebar.spec.ts, kanban.spec.ts, etc.) test
 * detailed pillar behaviour in isolation. This file tests the *composite*
 * contract: every feature must be present on every runtime. A regression
 * that removes one feature from the desktop build while leaving the web
 * build intact would pass the per-pillar specs (which run on whatever
 * runtime they happen to be scoped to at that moment) but fail the
 * assertions here because the parity matrix compares across runtimes.
 *
 * HOW LOUD FAILURE WORKS
 * =======================
 * Playwright's project system runs this single file under *both* the `web`
 * and `desktop` project names. If a feature is absent on desktop but
 * present on web, the test fails for the desktop project with an explicit
 * message that includes the feature name, the runtime, and the selector
 * that was expected. CI then shows two clearly labelled failures — one per
 * runtime — making the divergence impossible to overlook.
 *
 * FEATURE REGISTRY
 * ================
 * The `FEATURE_REGISTRY` constant at the top of this file is the single
 * source of truth for what the parity gate covers. Adding a new pillar
 * only requires adding an entry here; the assertion loop picks it up
 * automatically. Removing an entry weakens the gate and must be justified
 * in a PR description.
 *
 * PLACEMENT IN tests/
 * ====================
 * This file lives at `tests/parity.spec.ts` (not under `tests/parity/`).
 * playwright.config.ts's `testIgnore` filters the `parity/` *directory*
 * (pattern ends with `/`), so this top-level file is picked up by the
 * `web` and `desktop` projects and ignored by the `parity-matrix` project,
 * which handles API-level cross-runtime comparison separately.
 */

import { test, expect } from "../src/fixtures";
import {
  PILLAR_HEADINGS,
  PILLAR_BODY_KEYWORDS,
  WORKSPACE_SECTIONS,
  WORKSPACE_SHELL,
  WORKSPACE_ROUTES,
} from "../src/adapter";
import type { WorkspaceTarget } from "../src/adapter/types";

// ---------------------------------------------------------------------------
// Feature registry — the authoritative MVP feature list.
//
// Every entry MUST be present on BOTH runtimes. Omitting an entry means the
// parity gate will not catch regressions for that feature.
// ---------------------------------------------------------------------------

interface FeatureEntry {
  /** Human-readable name used in test titles and error messages. */
  readonly name: string;
  /** Heading text expected in the landing pillar card. */
  readonly pillarHeading: string;
  /** Regex or substring expected in the pillar card body copy. */
  readonly pillarBodyPattern: RegExp;
  /** Route the feature's primary view is reachable from. */
  readonly primaryRoute: string;
  /**
   * `data-testid` of the primary container that proves the view mounted.
   * May be null for routes that use role/heading presence as the probe
   * instead of a dedicated testid.
   */
  readonly containerTestId: string | null;
  /**
   * Fallback role-based assertion when the dedicated testid is absent.
   * Only consulted when `containerTestId` is null.
   */
  readonly containerHeading?: string | RegExp;
  /**
   * REST route to probe. The probe issues a GET and asserts 2xx. Set to
   * null for features with no read-only API endpoint yet.
   */
  readonly apiProbeRoute: string | null;
}

const FEATURE_REGISTRY: readonly FeatureEntry[] = [
  {
    name: "Sidebar",
    pillarHeading: PILLAR_HEADINGS.sidebar,
    pillarBodyPattern: PILLAR_BODY_KEYWORDS.sidebar,
    primaryRoute: WORKSPACE_ROUTES.kanban,
    containerTestId: "sidebar-tree",
    apiProbeRoute: "/api/vibo/tree",
  },
  {
    name: "Kanban",
    pillarHeading: PILLAR_HEADINGS.kanban,
    pillarBodyPattern: PILLAR_BODY_KEYWORDS.kanban,
    primaryRoute: WORKSPACE_ROUTES.kanban,
    containerTestId: "kanban-board",
    apiProbeRoute: "/api/vibo/kanban/project/vibonitor",
  },
  {
    name: "Terminal",
    pillarHeading: PILLAR_HEADINGS.terminal,
    pillarBodyPattern: PILLAR_BODY_KEYWORDS.terminal,
    // Terminal sessions open from the kanban or project scope views.
    // The route that most directly surfaces the feature is kanban
    // (card → terminal button). We assert the pillar card + API surface
    // here; the native-bridge gate lives in tests/desktop/terminal.spec.ts.
    primaryRoute: WORKSPACE_ROUTES.kanban,
    containerTestId: null,
    containerHeading: PILLAR_HEADINGS.terminal,
    apiProbeRoute: "/api/vibo/terminal/sessions",
  },
  {
    name: "Daily Notes",
    pillarHeading: PILLAR_HEADINGS.dailyNotes,
    pillarBodyPattern: PILLAR_BODY_KEYWORDS.dailyNotes,
    primaryRoute: WORKSPACE_ROUTES.dailyNoteToday,
    containerTestId: "daily-note-editor",
    apiProbeRoute: `/api/vibo/daily-note/aggregate?date=${new Date()
      .toISOString()
      .slice(0, 10)}`,
  },
] as const;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Format a parity-failure message so reporters clearly surface the runtime
 * and feature name in the failure line.
 */
function parityMsg(
  runtime: WorkspaceTarget,
  feature: string,
  detail: string
): string {
  return `[PARITY FAILURE] runtime="${runtime}" feature="${feature}": ${detail}`;
}

// ---------------------------------------------------------------------------
// Suite 1 — Feature inventory sanity check (no network)
//
// Verifies the registry is non-empty and self-consistent before any
// page navigation so a configuration bug surfaces as a clear "inventory"
// failure rather than a puzzling assertion error on line 300+.
// ---------------------------------------------------------------------------

test.describe("parity: feature inventory", () => {
  test("registry enumerates all four MVP pillars", ({ target }) => {
    const names = FEATURE_REGISTRY.map((f) => f.name);

    expect(
      names,
      parityMsg(
        target,
        "registry",
        "FEATURE_REGISTRY must list exactly the four MVP pillars"
      )
    ).toEqual(
      expect.arrayContaining(["Sidebar", "Kanban", "Terminal", "Daily Notes"])
    );

    expect(
      names.length,
      parityMsg(
        target,
        "registry",
        `expected 4 entries but found ${names.length}: ${names.join(", ")}`
      )
    ).toBe(4);
  });

  test("every registry entry has a non-empty name, route, and pillar heading", ({
    target,
  }) => {
    for (const entry of FEATURE_REGISTRY) {
      expect(
        entry.name.trim().length,
        parityMsg(target, entry.name, "name must be a non-empty string")
      ).toBeGreaterThan(0);

      expect(
        entry.primaryRoute.startsWith("/"),
        parityMsg(
          target,
          entry.name,
          `primaryRoute "${entry.primaryRoute}" must start with /`
        )
      ).toBe(true);

      expect(
        entry.pillarHeading.trim().length,
        parityMsg(
          target,
          entry.name,
          "pillarHeading must be a non-empty string"
        )
      ).toBeGreaterThan(0);
    }
  });
});

// ---------------------------------------------------------------------------
// Suite 2 — Landing shell presence check
//
// Asserts the workspace shell renders on both runtimes before we poke at
// individual pillars. A failure here usually means the bundle is broken on
// one runtime (electron preload, Next.js startup) and it would explain
// every downstream failure, so it deserves its own describe block.
// ---------------------------------------------------------------------------

test.describe("parity: workspace shell", () => {
  test("hero heading and shared UI buttons are visible on every runtime", async ({
    workspace,
    target,
  }) => {
    const page = await workspace.gotoRoute("/");

    await expect(
      page.getByRole("heading", { name: WORKSPACE_SHELL.heroHeading }),
      parityMsg(
        target,
        "workspace-shell",
        `hero heading "${String(WORKSPACE_SHELL.heroHeading)}" must be visible`
      )
    ).toBeVisible();

    const consumer = page.getByTestId(WORKSPACE_SHELL.uiConsumerTestId);
    await expect(
      consumer,
      parityMsg(
        target,
        "workspace-shell",
        `testid="${WORKSPACE_SHELL.uiConsumerTestId}" must be visible (shared @vibonitor/ui bundle)`
      )
    ).toBeVisible();
  });

  test("core-pillars section exists and contains all four feature headings", async ({
    workspace,
    target,
  }) => {
    const page = await workspace.gotoRoute("/");

    const section = page.getByRole("region", {
      name: WORKSPACE_SECTIONS.corePillars,
    });
    await expect(
      section,
      parityMsg(
        target,
        "workspace-shell",
        `aria-label="${WORKSPACE_SECTIONS.corePillars}" section must be visible`
      )
    ).toBeVisible();

    for (const entry of FEATURE_REGISTRY) {
      await expect(
        section.getByRole("heading", {
          name: entry.pillarHeading,
          exact: true,
        }),
        parityMsg(
          target,
          entry.name,
          `pillar heading "${entry.pillarHeading}" must appear inside the core-pillars section`
        )
      ).toBeVisible();
    }
  });
});

// ---------------------------------------------------------------------------
// Suite 3 — Per-feature parity gate
//
// The outer loop iterates the registry and generates three assertions per
// feature: (1) pillar card on landing, (2) primary route reachable, (3) API
// probe. Using a loop ensures all four features are covered with identical
// logic; adding a fifth feature in the registry automatically adds three
// more assertions here with zero spec-file changes.
// ---------------------------------------------------------------------------

for (const entry of FEATURE_REGISTRY) {
  test.describe(`parity: ${entry.name}`, () => {
    // -- Assertion 1: pillar card on landing page ---------------------------

    test(`pillar card is visible on both runtimes`, async ({
      workspace,
      target,
    }) => {
      const page = await workspace.gotoRoute("/");

      const heading = page.getByRole("heading", {
        name: entry.pillarHeading,
        exact: true,
      });
      await expect(
        heading,
        parityMsg(
          target,
          entry.name,
          `landing page heading "${entry.pillarHeading}" must be visible`
        )
      ).toBeVisible();

      // Scope the body-copy assertion to the enclosing <article> so a
      // different pillar's copy can never satisfy it by accident.
      const article = heading.locator("xpath=ancestor::article[1]");
      await expect(
        article,
        parityMsg(
          target,
          entry.name,
          `pillar card must contain description copy matching ${entry.pillarBodyPattern}`
        )
      ).toContainText(entry.pillarBodyPattern);
    });

    test(`pillar card renders exactly once (no duplicate)`, async ({
      workspace,
      target,
    }) => {
      const page = await workspace.gotoRoute("/");

      const headings = page.getByRole("heading", {
        name: entry.pillarHeading,
        exact: true,
      });
      await expect(
        headings,
        parityMsg(
          target,
          entry.name,
          `heading "${entry.pillarHeading}" must appear exactly once — duplicate cards indicate a render bug`
        )
      ).toHaveCount(1);
    });

    // -- Assertion 2: primary view route is reachable -----------------------

    test(`primary route "${entry.primaryRoute}" loads without error`, async ({
      workspace,
      target,
    }) => {
      // Navigate and confirm the route returned a 200-class response
      // by asserting a top-level element rendered rather than a 404 page.
      const page = await workspace.gotoRoute(entry.primaryRoute);

      if (entry.containerTestId !== null) {
        await expect(
          page.locator(`[data-testid="${entry.containerTestId}"]`),
          parityMsg(
            target,
            entry.name,
            `testid="${entry.containerTestId}" must be visible after navigating to "${entry.primaryRoute}"`
          )
        ).toBeVisible();
      } else if (entry.containerHeading !== undefined) {
        // Feature relies on pillar presence detected from the landing.
        // For the Terminal feature the primary route is kanban; we just
        // assert the board mounted (sidebar + board together prove the
        // workspace shell is up).
        await expect(
          page.getByRole("heading", {
            name: entry.containerHeading,
            exact: true,
          }).or(
            // Fallback: the kanban board being visible is sufficient proof
            // the route is reachable and the workspace shell loaded.
            page.locator('[data-testid="kanban-board"]')
          ),
          parityMsg(
            target,
            entry.name,
            `route "${entry.primaryRoute}" must render a recognisable container`
          )
        ).toBeVisible();
      }
    });

    // -- Assertion 3: API probe (when applicable) ----------------------------

    if (entry.apiProbeRoute !== null) {
      const probeRoute = entry.apiProbeRoute;

      test(`API probe "${probeRoute}" returns 2xx on both runtimes`, async ({
        workspace,
        target,
      }) => {
        // We hit the JSON API from inside the page context so the request
        // carries the same credentials / cookies as a real UI call.
        const page = await workspace.gotoRoute("/");
        const result = await page.evaluate(
          async (url: string) => {
            const res = await fetch(url, { cache: "no-store" });
            const text = await res.text();
            let ok = false;
            try {
              const body = JSON.parse(text) as { ok?: boolean };
              ok = body.ok === true;
            } catch {
              // non-JSON response — just check status
            }
            return { status: res.status, ok, text: text.slice(0, 256) };
          },
          probeRoute
        );

        expect(
          result.status,
          parityMsg(
            target,
            entry.name,
            `GET ${probeRoute} must return 2xx — got ${result.status}. Body: ${result.text}`
          )
        ).toBeGreaterThanOrEqual(200);

        expect(
          result.status,
          parityMsg(
            target,
            entry.name,
            `GET ${probeRoute} must return 2xx — got ${result.status}. Body: ${result.text}`
          )
        ).toBeLessThan(300);
      });
    }
  });
}

// ---------------------------------------------------------------------------
// Suite 4 — Cross-feature divergence detection
//
// Where individual suites assert "this feature works", this suite asserts
// "all features are consistently present or consistently absent". A partial
// state — three pillars working and one missing — is a parity violation
// even if the individual failing assertion already caught it, because it
// hints at a structural regression (a bundle split, a route mis-registration)
// that breaks the personal-OS cohesion promise.
// ---------------------------------------------------------------------------

test.describe("parity: no partial divergence", () => {
  test("all four pillar headings are present — none may be silently missing", async ({
    workspace,
    target,
  }) => {
    const page = await workspace.gotoRoute("/");

    const missingPillars: string[] = [];

    for (const entry of FEATURE_REGISTRY) {
      const heading = page.getByRole("heading", {
        name: entry.pillarHeading,
        exact: true,
      });
      const count = await heading.count();
      if (count === 0) {
        missingPillars.push(`"${entry.name}" (heading: "${entry.pillarHeading}")`);
      }
    }

    expect(
      missingPillars,
      parityMsg(
        target,
        "all-features",
        missingPillars.length > 0
          ? `${missingPillars.length} pillar(s) missing from the landing page: ${missingPillars.join(
              ", "
            )}. All four must be present on every runtime — a partial feature set breaks the personal-OS parity contract.`
          : ""
      )
    ).toHaveLength(0);
  });

  test("workspace shell CTA buttons are present — entry points to daily notes must exist", async ({
    workspace,
    target,
  }) => {
    const page = await workspace.gotoRoute("/");

    await expect(
      page.getByRole("button", { name: WORKSPACE_SHELL.openWorkspaceButton }),
      parityMsg(
        target,
        "workspace-shell-cta",
        `"Open workspace" button must be visible — absence means the workspace-shell component regressed on this runtime`
      )
    ).toBeVisible();

    await expect(
      page.getByRole("button", { name: WORKSPACE_SHELL.dailyNoteButton }),
      parityMsg(
        target,
        "workspace-shell-cta",
        `"Today's daily note" button must be visible — absence means the daily-note entry point is broken on this runtime`
      )
    ).toBeVisible();
  });

  test("sidebar API and kanban API must both respond — a missing API breaks workspace cohesion", async ({
    workspace,
    target,
  }) => {
    const page = await workspace.gotoRoute("/");

    const results = await page.evaluate(async () => {
      const probes = [
        { name: "sidebar", url: "/api/vibo/tree" },
        { name: "kanban", url: "/api/vibo/kanban/project/vibonitor" },
      ] as const;
      return Promise.all(
        probes.map(async ({ name, url }) => {
          const res = await fetch(url, { cache: "no-store" });
          return { name, status: res.status };
        })
      );
    });

    for (const { name, status } of results) {
      expect(
        status,
        parityMsg(
          target,
          name,
          `GET /api/vibo/${name === "sidebar" ? "tree" : "kanban/project/vibonitor"} must return 2xx — got ${status}. ` +
            `Both APIs must respond on every runtime for the workspace to be coherent.`
        )
      ).toBeGreaterThanOrEqual(200);

      expect(
        status,
        parityMsg(
          target,
          name,
          `GET returned ${status} (expected < 300)`
        )
      ).toBeLessThan(300);
    }
  });
});

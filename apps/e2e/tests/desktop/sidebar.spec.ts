/**
 * Sidebar — desktop-target core flow.
 *
 * Mirrors `tests/web/sidebar.spec.ts` for the Electron shell. The
 * underlying Next.js bundle is identical on both targets, so most of
 * these assertions overlap deliberately — that is the point. Sub-AC 3
 * asks us to "verify the same core flows ... in the Electron shell",
 * because parity with the web target is the binding contract:
 *
 *   - The renderer must mount the workspace layout so the sidebar is
 *     present on every workspace route, exactly as it is on the web.
 *   - The tree API must be reachable from inside the renderer (it
 *     proxies to the same Next.js server, but a CSP / origin
 *     misconfiguration in the Electron shell would silently break
 *     `fetch("/api/...")` calls).
 *   - Layout-group navigation must keep the sidebar mounted between
 *     workspace routes — the "context-switch cost" UX promise.
 *
 * The cross-runtime pillar smoke (`tests/sidebar.spec.ts`) covers the
 * landing-page card and the empty-state. This file owns the in-shell
 * flow, including renderer-only assertions like "no full-page reload
 * fired during in-app navigation".
 */
import { test, expect } from "../../src/fixtures";
import { WORKSPACE_ROUTES } from "../../src/adapter/selectors";
import {
  seedProjectWithCards,
  type SeededHandle,
} from "../../src/fixtures/seed";

const SIDEBAR_ROOT = '[data-testid="sidebar-tree"]';

test.describe("desktop: sidebar core flow", () => {
  test.beforeEach(async ({ target }) => {
    test.skip(
      target !== "desktop",
      "desktop core-flow specs run inside the Electron shell only"
    );
  });

  test("workspace route mounts the sidebar region in the Electron renderer", async ({
    workspace,
  }) => {
    // Kanban is the canonical entry point — the sidebar layout is the
    // parent of both /kanban and /scope, so testing one proves the
    // group mounted. We use the workspace adapter so the navigation
    // happens inside the Electron BrowserWindow, not a chromium tab.
    const page = await workspace.gotoRoute(WORKSPACE_ROUTES.kanban);
    await expect(page.locator(SIDEBAR_ROOT)).toBeVisible();
  });

  test("tree API is reachable from inside the Electron renderer", async ({
    workspace,
  }) => {
    // A renderer-side fetch exercises the SAME network stack the
    // sidebar's React tree uses to hydrate. If the desktop shell ever
    // ships with a misconfigured CSP that blocks `fetch("/api/...")`,
    // this test fails at the request-not-200 line instead of letting
    // a silent UI hang slip through.
    const page = await workspace.gotoRoute(WORKSPACE_ROUTES.kanban);
    const probe = await page.evaluate(async () => {
      const res = await fetch("/api/vibo/tree", { cache: "no-store" });
      const body = (await res.json()) as {
        ok?: boolean;
        nodes?: unknown[];
        message?: string;
      };
      return {
        status: res.status,
        ok: body.ok ?? false,
        nodeCount: Array.isArray(body.nodes) ? body.nodes.length : -1,
        message: body.message ?? null,
      };
    });
    expect(probe.status).toBe(200);
    expect(probe.ok, `tree body ok=false (${probe.message ?? ""})`).toBe(true);
    expect(probe.nodeCount).toBeGreaterThanOrEqual(0);
  });

  test("navigating between sibling workspace routes keeps the sidebar mounted", async ({
    workspace,
  }) => {
    // Core UX invariant: the sidebar persists while the user moves
    // between Kanban ↔ Scope for the same project. A re-mount on each
    // route would lose scroll position + selected-node state — the
    // exact "context-switch cost" the product promises to reduce. We
    // verify the layout group is preserved by capturing the
    // sidebar-tree element handle before navigation and checking it
    // is still attached to the DOM after.
    const page = await workspace.gotoRoute(WORKSPACE_ROUTES.kanban);
    const sidebar = page.locator(SIDEBAR_ROOT);
    await expect(sidebar).toBeVisible();

    // Capture an attribute we can compare across the navigation. The
    // Next.js layout group reuses the same DOM node across sibling
    // routes — so its identity in the page does not change.
    const beforeNodeId = await sidebar.evaluate((el) => {
      const tag = (el as HTMLElement).dataset.persistenceMark;
      if (tag) return tag;
      const fresh = `mark-${Math.random().toString(36).slice(2)}`;
      (el as HTMLElement).dataset.persistenceMark = fresh;
      return fresh;
    });

    await workspace.gotoRoute(WORKSPACE_ROUTES.scope);
    await expect(sidebar).toBeVisible();

    const afterNodeId = await sidebar.evaluate(
      (el) => (el as HTMLElement).dataset.persistenceMark ?? null
    );

    // If the layout group remounted, the dataset attribute we set
    // above would be gone (a fresh DOM node has no marker). The
    // assertion is intentionally tolerant: a real full nav would
    // wipe the marker entirely; a layout-preserving nav must keep
    // it identical.
    expect(
      afterNodeId,
      "sidebar DOM node lost its persistence marker — the workspace layout group remounted"
    ).toBe(beforeNodeId);
  });

  test.describe("seeded", () => {
    let seeded: SeededHandle | null = null;
    let seedError: string | null = null;

    test.beforeAll(async ({ request }) => {
      try {
        seeded = await seedProjectWithCards(request, {
          projectId: "e2e-desktop-sidebar",
          projectTitle: "E2E Desktop Sidebar",
          cardCount: 1,
        });
      } catch (err) {
        seedError = err instanceof Error ? err.message : String(err);
      }
    });

    test.afterAll(async () => {
      await seeded?.cleanup();
    });

    test("seeded project surfaces in the renderer-side tree fetch", async ({
      workspace,
    }) => {
      test.skip(!seeded, `seed fixture unavailable: ${seedError ?? "unknown"}`);

      const page = await workspace.gotoRoute(WORKSPACE_ROUTES.kanban);
      const found = await page.evaluate(async (projectId) => {
        const res = await fetch("/api/vibo/tree", { cache: "no-store" });
        const body = (await res.json()) as {
          ok: boolean;
          nodes: Array<{ id: string; kind: string; title: string }>;
        };
        if (!body.ok) return { ok: false as const };
        const node = body.nodes.find((n) => n.id === projectId);
        return {
          ok: true as const,
          present: Boolean(node),
          kind: node?.kind ?? null,
        };
      }, seeded!.projectId);

      expect(found.ok).toBe(true);
      if (!found.ok) return;
      expect(
        found.present,
        `seeded project "${seeded!.projectId}" must show up in /api/vibo/tree from the renderer`
      ).toBe(true);
      expect(found.kind).toBe("project");
    });
  });
});

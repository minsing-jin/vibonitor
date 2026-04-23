/**
 * Terminal — desktop-target core flow.
 *
 * Mirrors `tests/web/terminal.spec.ts` for the Electron shell. This
 * file exercises the BROWSER-FACING half of the terminal pillar — the
 * pillar UI surface, the preload bridge presence as advertised to the
 * renderer, and the kanban-card detail-panel reachability — the same
 * way the web spec asserts the REST surface.
 *
 * The deeper PTY contract (spawn / write / data-event / kill via the
 * IPC bridge) lives in `tests/desktop/native-pty.spec.ts` so a pillar-
 * UI regression and a native-PTY regression report independently.
 *
 * Why this file is separate from the cross-runtime pillar spec at
 * `tests/terminal.spec.ts`:
 *   - The pillar spec asserts BOTH runtimes show the same copy. This
 *     spec asserts behaviour that is meaningless on the web target —
 *     the preload bridge metadata, the resolver picking the native
 *     `node-pty` adapter, and the desktop renderer's network access
 *     to `/api/vibo/terminal/list` (CSP / origin sanity).
 */
import { test, expect } from "../../src/fixtures";
import { PILLAR_BODY_KEYWORDS, PILLAR_HEADINGS } from "../../src/adapter";
import { WORKSPACE_ROUTES } from "../../src/adapter/selectors";
import {
  seedProjectWithCards,
  type SeededHandle,
} from "../../src/fixtures/seed";

test.describe("desktop: terminal core flow", () => {
  test.beforeEach(async ({ target }) => {
    test.skip(
      target !== "desktop",
      "desktop core-flow specs run inside the Electron shell only"
    );
  });

  test("pillar card renders inside the Electron renderer", async ({
    workspace,
  }) => {
    const page = await workspace.gotoRoute(WORKSPACE_ROUTES.landing);

    const heading = page.getByRole("heading", {
      name: PILLAR_HEADINGS.terminal,
      exact: true,
    });
    await expect(heading).toBeVisible();

    const article = heading.locator("xpath=ancestor::article[1]");
    await expect(article).toContainText(PILLAR_BODY_KEYWORDS.terminal);
  });

  test("pillar copy promises cwd + history + scrollback survive restart", async ({
    workspace,
  }) => {
    // The desktop runtime is the only one that can deliver this
    // promise without server-side state, so the copy MUST stay
    // present in the Electron build. A regression here would mean
    // the marketing/UX promise drifted out of sync with the
    // implementation file's actual capabilities.
    const page = await workspace.gotoRoute(WORKSPACE_ROUTES.landing);
    const article = page
      .getByRole("heading", { name: PILLAR_HEADINGS.terminal, exact: true })
      .locator("xpath=ancestor::article[1]");

    for (const needle of ["cwd", "history", "scrollback", "restart"]) {
      await expect(article).toContainText(needle, { ignoreCase: true });
    }
  });

  test("preload bridge advertises the IPC channels the terminal adapter rides on", async ({
    workspace,
  }) => {
    // The renderer-side `@vibonitor/ui/terminal` package's
    // `resolveTerminalAdapter()` picks the native path iff the bridge
    // exposes invoke/subscribe on `runtime/terminal.*`. We verify the
    // bridge surface here so a future preload tweak that drops the
    // subscribe entry point fails this test, not deep inside an xterm
    // mount that has no IPC stream to listen to.
    await workspace.gotoRoute(WORKSPACE_ROUTES.landing);
    const probe = await workspace.page.evaluate(() => {
      const w = window as unknown as {
        vibonitor?: {
          runtime?: string;
          ipc?: { invoke?: unknown; subscribe?: unknown };
        };
      };
      return {
        runtime: w.vibonitor?.runtime ?? null,
        hasInvoke: typeof w.vibonitor?.ipc?.invoke === "function",
        hasSubscribe: typeof w.vibonitor?.ipc?.subscribe === "function",
      };
    });
    expect(probe.runtime).toBe("desktop");
    expect(probe.hasInvoke).toBe(true);
    expect(probe.hasSubscribe).toBe(true);
  });

  test("terminal list endpoint is reachable from inside the renderer", async ({
    workspace,
  }) => {
    // Even on the desktop target the renderer can fall back to the
    // REST surface for diagnostics + cross-runtime consistency. A 200
    // here proves the Electron shell's CSP / origin allows the same
    // `/api/vibo/terminal/list` requests the web target uses.
    const page = await workspace.gotoRoute(WORKSPACE_ROUTES.landing);
    const probe = await page.evaluate(async () => {
      const res = await fetch(
        "/api/vibo/terminal/list?scope=project&scopeId=desktop-renderer-probe",
        { cache: "no-store" }
      );
      const body = (await res.json()) as {
        ok?: boolean;
        sessions?: unknown[];
      };
      return {
        status: res.status,
        ok: body.ok ?? false,
        sessionsIsArray: Array.isArray(body.sessions),
      };
    });
    expect(probe.status).toBe(200);
    expect(probe.ok).toBe(true);
    expect(probe.sessionsIsArray).toBe(true);
  });

  // -------------------------------------------------------------------------
  // Seeded flow — kanban card → detail panel reachability inside the
  // Electron shell, so the per-card terminal entry point has a real
  // panel to live inside.
  // -------------------------------------------------------------------------
  test.describe("seeded", () => {
    let seeded: SeededHandle | null = null;
    let seedError: string | null = null;

    test.beforeAll(async ({ request }) => {
      try {
        seeded = await seedProjectWithCards(request, {
          projectId: "e2e-desktop-terminal",
          projectTitle: "E2E Desktop Terminal",
          cardCount: 1,
        });
      } catch (err) {
        seedError = err instanceof Error ? err.message : String(err);
      }
    });

    test.afterAll(async () => {
      await seeded?.cleanup();
    });

    test("opening a kanban card detail panel succeeds in the Electron renderer", async ({
      workspace,
    }) => {
      test.skip(!seeded, `seed fixture unavailable: ${seedError ?? "unknown"}`);

      const page = await workspace.gotoRoute(
        `/project/${encodeURIComponent(seeded!.projectId)}/kanban`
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
});

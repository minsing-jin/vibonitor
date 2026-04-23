/**
 * Daily Notes — desktop-target core flow.
 *
 * Mirrors `tests/web/daily-notes.spec.ts` for the Electron shell.
 * The daily-note surface uses three layers (bare redirect, dated
 * editor route, aggregate + save endpoints). Sub-AC 3 asks us to
 * confirm the same core flows survive the Electron boot, so we
 * exercise:
 *
 *   1. The bare `/daily-note` route resolves to today's ISO date.
 *   2. The editor renders a real `<textarea>` and Save button inside
 *      the renderer.
 *   3. The aggregate endpoint is reachable from the renderer and
 *      returns the `sections` shape.
 *
 * We deliberately do NOT trigger a real `/api/vibo/daily-note/save`
 * write here — the route writes `.vibomonitor/today.md` when the
 * default `VIBO_LOCAL_WRITE_ENABLED` flag is on, and clobbering a
 * developer's working daily note during a smoke run is hostile.
 * The web-target spec already covers the sandboxed-path write
 * branch; replicating it here would only retest the SAME server.
 */
import { test, expect } from "../../src/fixtures";

const EDITOR_ROOT = '[data-testid="daily-note-editor"]';

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

test.describe("desktop: daily-note core flow", () => {
  test.beforeEach(async ({ target }) => {
    test.skip(
      target !== "desktop",
      "desktop core-flow specs run inside the Electron shell only"
    );
  });

  test("bare /daily-note resolves to today's ISO-dated route inside the renderer", async ({
    workspace,
  }) => {
    // The redirect runs server-side; we just need to confirm the
    // Electron renderer follows it instead of stalling on a blank
    // shell. Tolerate a one-day drift either side because the
    // server clock is UTC and the runner's local time may straddle
    // a midnight boundary.
    const page = await workspace.gotoRoute("/daily-note");
    await expect(page).toHaveURL(/\/daily-note\/\d{4}-\d{2}-\d{2}(?:\?.*)?$/);

    const pathname = new URL(page.url()).pathname;
    const match = pathname.match(/\/daily-note\/(\d{4}-\d{2}-\d{2})$/);
    expect(match, `expected ISO-dated path, got ${pathname}`).not.toBeNull();
    const resolvedDate = match![1];

    const today = Date.now();
    const resolved = new Date(`${resolvedDate}T00:00:00Z`).getTime();
    const drift = Math.abs(resolved - today);
    expect(
      drift,
      `resolved date ${resolvedDate} is more than 1 day from now`
    ).toBeLessThan(2 * 24 * 60 * 60 * 1000);
  });

  test("date-specific editor renders textarea + Save button in the Electron renderer", async ({
    workspace,
  }) => {
    const page = await workspace.gotoRoute(`/daily-note/${todayIso()}`);
    const editor = page.locator(EDITOR_ROOT);
    await expect(editor).toBeVisible();

    const textarea = editor.locator("textarea");
    await expect(textarea).toBeVisible();
    await expect(textarea).toBeEditable();

    const saveButton = editor.getByRole("button", { name: /^save$/i });
    await expect(saveButton).toBeVisible();
  });

  test("editor accepts keyboard input under Electron without breaking React state", async ({
    workspace,
  }) => {
    // Renderer-specific smoke: the editor stores its value in local
    // state — a regression in onChange would manifest as the textarea
    // refusing edits. We type a stamp and read it back.
    const page = await workspace.gotoRoute(`/daily-note/${todayIso()}`);
    const textarea = page.locator(`${EDITOR_ROOT} textarea`);
    await expect(textarea).toBeEditable();

    const stamp = `e2e-desktop-${Date.now()}`;
    await textarea.click();
    await textarea.pressSequentially(stamp);
    const value = await textarea.inputValue();
    expect(value).toContain(stamp);
  });

  test("aggregate endpoint is reachable from the renderer with the sections shape", async ({
    workspace,
  }) => {
    const date = todayIso();
    const page = await workspace.gotoRoute(`/daily-note/${date}`);
    const probe = await page.evaluate(async (iso) => {
      const res = await fetch(
        `/api/vibo/daily-note/aggregate?date=${encodeURIComponent(iso)}`,
        { cache: "no-store" }
      );
      const body = (await res.json()) as {
        ok?: boolean;
        sections?: {
          date?: string;
          kanbanMoves?: unknown;
          terminalActivity?: unknown;
          githubActivity?: unknown;
        };
        message?: string;
      };
      return {
        status: res.status,
        ok: body.ok ?? false,
        sectionDate: body.sections?.date ?? null,
        kanbanMovesIsArray: Array.isArray(body.sections?.kanbanMoves),
        terminalActivityIsArray: Array.isArray(body.sections?.terminalActivity),
        githubActivityShape:
          body.sections?.githubActivity === null
            ? "null"
            : typeof body.sections?.githubActivity,
        message: body.message ?? null,
      };
    }, date);

    expect(probe.status).toBe(200);
    expect(probe.ok, `body ok=false (${probe.message ?? ""})`).toBe(true);
    expect(probe.sectionDate).toBe(date);
    expect(probe.kanbanMovesIsArray).toBe(true);
    expect(probe.terminalActivityIsArray).toBe(true);
    // githubActivity may be null on blank workspaces / missing PAT.
    expect(["null", "object"]).toContain(probe.githubActivityShape);
  });

  test("aggregate endpoint 400s on an invalid date when called from the renderer", async ({
    workspace,
  }) => {
    const page = await workspace.gotoRoute(`/daily-note/${todayIso()}`);
    const probe = await page.evaluate(async () => {
      const res = await fetch("/api/vibo/daily-note/aggregate?date=not-a-date", {
        cache: "no-store",
      });
      const body = (await res.json()) as { ok: boolean; message?: string };
      return { status: res.status, ok: body.ok };
    });
    expect(probe.status).toBe(400);
    expect(probe.ok).toBe(false);
  });
});

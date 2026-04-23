/**
 * Daily Notes — web-target core flow.
 *
 * The daily-note surface is three layers:
 *
 *   1. `/daily-note` — bare route that redirects to today's ISO date.
 *   2. `/daily-note/<YYYY-MM-DD>` — editor + auto-aggregated sections +
 *      AI briefing.
 *   3. `/api/vibo/daily-note/{aggregate,save}` — read + write layer
 *      the client rides on.
 *
 * These assertions lock the web runtime's half of that contract:
 *   - The bare redirect resolves to a date the server considers valid.
 *   - The editor page renders a real `<textarea>` and a Save button
 *     (feature-complete surface for the MVP; the pillar card carries
 *     the promise of auto-aggregation copy, exercised in the shared
 *     spec).
 *   - The aggregate endpoint returns the `sections` shape the client
 *     expects on both blank and seeded workspaces.
 *   - Validation failures on the save endpoint stay 4xx.
 *
 * We deliberately avoid triggering a real file-write to `.vibomonitor/
 * today.md` — the save route writes unconditionally when the default
 * `VIBO_LOCAL_WRITE_ENABLED` flag is on, and clobbering a developer's
 * working daily note during a smoke run would be hostile. We use a
 * sandboxed relativePath under `.vibomonitor/.sync/` so the spec can
 * verify the write-mode path without touching real user state.
 */
import { expect, test, type Page } from "@playwright/test";

const WEB_BASE_URL =
  process.env.PLAYWRIGHT_BASE_URL ?? "http://localhost:3100";

const EDITOR_ROOT = '[data-testid="daily-note-editor"]';

async function gotoWeb(page: Page, path: string): Promise<void> {
  const url = new URL(path, WEB_BASE_URL).toString();
  await page.goto(url, { waitUntil: "domcontentloaded" });
}

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

test.describe("web: daily-note core flow", () => {
  test("bare /daily-note resolves to today's ISO date URL", async ({
    page,
  }) => {
    // The server-side redirect uses `new Date().toISOString().slice(0, 10)`.
    // We tolerate a one-day drift either side because the redirect
    // resolves against UTC while the test runner clock may be any
    // local zone, and a day-boundary race should not flake CI.
    await gotoWeb(page, "/daily-note");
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

  test("date-specific editor renders textarea and Save button", async ({
    page,
  }) => {
    await gotoWeb(page, `/daily-note/${todayIso()}`);
    const editor = page.locator(EDITOR_ROOT);
    await expect(editor).toBeVisible();

    const textarea = editor.locator("textarea");
    await expect(textarea).toBeVisible();
    await expect(textarea).toBeEditable();

    const saveButton = editor.getByRole("button", { name: /^save$/i });
    await expect(saveButton).toBeVisible();
  });

  test("editor accepts keyboard input without breaking React state", async ({
    page,
  }) => {
    // Browser-specific smoke: the editor stores its value in local
    // state (markdown is not persisted until Save), so a regression
    // in the onChange handler would show up as the textarea refusing
    // edits. We type a stamp and read the value back.
    await gotoWeb(page, `/daily-note/${todayIso()}`);
    const textarea = page.locator(`${EDITOR_ROOT} textarea`);
    await expect(textarea).toBeEditable();

    const stamp = `e2e-web-${Date.now()}`;
    await textarea.click();
    // Append — the initial value is "# Today\n\n" so we don't clear,
    // we just make sure user input is captured.
    await textarea.pressSequentially(stamp);
    const value = await textarea.inputValue();
    expect(value).toContain(stamp);
  });

  test("aggregate endpoint returns the sections shape for today", async ({
    request,
  }) => {
    const date = todayIso();
    const res = await request.get(
      `/api/vibo/daily-note/aggregate?date=${encodeURIComponent(date)}`
    );
    expect(res.status()).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      sections?: {
        date: string;
        kanbanMoves: unknown[];
        terminalActivity: unknown[];
        githubActivity: unknown | null;
      };
    };
    expect(body.ok).toBe(true);
    expect(body.sections?.date).toBe(date);
    expect(Array.isArray(body.sections?.kanbanMoves)).toBe(true);
    expect(Array.isArray(body.sections?.terminalActivity)).toBe(true);
    // githubActivity may be null on blank workspaces / missing PAT.
    expect(
      body.sections?.githubActivity === null ||
        typeof body.sections?.githubActivity === "object"
    ).toBe(true);
  });

  test("aggregate endpoint 400s on an invalid date", async ({ request }) => {
    const res = await request.get("/api/vibo/daily-note/aggregate?date=not-a-date");
    expect(res.status()).toBe(400);
    const body = (await res.json()) as { ok: boolean; message?: string };
    expect(body.ok).toBe(false);
  });

  test("save endpoint rejects bad JSON with a 400", async ({ request }) => {
    const res = await request.post("/api/vibo/daily-note/save", {
      headers: { "content-type": "application/json" },
      data: "not json at all",
    });
    expect(res.status()).toBe(400);
  });

  test("save endpoint refuses a path that escapes the workspace root", async ({
    request,
  }) => {
    const res = await request.post("/api/vibo/daily-note/save", {
      data: {
        date: todayIso(),
        markdown: "# escape attempt",
        // A `..`-prefixed relative path would resolve outside the
        // workspace; the handler's path-traversal guard must 400.
        relativePath: "../../escape.md",
      },
    });
    expect(res.status()).toBe(400);
    const body = (await res.json()) as { ok: boolean; message?: string };
    expect(body.ok).toBe(false);
    expect(body.message ?? "").toMatch(/escape|workspace/i);
  });

  test("save endpoint writes to a sandboxed relativePath without touching today.md", async ({
    request,
  }) => {
    // We target `.vibomonitor/.sync/.e2e-web-daily-note-<stamp>.md`
    // so a successful write lands on a disposable path inside the
    // already-git-ignored `.sync/` directory. The assertion covers
    // both default modes the route can return (`write` when local
    // writes are enabled — the dev default — and `dry-run` when the
    // operator has opted out).
    const relativePath = `.vibomonitor/.sync/.e2e-web-daily-note-${Date.now()}.md`;
    const res = await request.post("/api/vibo/daily-note/save", {
      data: {
        date: todayIso(),
        markdown: `# e2e web daily-note probe\n\nwritten at ${new Date().toISOString()}`,
        relativePath,
      },
    });
    expect(
      res.ok(),
      `save status=${res.status()} ${await res.text().catch(() => "")}`
    ).toBe(true);
    const body = (await res.json()) as {
      ok: boolean;
      mode?: string;
      path?: string;
    };
    expect(body.ok).toBe(true);
    expect(["write", "dry-run"]).toContain(body.mode ?? "");
    expect(body.path).toBe(relativePath);
  });
});

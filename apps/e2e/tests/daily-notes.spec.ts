/**
 * Daily Notes pillar — feature-parity smoke.
 *
 * The auto-aggregating daily note (kanban moves, terminal logs, GitHub
 * activity, 3-line AI briefing from `utils/summarize.ts`) ships in a
 * later sub-AC. Today we assert the pillar is advertised on the
 * workspace shell on both runtimes and the "Today's daily note" CTA is
 * reachable — because that CTA is the seed of the soon-to-land daily
 * note route.
 */
import { test, expect } from "../src/fixtures";
import {
  PILLAR_BODY_KEYWORDS,
  PILLAR_HEADINGS,
  WORKSPACE_SHELL
} from "../src/adapter";

test.describe("pillar: daily notes", () => {
  test("pillar card is visible on every runtime", async ({ workspace }) => {
    const page = await workspace.gotoRoute("/");

    const heading = page.getByRole("heading", {
      name: PILLAR_HEADINGS.dailyNotes,
      exact: true
    });
    await expect(heading).toBeVisible();

    const article = heading.locator("xpath=ancestor::article[1]");
    await expect(article).toContainText(PILLAR_BODY_KEYWORDS.dailyNotes);
  });

  test("pillar copy mentions the auto-aggregation inputs", async ({
    workspace
  }) => {
    const page = await workspace.gotoRoute("/");
    const article = page
      .getByRole("heading", { name: PILLAR_HEADINGS.dailyNotes, exact: true })
      .locator("xpath=ancestor::article[1]");

    // Each input the MVP spec names must be present so a copy regression
    // on either runtime fails the parity gate immediately.
    for (const needle of ["moves", "logs", "GitHub activity", "AI briefing"]) {
      await expect(article).toContainText(needle, { ignoreCase: true });
    }
  });

  test("today's-daily-note CTA is the entry point on both runtimes", async ({
    workspace
  }) => {
    const page = await workspace.gotoRoute("/");

    const cta = page.getByRole("button", {
      name: WORKSPACE_SHELL.dailyNoteButton
    });
    await expect(cta).toBeVisible();
    await expect(cta).toBeEnabled();
  });

  test("daily-note route renders an editable textarea and a Save button", async ({
    workspace
  }) => {
    // Visit the bare `/daily-note` route which redirects the user to
    // today's ISO date. The editor is a shared primitive so the same
    // testid survives the workspace shell swap between web + desktop.
    const page = await workspace.gotoRoute("/daily-note");

    const editor = page.locator('[data-testid="daily-note-editor"]');
    await expect(editor).toBeVisible();

    const textarea = editor.locator("textarea");
    await expect(textarea).toBeVisible();
    await expect(textarea).toBeEditable();

    const saveButton = editor.getByRole("button", { name: /^save$/i });
    await expect(saveButton).toBeVisible();
    // We deliberately do NOT click Save here — the handler writes
    // `.vibomonitor/today.md` only when `VIBO_WRITE_ENABLED=true`,
    // which defaults false. Triggering it during a smoke run on a
    // developer machine could clobber their working file.
  });
});

/**
 * Shared selectors for the feature-parity smoke suite.
 *
 * Centralising selectors here means a single test-id rename only needs to
 * update one file, and it makes the spec bodies read like a checklist of
 * feature presence rather than a tangle of CSS / role queries.
 *
 * Today the app renders a scaffold landing page with four "pillar" cards
 * (Sidebar / Kanban / Terminals / Daily Note). Future sub-ACs will grow
 * real routes for each pillar — these constants are structured so that
 * when those routes land, we replace the pillar-card lookups with the
 * richer view lookups without touching the spec files.
 */

/**
 * Workspace routes the smoke suite navigates to. The leading `/` keeps the
 * call sites consistent with Playwright's `page.goto()` semantics.
 *
 * Additional routes (daily-note, kanban, terminal, project scope) will be
 * appended here as the UI grows. Unknown routes still resolve to the
 * landing page thanks to Next.js' default 404 fallback; specs should fail
 * on missing content, not on navigation.
 */
export const WORKSPACE_ROUTES = {
  landing: "/",
  // Extended-smoke routes — exercised by the per-pillar real-interaction
  // tests added in P10. Keep in sync with the Next.js app-router paths
  // under apps/web/app/(workspace)/.
  kanban: "/project/vibonitor/kanban",
  scope: "/project/vibonitor/scope",
  dailyNoteToday: "/daily-note",
  dailyNoteByDate: (iso: string) => `/daily-note/${iso}`
} as const;

/**
 * The scaffold landing page exposes each pillar as a `<article>` child of
 * the `aria-label="Core pillars"` section. We look the pillars up by their
 * visible heading text because that is what a human user navigates by, and
 * it is what a broken parity test should flag in the trace viewer.
 */
export const PILLAR_HEADINGS = {
  sidebar: "Sidebar",
  kanban: "Kanban",
  terminal: "Terminals",
  dailyNotes: "Daily Note"
} as const;

/** Human-readable descriptions that must accompany each pillar card. */
export const PILLAR_BODY_KEYWORDS = {
  sidebar: /Notion-style collapsible hierarchy/i,
  kanban: /Issue-based board with full GitHub sync/i,
  terminal: /Embedded sessions on every project node/i,
  dailyNotes: /Auto-aggregated moves, logs, and GitHub activity/i
} as const;

/**
 * The landing header / hero. Used to assert the workspace shell itself
 * rendered before we start poking at the pillar cards.
 */
export const WORKSPACE_SHELL = {
  heroHeading: /Personal OS for vibecoding/i,
  uiConsumerTestId: "ui-package-consumer",
  openWorkspaceButton: /Open workspace/i,
  dailyNoteButton: /Today.?s daily note/i
} as const;

/** Section landmarks surfaced by `aria-label`. */
export const WORKSPACE_SECTIONS = {
  corePillars: "Core pillars"
} as const;

/**
 * Scope / Roadmap page selectors. Mirrors `data-testid` values emitted by
 * `<ScopeView>` + `<MilestoneList>` in `@vibonitor/ui/scope`. Centralising
 * these here means a future rename only needs to update one file.
 */
export const SCOPE_VIEW = {
  root: "scope-view",
  northStar: "scope-north-star",
  currentFocus: "scope-current-focus",
  successMetric: "scope-success-metric",
  principleEditor: "principle-editor",
  milestoneList: "milestone-list",
  milestoneRow: "milestone-row"
} as const;

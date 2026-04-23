# Gap Scan — Perpetual Pass 1

Branch: `ooo/run/vibonitor-pivot`  •  Scope: read-only comparison of
PLAN (seed.yaml + seed-supplement.md + CLAUDE.md + README.md +
verification-artifact.md) against the actual code in `apps/*`,
`packages/*`, `lib/*`, and `scripts/*`.

Verification-artifact claims 10/10 AC pass; this scan looks specifically
for **semantic / integration / usability drift** that the green-build
claim hides. Entries are ordered by (user-impact × 1 / implementation-cost).
Code anchors are file-relative with `:line` where a pointer is load-bearing.

---

## Prioritized gap list

```
[1] AC 7 / onboarding — Daily-note project-day briefing ALWAYS ignores currentFocus + milestonesSummary
    Spec: seed AC 7 ties briefing to "today's kanban moves/terminal logs/GitHub activity"; gap-A adds "currentFocus" as first-class project header.
    Reality: apps/web/app/(workspace)/daily-note/[date]/daily-note-client.tsx:70-72 hard-codes `currentFocus: ""` and `milestonesSummary: ""` with a TODO-style comment; route `/api/vibo/agent/briefing` (variant: project-day) therefore never sees manifest-derived context even though the manifest GET route works.
    Fix: the client should fetch `/api/vibo/project/<projectId>/manifest` when `projectId` is present and feed currentFocus + a milestonesSummary line into buildProjectDayInput (single file change).
    Priority: HIGH

[2] AC 10 / North-Star — Daily-note page is not reachable from the workspace sidebar or header
    Spec: "non-goal: context-switch cost reduction"; multi-context session must go scope → kanban → card terminal → daily note → back without manual re-navigation.
    Reality: sidebar (apps/web/app/(workspace)/workspace-sidebar.tsx) only routes daily-note activation when a `daily_note`-kind node is clicked, but db-seed.ts creates the `daily_notes` folder node empty (no child daily_note nodes). The workspace header (workspace-header.tsx) renders no daily-note link either. The only entry is the landing page "Open workspace" button linking to `/daily-note`.
    Fix: add a permanent "Today" link in `<WorkspaceHeader>` (and/or auto-create a `daily_note` child for today in db-seed / on first tree GET) so daily note is one click from anywhere.
    Priority: HIGH

[3] AC 5 / durability — Terminal-dock does NOT serialize scrollback on a web-host shutdown or route change
    Spec: "full restore on restart"; closing app must persist scrollback + history to `.vibomonitor/.sessions/<id>/`.
    Reality: TerminalPane unmount calls `onSerialize` + adapter `destroy` (packages/ui/src/terminal/TerminalSession.tsx:189), but destroy sends DELETE `/api/vibo/terminal/[id]` which KILLS the PTY and marks it "exited". That means navigating away from a project (e.g. Kanban → Scope re-keys the pane via `key={scope.kind}:${scope.id}`) terminates the PTY instead of detaching. There is no "suspend" adapter call. Consequence: a real restart never restores — only pre-close scrollback remains.
    Fix: introduce `adapter.detach(sessionId, serialized)` that posts scrollback + history WITHOUT killing the process and flips status to "suspended"; let DELETE remain only for explicit close buttons.
    Priority: HIGH

[4] AC 1 / integration — `appMeta.set("project:<id>:github", …)` is written but NEVER read
    Spec: file watcher + SQLite index keep SSOT consistent; sync routes must resolve owner/repo.
    Reality: `apps/web/app/api/vibo/tree/route.ts:123-134` stores the pointer; `loadProjectContext` in `apps/web/app/api/vibo/sync/_lib/context.ts:45-66` resolves owner/repo from the first `sync_state` row with remote_owner + falls back to `VIBONITOR_GITHUB_OWNER`/`_REPO` env, never from appMeta. So users who create a project via the sidebar with a GitHub pointer cannot push/pull until they also manually populate `sync_state` or env vars.
    Fix: extend `loadProjectContext` to read appMeta's `project:<id>:github` and seed the first pull by creating a placeholder `sync_state` row using that owner/repo. ~15 lines.
    Priority: HIGH

[5] AC 4 / UX — Default kanban columns don't match the issue `status` column that the create route writes
    Spec: board renders GitHub-backed issues with full-field support.
    Reality: `KanbanPageClient` hardcodes columns `open / in_progress / blocked / closed` (kanban-client.tsx:19-24). The `KanbanCreateIssueModal` defaults its `status` to whichever column was clicked, but the seeded projects have zero issues and the create route accepts any status string and just persists it. Dragging onto any of these columns writes `status: "open" | "in_progress" | …`, none of which are valid GitHub issue states. When push fires, sync's render coerces `github_state` from a separate column — but there's no UI to pick labels or a real state mapping, so the kanban `status` is effectively a local-only notion disguised as GitHub state.
    Fix: either (a) rename `columns.id` to match a stable label/metadata field, or (b) add an explicit "map kanban status → github state+labels" option on the column header. Single PR of ~50 lines in types.ts + hooks.ts.
    Priority: MED

[6] AC 6 / UX — Conflict-resolution dialog has no UI discovery for non-kanban entities
    Spec: "3-way merge on every synced entity"; base-snapshot helpers are written generically.
    Reality: `/api/vibo/sync/pull` filters `if (row.entity_type !== "kanban_issue") continue` (pull/route.ts:68). `/sync/push` + `/sync/resolve` only expose kanban_issue rows. Manifests, roadmap_milestones, daily_notes never participate in the sync pipeline even though they have repository classes. This is strictly correct-by-supplement (scope is local-only) but means tree-node renames, files, and anything else that might ever mirror to GitHub have no path forward — violating "full GitHub field sync" for anything non-issue.
    Fix: document the restriction explicitly in README (+ CLAUDE.md) and add a runtime assertion so future entity_types fail loud instead of silently skipping. ~10 lines.
    Priority: MED

[7] AC 9 / constraint drift — Dry-run gate on `/api/vibo/agent/briefing` reads legacy `VIBO_WRITE_ENABLED` only
    Spec: local-write split in write-flags.ts uses `VIBO_LOCAL_WRITE_ENABLED` (default true) as the new knob.
    Reality: briefing/route.ts:91-94 defines its own `writeEnabled()` reading `process.env.VIBO_WRITE_ENABLED === "true"`. With the default .env (`VIBO_LOCAL_WRITE_ENABLED=true`, `VIBO_WRITE_ENABLED` unset), the briefing route reports dry-run forever even though local writes are enabled and ANTHROPIC_API_KEY is set. The user sees "dry-run: VIBO_WRITE_ENABLED=false" lines and never triggers a real Claude call.
    Fix: replace the local `writeEnabled()` with `isLocalWriteEnabled()` from `apps/web/lib/write-flags.ts` and update the fallback label text. One-file change.
    Priority: HIGH

[8] AC 7 / usability — No graceful fallback lines when ANTHROPIC_API_KEY is missing on briefing route
    Spec: first-run experience should not crash.
    Reality: briefing/route.ts propagates `ClaudeClientError` with status 501 when the key is absent; the daily-note client surfaces that as a red "Aggregates: briefing 501" banner. Sync's agent path has a graceful fallback (`agentIsConfigured()` in sync/_lib/agent.ts:39) but the briefing path has none. Onboarding users will see an error instead of a deterministic placeholder briefing.
    Fix: in briefing/route.ts, if `ANTHROPIC_API_KEY` is missing return `{ ok: true, source: "no-key", lines: ["(No ANTHROPIC_API_KEY — set it in .env.local to enable briefings)"] }` at HTTP 200. ~8 lines.
    Priority: HIGH

[9] AC 2 / onboarding — Sidebar empty-state is silently hidden when the seed runs but vibo.config.json isn't customized
    Spec: "if I'm a new user, can I go from git clone → running app in under 5 minutes?"
    Reality: db-seed.ts unconditionally creates two project nodes (`vibonitor` and `sample-repo`) from the shipped vibo.config.json. After seeding, `landing-empty-state` testid never appears, so the obvious CTA `<NewProjectButton>` on the landing is hidden behind two already-seeded placeholder cards. First-time users see the `sample-repo` placeholder (pointing at a repo that does not exist) instead of a "create your first project" prompt.
    Fix: either drop `sample-repo` from vibo.config.json OR have db-seed.ts skip projects whose `github.owner === "your-github-id"` / placeholder sentinel values. ~10 lines.
    Priority: MED

[10] AC 10 / discoverability — `pnpm roadmap:publish` has zero in-app surfacing
    Spec: "non-goals filed as roadmap GitHub issues"; ADR-001 + CLAUDE.md both treat the CLI as the literal compliance path.
    Reality: `/ROADMAP.md` and `.vibomonitor/roadmap.yml` exist; the `pnpm roadmap:publish` script exists; but nothing in the UI links to it and no README section tells a first-time contributor the command exists ("Roadmap" heading at bottom of README.md only mentions files). The verification-artifact admits `vibo.config.json` still has `your-github-id` placeholder that causes roadmap:publish to exit 2.
    Fix: (a) add a one-line `pnpm roadmap:publish --help` hint under the README Roadmap section; (b) warn on startup / in the workspace header if `vibo.config.json` still contains placeholder owners. Cheap.
    Priority: LOW

[11] AC 5 / multi-context — TerminalDock keys its pane to URL scope, but restores a `__default__` scope when not on a project URL
    Spec: "unlimited concurrent sessions"; dock scope should follow sidebar "Open terminal" event.
    Reality: `scopeFromPath` returns `{kind: "project", id: "__default__"}` when no project segment is in the URL (terminal-dock.tsx:31-33). Users who click "Open terminals" from `/` or `/daily-note` get a PTY whose tree_node_id is literally `"__default__"` — which is not a row in tree_nodes, so the `ensureTerminalHydration` suspension logic and `list({treeNodeId})` filters can never target it. Sessions orphan in the DB.
    Fix: when the URL has no project scope, disable the default Open-terminals button or generate an "ephemeral" scope with a random id not persisted to SQLite; terminal create route should reject nonexistent tree_node_ids. ~20 lines.
    Priority: MED

[12] AC 8 / parity — Desktop renderer will 500 on fresh boot because it targets localhost:3100 but production mode expects the user to have already started `pnpm --filter @vibonitor/web start`
    Spec: "App ships in dual runtime with identical feature set".
    Reality: desktop/electron/config.ts:31-32 hardcodes `DEFAULT_PROD_URL = "http://localhost:3100"`. main.ts does NOT spawn the web server; README says `pnpm desktop:dev` "boots Electron once the web dev server is up" (README.md:29-30). First-time `pnpm desktop:start` launches Electron, which loads a dead URL and shows ERR_CONNECTION_REFUSED.
    Fix: either (a) make the desktop main spawn `next start` as a subprocess when VIBONITOR_WEB_STANDALONE=1 + the bundled `.next/standalone/` is present, or (b) have main.ts print a clear "Run pnpm --filter @vibonitor/web start in another terminal first" to stderr before `loadURL` fails. Medium effort — production desktop is effectively not a shipping path today.
    Priority: MED

[13] AC 1 / integration — Daily-note aggregate GitHub section silently no-ops on unknown projectId
    Spec: "auto-aggregates today's … GitHub activity".
    Reality: `aggregate/route.ts:127-188` catches ALL errors from `@vibonitor/core/data/projects` + `getRecentActivity` and returns `sections.githubActivity = null`. When a user creates a new project through the sidebar, it ends up in SQLite but NOT in `vibo.config.json`, so its projectId is never in `projectsById`. The daily-note GitHub panel is blank forever for sidebar-created projects.
    Fix: fall back to `appMeta.get(\`project:${projectId}:github\`)` (same pointer the tree route writes) before reading the legacy `vibo.config.json`. ~10 lines.
    Priority: MED

[14] AC 4 / UX — Kanban card-detail panel title is claimed-editable but is NOT wired to any API
    Spec: full-field sync — title, body, state, labels, milestone, assignee, comments, PR links.
    Reality: `KanbanCardDetailPanel.tsx:2-16` advertises "editable placeholder — AC 4 defers write-back to SSOT". In practice every field (title, body, labels, milestone, assignees, state) is render-only. `useKanbanBoard` exposes only `moveCard` + `createIssue` (hooks.ts). There is no PATCH path for title/body/labels from the UI; the sync routes assume local title/body can change, but nothing changes them. The only way to mutate a kanban issue is to re-create one.
    Fix: wire a PATCH `/api/vibo/kanban/project/[id]/issue/[issueId]` route + add a minimal in-panel "Save" button per field. Medium scope but the AC literally asks for it.
    Priority: MED

[15] Onboarding — `.env.example` and README both claim `VIBO_WRITE_ENABLED` is "legacy" but briefing + daily-note save use it as the primary gate
    Spec: docs say `VIBO_LOCAL_WRITE_ENABLED` is the new knob.
    Reality: briefing/route.ts uses VIBO_WRITE_ENABLED (see #7); daily-note/save/route and publish-roadmap.ts are consistent with the new gate. Split gates mean users who follow README and leave VIBO_WRITE_ENABLED unset will see briefings silently in dry-run mode forever.
    Fix: fold into #7 — consolidate on `isLocalWriteEnabled()` everywhere, keep legacy env only as a back-compat override.
    Priority: HIGH (merge with #7)

[16] AC 2 / UX — No inline "Create daily note" affordance
    Spec: seed gap F — context-switch cost reduction; AC 7 daily note free-form + auto-aggregation.
    Reality: There is no way to create a `daily_note` tree node through the UI. The `POST /api/vibo/tree` accepts `kind: "daily_note"` but the only tree UI (NewProjectButton inside SidebarTree.tsx:51-55) posts `kind: "project"` exclusively. So the sidebar's `daily_note` nodes never materialize unless seeded by hand; on a fresh install the left rail shows only `workspace/` + `daily_notes/` (folder) with no children, and clicking `daily_notes` does nothing (kind=folder, no activation route).
    Fix: auto-create today's daily_note node on first GET `/api/vibo/tree` (idempotent via id=`daily-note:YYYY-MM-DD`), OR add a "+ New daily note" button under the `daily_notes` folder row. ~30 lines.
    Priority: MED

[17] AC 9 / observability — AgentModelChip is rendered only inside ConflictResolutionDialog + DailyNoteAggregates; no global footer/header surface
    Spec: "read-only model chip" is the sanctioned way to surface AC 9.
    Reality: The workspace header (workspace-header.tsx) does not render AgentModelChip. A user who never sees a conflict dialog and skips the daily-note page will see no visible evidence of the locked agent model. Not harmful but weakens the AC-9 "visible lock" intent.
    Fix: drop `<AgentModelChip tone="zinc" />` into the right side of `<WorkspaceHeader>` next to the Terminals button. Five lines.
    Priority: LOW

[18] AC 3 / integration — Scope editor never reflects sync status; always says "local-only" but has no visible breadcrumb to Roadmap
    Spec: seed-supplement Gap A — "ordered milestones with drag-reorder".
    Reality: `ScopeView` lives under `/project/[id]/scope` and is reachable. `MilestoneList` is imported (packages/ui/src/scope/index.ts exports it) but the `<ScopeView>` component in use here passes only `manifest / onSave / loading / error / projectLabel`. Drag-reorder of milestones is not verified through any e2e test (apps/e2e/tests has no scope.spec.ts — only landing/kanban/terminal/daily-notes/sidebar). Regression risk is silent.
    Fix: add a `scope.spec.ts` playwright case that drags milestones within the list and asserts the PUT payload order. Low-risk, high value for the seed-supplement's first-class concern.
    Priority: LOW

[19] AC 8 / reliability — `pnpm dev` still 500s from chokidar/fsevents bleed (known)
    Spec: dev loop should be smooth for contributors.
    Reality: verification-artifact.md:139-140 explicitly documents this as "outstanding polish" tracked as roadmap. `apps/web/next.config.mjs:50-60` aliases `better-sqlite3 / chokidar` to `false` in client bundle but fsevents still leaks through. A new contributor running README's Quickstart (`pnpm dev`) hits 500s on `/`.
    Fix: README's Quickstart should recommend `pnpm web:build && pnpm web:start` for the happy path, OR add a dev-only middleware that returns a friendly "run `pnpm web:build && pnpm web:start` for production smoke" on 500.
    Priority: LOW (already tracked, but user-facing)

[20] AC 6 / safety — `/api/vibo/sync/pull` updates `sync_state` on GitHubApiError but does not surface the error to the client
    Spec: "no silent data loss".
    Reality: pull/route.ts:106-114 sets row.status=error+last_error and `continue`s the loop without pushing a failure entry into the response. A rate-limit or 404 per row gets silently swallowed; the UI sees an empty rows[] + no conflicts and thinks "all clean".
    Fix: aggregate per-row errors into a `{ errors: [{ entity_id, message }] }` field of the response so `<PullPushToolbar>` can show a partial-failure toast. ~15 lines.
    Priority: MED
```

---

## Summary

- **20 gaps** identified. 6 HIGH, 10 MED, 4 LOW.
- No gaps found that directly weaken AC 9 (agent model lock) at the
  runtime level — `buildClaudeAgentRequest()` is routed correctly from
  both the briefing path and the sync resolver, and the self-check
  fires at module load. The AC 9 surface gaps are visibility (#17) and
  the dry-run env-gate regression (#7).
- The single most user-impactful cluster is **#7 + #1 + #8**: together
  they mean a first-time user who copies `.env.example`, sets
  `ANTHROPIC_API_KEY`, runs the app, navigates to `/daily-note` — and
  sees three "dry-run" lines with no currentFocus context, or a red
  501 error if they forgot the key. All three are one-file changes.
- The second cluster is **#4 + #13 + #16 + #2**: every route that
  resolves a projectId silently drops on sidebar-created projects
  because the system still relies on the legacy `vibo.config.json` /
  `data/projects.ts` registry as the primary source of truth for
  per-project metadata, while the sidebar CTA writes to `appMeta`.
  The two sources never meet.
- `.vibomonitor/.sessions/` shows exactly one orphan directory with
  `scrollback.raw` but no `history.json` — strong circumstantial
  evidence for #3 (detach-vs-destroy bug): the PTY was killed before
  `persistSessionHistory` had recorded commands.
- Runtime-parity for the desktop target is not currently a shipping
  path (#12); the `pnpm desktop:start` happy-path requires manually
  running the web server separately.

— end gap scan —

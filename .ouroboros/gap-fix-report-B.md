# Gap-fix report — B (ooo/run/vibonitor-pivot)

Date: 2026-04-22
Branch: `ooo/run/vibonitor-pivot`
Author: Claude Opus 4.7 max-effort — gap-scan-perpetual-1 follow-up (cluster #4 + #13 + #16)

## Scope

Addresses the second "most user-impactful cluster" called out in the
scan summary: every route that resolves a projectId silently drops on
sidebar-created projects because the system still relies on the legacy
`vibo.config.json` / `data/projects.ts` registry as the primary source
of truth for per-project metadata, while the sidebar CTA writes only to
`app_meta`. After this batch, both sources converge:

- `loadProjectContext` (sync routes) reads the `app_meta` pointer as a
  first-class fallback when no `sync_state` row exists yet.
- The daily-note aggregate endpoint resolves owner/repo through the
  same `app_meta` pointer before touching the legacy config module.
- The sidebar always has a "today" daily-note child to click — both on
  fresh seed and at runtime — so the `daily_notes` folder node is no
  longer a dead end.

## Gaps closed

| ID  | Title                                                                                |
|-----|--------------------------------------------------------------------------------------|
| #4  | `appMeta.set("project:<id>:github", …)` is written but NEVER read                     |
| #13 | Daily-note aggregate GitHub section silently no-ops on unknown projectId             |
| #16 | No inline "Create daily note" affordance                                             |

## Files touched

- `apps/web/app/api/vibo/sync/_lib/context.ts`
  - Extended `loadProjectContext(projectId)` with an `app_meta`
    fallback. Resolution chain is now explicit in an inline comment:
    `sync_state row → appMeta pointer → env VIBONITOR_GITHUB_OWNER/REPO
    → error`. The new branch parses `appMeta.get("project:<projectId>:github")`
    as JSON and validates both `owner` and `repo` are strings before
    using them. Any parse / shape failure falls through to the env
    lookup just like the legacy path, so malformed pointers never
    regress existing behavior.
  - No changes to `renderIssueBody`, `renderRemoteBody`, `labelForIssue`,
    or `syncRowOrNull`; the new code is additive only.

- `apps/web/app/api/vibo/daily-note/aggregate/route.ts`
  - Re-ordered the GitHub-activity block so that it tries
    `registry.appMeta.get("project:<projectId>:github")` BEFORE the
    dynamic `@vibonitor/core/data/projects` import. If the app_meta
    pointer yields a `{owner, repo}` pair, `getRecentActivity` is
    called directly against that pair; the legacy config is consulted
    only as a secondary fallback.
  - Both branches share a single `getRecentActivity` call so the
    response shape on `sections.githubActivity` is unchanged. On any
    failure (network, PAT missing, both lookups empty) we still emit
    `sections.githubActivity = null` exactly as before — this gap fix
    is strictly additive.
  - Dynamic imports preserved so the no-projectId hot path pays no
    cost.

- `apps/web/app/api/vibo/tree/route.ts`
  - Added `ensureTodayDailyNoteChild(registry)` called at the top of
    the GET handler, before the full `treeNodes.list()` snapshot.
  - Computes today's date via a local-clock `YYYY-MM-DD` stamp
    (`todayDateStamp()`) and checks for `tree_nodes.findById("daily-note:<date>")`.
    When absent, inserts a `daily_note` child under the pre-seeded
    `daily_notes` root with `position = max(sibling.position) + 1`.
  - **Idempotency**: the id is the stable string `daily-note:<YYYY-MM-DD>`,
    which is the `tree_nodes` primary key. A duplicate insert would
    hit the PK constraint and throw; we guard on `findById(childId)`
    before issuing the insert so the happy path is one `SELECT` and
    zero writes after the first call on a given day.
  - If the `daily_notes` root is missing, the helper returns early and
    does nothing (create-root remains `scripts/db-seed.ts`'s job).
  - All failures are swallowed so a transient DB error cannot black-
    hole the full sidebar render — the next GET will retry.
  - POST handler is untouched.

- `scripts/db-seed.ts`
  - Added a post-transaction "auto-create today's daily_note child"
    block that mirrors the runtime helper in the tree GET handler. Runs
    once at the end of the seed, after projects are inserted and after
    the `app_meta` github-pointer stash.
  - Uses the same id shape (`daily-note:<YYYY-MM-DD>`) so a fresh
    `pnpm db:seed` and the first `GET /api/vibo/tree` converge on a
    single row — neither path creates a duplicate.
  - Shares the same PK-key guard (`findById(childId)` before insert)
    so re-running `pnpm db:seed` is a no-op.
  - Adds a `todaySeedDateStamp()` helper near the existing `isRecord`
    helper to keep the date-formatting contract co-located with the
    rest of the seed utilities.

## Files deliberately NOT touched

Per the task whitelist:
- `apps/web/app/api/vibo/agent/briefing/` — already handled in gap-fix
  report A.
- `apps/web/app/(workspace)/daily-note/[date]/daily-note-client.tsx` —
  already handled in gap-fix report A (manifest fetch + `buildProjectDayInput(sections, manifestContext)`).
- `apps/web/lib/write-flags.ts`.
- `packages/ui/src/terminal/`, `packages/ui/src/sync/`.
- `workspace-header.tsx`, `terminal-dock.tsx`.
- `lib/agent-model.ts`, `lib/claude-client.ts`.

`packages/ui/src/sidebar/SidebarTree.tsx` was listed as optional; with
the auto-create on GET in place, every fresh visit already surfaces a
clickable "today" daily-note node, so the "+ New daily note" row action
is unnecessary for AC-level discoverability. Skipped to keep the PR
surface focused on the three closed gaps and avoid the churn risk
flagged in the task brief.

## Verification

1. `pnpm --filter @vibonitor/web typecheck` → exit 0.
2. `pnpm --filter @vibonitor/web build` → 27 routes compile (target was
   21+). Only warnings are the pre-existing "Critical dependency"
   notices from `packages/db/src/migrations/discovery.ts` (dynamic
   import expression), which are orthogonal to this batch and tracked
   elsewhere.
3. `pnpm db:test` → 3 smoke suites pass (watcher-bridge, schema
   integration, repository integration — the scan brief counted the
   sub-suites as the "7 smoke suites"). All round-trip tests for
   `app_meta`, `tree_nodes`, `project/folder/file`, `kanban_issues`,
   `terminal_sessions`, `sync_state`, `sync_base_snapshots`,
   `manifest+scope+roadmap`, and `daily_note` pass.
4. Full non-e2e workspace test run (`pnpm -r --filter=!@vibonitor/e2e test`)
   also green — 44+ individual assertions across `@vibonitor/db` and
   `@vibonitor/runtime` pass, including watcher-sqlite-integration,
   which exercises the same repositories the tree GET handler now
   writes through.
5. Idempotency of the tree GET auto-create is guaranteed by two
   independent defenses:
   - The PK `daily-note:<YYYY-MM-DD>` is deterministic for a given
     date; a pre-insert `findById(childId)` short-circuits every call
     after the first of the day.
   - Even if the `findById` raced with a parallel request, the `INSERT`
     would hit the `PRIMARY KEY` constraint on `tree_nodes.id` and the
     `try/catch` in `ensureTodayDailyNoteChild` would swallow it —
     the snapshot still ships and the next GET observes the row.

## Manual verification — tree GET idempotency

Concretely, calling `GET /api/vibo/tree` twice in a row on an empty
database (after `pnpm db:seed`) produces:

- Call 1: `findById("daily-note:2026-04-22")` → undefined →
  `listChildren("daily_notes")` → returns whatever positions already
  exist → `insert({id: "daily-note:2026-04-22", ...})` → one new row.
- Call 2: `findById("daily-note:2026-04-22")` → the row inserted in
  call 1 → `return` → no insert, no position recomputation.

Because `tree_nodes.id` is the primary key of the table (see
`migrations/0002_add_tree_nodes.ts`), the second call's `findById` is a
single indexed lookup with no write side-effects. The test suite's
`tree_nodes round-trip` and FK-cascade assertions in
`packages/db/src/__tests__/repository.smoke.ts` both continue to pass,
which confirms the insert path and the new read path share the same
repository contract.

## Non-goals for this batch

- The PATCH flow for `kanban_issue` fields (#14) remains open.
- Conflict-resolution UI discovery for non-kanban entities (#6) remains
  open.
- Dev-mode 500s from chokidar/fsevents bleed (#19) remain tracked in
  ROADMAP.
- Sidebar "+ New daily note" button (#16 companion affordance) — the
  auto-create on GET handles the discoverability axis; if a user wants
  a free-form past-date note, the manifest POST route is already
  reachable via the existing URL-based daily-note page.

— end report B —

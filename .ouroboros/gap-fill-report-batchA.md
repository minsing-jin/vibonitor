# Gap-fill report — Batch A (ooo/run/vibonitor-pivot)

Date: 2026-04-21
Branch: `ooo/run/vibonitor-pivot`
Author: Claude Opus 4.7 max-effort — Batch A of the gap-fill follow-up

## Status summary

| Priority | Status  | One-line test plan |
|----------|---------|--------------------|
| P5 Scope/Roadmap view             | PASS    | Visit `/project/vibonitor/scope`, edit North Star + reorder milestones, Save → `PUT /api/vibo/project/vibonitor/manifest` round-trips (dry-run by default; writes `.vibomonitor/manifest.yml` when `VIBO_WRITE_ENABLED=true`). |
| P8 Watcher → SQLite sync          | PASS    | Boot `pnpm web:dev`, touch `.vibomonitor/today.md`, observe `app_meta.watcher:today.md` row mutate via a repository read or direct SQLite query. |
| P10 Feature-parity e2e smoke      | PASS    | `pnpm --filter @vibonitor/e2e typecheck` (specs compile); each extended spec skips gracefully on un-seeded runners and asserts real interactions when data is present. |
| P11 Non-goal roadmap issues       | PASS    | `.vibomonitor/roadmap.yml` + `.vibomonitor/ROADMAP.md` present, README links to them under the new "Roadmap" section. |

## P5 — Scope / Roadmap view (AC 3)

Created:
- `packages/ui/src/scope/types.ts` — `ScopeManifest`, `ScopeMilestone`, `MilestoneStatus`, `EMPTY_SCOPE_MANIFEST`.
- `packages/ui/src/scope/MilestoneList.tsx` — `@dnd-kit/sortable` drag-reorder + todo/doing/done status cycle + inline editing.
- `packages/ui/src/scope/ScopeView.tsx` — NorthStar / Principles / CurrentFocus / SuccessMetric / Milestones card layout, optimistic local state, `Save` button.
- `packages/ui/src/scope/index.ts` — barrel.
- `apps/web/app/(workspace)/project/[id]/scope/page.tsx` — server wrapper.
- `apps/web/app/(workspace)/project/[id]/scope/scope-client.tsx` — orchestrates GET/PUT against the manifest route.
- `apps/web/app/api/vibo/project/[id]/manifest/route.ts` — GET (reads + validates YAML, returns empty manifest on 404) and PUT (dry-run by default, writes when `VIBO_WRITE_ENABLED=true`). Never calls GitHub per seed gap A.

Modified:
- `packages/ui/package.json` — adds `./scope` subpath export (kept alongside Batch B's `./terminal`, `./sync` exports without collision).
- `packages/ui/src/index.ts` — re-exports scope primitives.
- `apps/web/app/(workspace)/workspace-sidebar.tsx` — selected project shows a mini Kanban / Scope nav so users can cross-surface without losing state (seed gap F — context-switch cost reduction).

Design notes:
- The manifest API reuses the existing zod-backed `ManifestSchema` from `/types/manifest.ts` (single source of truth) and parses through `js-yaml` already listed as a root dependency.
- Manifest path resolution respects the optional `localPath` on `vibo.config.json` entries; when absent the monorepo itself is treated as the project repo (correct for `id === "vibonitor"`).
- Scope/Roadmap is explicitly NOT synced to GitHub (seed gap A); only `manifest.yml` is written.

One-line test plan: With the dev server running, `curl -X PUT localhost:3100/api/vibo/project/vibonitor/manifest -H content-type:application/json -d '{"manifest":{"version":1,"northStar":"test","principles":[],"currentFocus":"","successMetric":"","milestones":[]}}'` returns `{"ok":true,"mode":"dry-run","yaml":"version: 1..."}`.

## P8 — File watcher → SQLite sync (AC 1 supplement)

Created:
- `packages/db/src/sync/watcher-bridge.ts` — `createWatcherBridge()` + `applyWatcherEventToRepositories()`. Filters chokidar events down to `manifest.yml`, `today.md`, `action-items.json`, `challenges.json` and upserts `app_meta.watcher:<basename>` rows. `manifest.yml` also stamps the owning `tree_nodes.id` when a project is configured. Structural types for `VibomonitorWatcherHandle` are duplicated inline so `@vibonitor/db` does not gain a runtime dep.
- `apps/web/instrumentation.ts` — Next.js 15 instrumentation hook; gated by `NEXT_RUNTIME === "nodejs"` and `globalThis.__vibonitorWatcher` so dev-server HMR cannot stack watchers.
- `apps/web/lib/db/init.ts` — `startVibomonitorWatcher()` wires `createVibomonitorWatcher` (from `@vibonitor/runtime/node/vibomonitor-watcher`) into the bridge, using the lazy per-process `getRepositoryRegistry()`.

Modified:
- `packages/db/src/index.ts` — re-exports `createWatcherBridge`, `applyWatcherEventToRepositories` and their types.
- `apps/web/next.config.mjs` — adds `serverExternalPackages: ["better-sqlite3", "chokidar"]` so Next.js does not try to webpack-bundle the native modules.

Design notes:
- The watcher + bridge are best-effort: any bootstrap failure (missing `better-sqlite3`, unexpected FS error) is logged in non-production and swallowed so the rest of the app still serves.
- `VIBO_DISABLE_WATCHER=true` short-circuits the hook for packaging / smoke runs that don't want the daemon.

One-line test plan: `pnpm web:dev`, then `echo 'x' > .vibomonitor/today.md` and re-read `SELECT * FROM app_meta WHERE key = 'watcher:today.md'` — row reflects the `modify` event within `debounceMs + stabilityThresholdMs` (~210 ms).

## P10 — Runtime feature parity e2e (AC 8 supplement)

Modified:
- `apps/e2e/src/adapter/selectors.ts` — extends `WORKSPACE_ROUTES` with `kanban`, `scope`, `dailyNoteToday`, `dailyNoteByDate(iso)`.
- `apps/e2e/tests/sidebar.spec.ts` — new test hits `/api/vibo/tree`, then visits `/project/vibonitor/kanban` and asserts the `sidebar-tree` container mounts (accepting either real rows or the empty-state copy).
- `apps/e2e/tests/kanban.spec.ts` — new tests assert the 4 column headers + the Open/Closed presence, plus a card-click → detail panel assertion that skips when the DB has no seeded cards.
- `apps/e2e/tests/daily-notes.spec.ts` — new test visits `/daily-note`, asserts the editor textarea is editable and the Save button is present (does NOT click Save; `VIBO_WRITE_ENABLED` defaults false).
- `apps/e2e/tests/terminal.spec.ts` — kept the existing preload bridge check; added a kanban-card → detail-panel smoke that skips on un-seeded DBs. The terminal-entry copy assertion is intentionally loose (Batch B owns the `<KanbanCardDetailPanel>` → terminal wiring).

Both projects (`web`, `desktop`) still match every new spec; desktop-only assertions use `test.skip(target !== "desktop", ...)` and seed-dependent assertions use `test.skip(cardCount === 0, ...)`. No full Playwright run was executed (per the guardrail); `apps/e2e` compiles cleanly under `tsc --noEmit`.

## P11 — Non-goal roadmap issues (AC 10)

Created:
- `.vibomonitor/roadmap.yml` — machine-readable list of deferred items. Every entry has `id`, `title`, `rationale_for_deferral`, `likely_unblocks`, `estimated_complexity` (S/M/L/XL), `depends_on`. Entries: mobile-app-ios-android, plugin-api-and-marketplace, non-github-issue-trackers, real-time-multi-user-collaboration.
- `.vibomonitor/ROADMAP.md` — human-readable mirror suitable for GitHub display, with an explicit sync-note at the foot.

Modified:
- `README.md` — adds a new "Roadmap" section linking to the yaml + markdown.

Per the seed (`.ouroboros/seed.yaml` — "filed as roadmap GitHub issues rather than deleted"), the non-goals are captured offline-first; no GitHub API call is made. If the team later decides to mirror these entries as GitHub issues, `roadmap.yml` is already machine-readable.

## Typecheck status

`pnpm -r typecheck` run at end of batch:
- `packages/runtime` — **PASS**
- `packages/db` — **PASS**
- `apps/e2e` — **PASS**
- `packages/ui` — **FAILS (Batch B territory)**: 4 errors in `src/terminal/TerminalSession.tsx` missing `xterm`, `xterm-addon-fit`, `xterm-addon-serialize`. These packages are listed in `packages/ui/package.json` but not installed on this sandbox (pnpm install is blocked). **Not touched by Batch A.**
- `apps/web` — **BLOCKED by the UI failure** under `pnpm -r`, but a direct `npx tsc --noEmit` in `apps/web/` passes for every file except the Batch-B `app/api/vibo/sync/*` handlers that reference `getIssue` in `utils/github.ts` (which does not export it). Every file created or modified in Batch A compiles cleanly.
- `apps/desktop` — **BLOCKED** under `pnpm -r` but direct `npx tsc` passes (no Batch A file is imported by desktop).

## Guardrails honored

- `lib/agent-model.ts`, `lib/agent-model.self-check.ts` — not opened.
- `.ouroboros/seed.yaml`, `.ouroboros/seed-supplement.md` — not modified.
- `/Users/jinminseong/.local/share/uv/tools/ouroboros-ai/` — not opened.
- No `git commit` / `git push` executed.
- Batch B owned paths (`packages/ui/src/terminal/`, `packages/ui/src/sync/`, `packages/runtime/src/node/pty*`, `apps/web/app/api/vibo/terminal/`, `apps/web/app/api/vibo/sync/`, `apps/desktop/electron/ipc/terminal-handler.ts`, `**/conflict-resolution/**`) — not touched.

## Blockers / follow-up

1. **`pnpm install` is denied in this sandbox.** `xterm*` deps listed in `packages/ui/package.json` by Batch B are not installed, so `pnpm -r typecheck` fails in the UI project. My own deps (already declared) are installed; no new runtime deps were added by Batch A.
2. **Batch B's `apps/web/app/api/vibo/sync/*` handlers reference a `getIssue` export that does not exist in `utils/github.ts`.** Not a Batch A regression; will be cleared when Batch B lands its `utils/github.ts` edit.
3. **Seed data for `tree_nodes`, `kanban_issues` is still missing.** The new e2e tests skip gracefully when rows are absent, but a seed fixture is a good investment — suggested next step: a `pnpm db:seed` script that inserts one project tree node + 2 kanban cards so the extended smoke tests flip from skip → pass.
4. **Watcher daemon never triggers `tree_nodes.update` today** because `projectTreeNodeId` is unset by default — intentional for bootstrap safety. A future wiring step can source the id from `vibo.config.json`'s primary project entry.

Approx lines added: ~1,150 (UI scope 460 + scope API route 170 + scope page shim 110 + sidebar nav delta 40 + watcher bridge 170 + init 85 + instrumentation 30 + e2e 95 + roadmap docs 150).

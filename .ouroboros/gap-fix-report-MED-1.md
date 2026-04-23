# Gap Fix Report — MED Priority Batch 1

Branch: `ooo/run/vibonitor-pivot`
Source: `.ouroboros/gap-scan-perpetual-1.md`
Gaps closed: **#5**, **#6**, **#14**, **#20**

## Summary

Four MED-priority gaps from perpetual pass 1 are closed. The MVP sync
scope and the kanban-column-to-GitHub-state mapping are now explicit
constructs rather than tribal knowledge; the card-detail panel has a
real editing loop wired to SSOT; and sync pull/push surface per-row
errors + skipped-row annotations instead of silently swallowing them.

## Gaps closed

### #5 — Kanban columns → GitHub state + label mapping (AC 4 / UX)
- `KanbanColumnMapping { githubState: "open"|"closed"; label? }` added
  to `packages/ui/src/kanban/types.ts` and threaded through
  `KanbanColumnView` + `KanbanMoveEvent`.
- `useKanbanBoard` + `KanbanBoard` forward the destination column's
  mapping into `onMove`.
- `/api/vibo/kanban/card/move` parses the mapping from the request
  body and patches `github_state` + merges the mapping label into the
  issue's `labels_json` when present.
- `KanbanPageClient` wires default columns with explicit mappings:
  `Open → {githubState:"open"}`, `In Progress → open + "in-progress"`,
  `Blocked → open + "blocked"`, `Closed → closed`.

### #6 — Non-kanban_issue entity_type restriction (AC 6 / UX)
- `packages/db/src/sync/three-way-merge.ts` now exports
  `SUPPORTED_SYNC_ENTITY_TYPES`, `UnsupportedSyncEntityTypeError`, and
  `assertSupportedSyncEntityType()`. The `readBaseSnapshot`,
  `writeBaseSnapshot`, and `buildThreeWayTripleFromDisk` helpers accept
  an optional `entityType` param and throw if it is not `kanban_issue`.
- `/api/vibo/sync/{pull,push}` keep the `continue` on non-kanban rows
  but now emit a `console.warn` and annotate each skipped row as
  `{ entity_id, entity_type, skipped_reason: "non_kanban_sync_not_supported_in_mvp" }`
  in a new top-level `skipped` array in the response.
- `/api/vibo/sync/resolve` emits the same annotation + warning in the
  400 payload for any non-kanban entity_type.
- `CLAUDE.md` has a new "Binding constraints → MVP sync scope:
  kanban_issue only" section pointing to `.vibomonitor/roadmap.yml`.

### #14 — Kanban card-detail editing wired to SSOT (AC 4 / UX)
- New route `/api/vibo/kanban/project/[id]/issue/[issueId]` with a
  `PATCH` handler accepting
  `{ title?, body?, labels?, milestone?, assignees?, status? }`. On
  any successful field change it upserts the `sync_state` row to
  `dirty_local` + `direction: "push"`.
- `KanbanCardDetailPanel` is now a controlled editor: title, body
  (markdown textarea), labels (comma-separated), milestone, assignees
  (comma-separated), and status are all editable. A single "Save"
  button computes the diff vs the loaded issue and POSTs only the
  dirty fields. Save state + error surface inline.
- `useKanbanBoard` exposes `updateIssue(issueId, patch)` that POSTs
  the PATCH, refreshes the local issue list, and reuses the existing
  stable-column grouping.
- `KanbanBoard` accepts a new optional `onSaveCard` prop that the
  panel receives; `KanbanPageClient` wires it to `updateIssue`.

### #20 — Aggregate per-row errors in sync responses (AC 6 / safety)
- `/api/vibo/sync/pull` now pushes
  `{ entity_id, entity_type, message, status_code }` into a top-level
  `errors` array whenever a row hits `GitHubApiError` and short-
  circuits via `continue`. The happy-path response shape is preserved
  (still `{ ok: true, rows }` plus the new optional `errors` + `skipped`
  fields). HTTP status stays 200 for partial-failure scenarios.
- `/api/vibo/sync/push` gets the same treatment at both `GitHubApiError`
  catch sites (conditional GET + PATCH).

## Files touched

- `packages/ui/src/kanban/types.ts`
- `packages/ui/src/kanban/hooks.ts`
- `packages/ui/src/kanban/KanbanBoard.tsx`
- `packages/ui/src/kanban/KanbanCardDetailPanel.tsx`
- `packages/ui/src/kanban/index.ts`
- `packages/ui/src/index.ts`
- `packages/db/src/sync/three-way-merge.ts`
- `packages/db/src/sync/index.ts`
- `apps/web/app/(workspace)/project/[id]/kanban/kanban-client.tsx`
- `apps/web/app/api/vibo/kanban/card/move/route.ts`
- `apps/web/app/api/vibo/kanban/project/[id]/issue/[issueId]/route.ts` (NEW)
- `apps/web/app/api/vibo/sync/pull/route.ts`
- `apps/web/app/api/vibo/sync/push/route.ts`
- `apps/web/app/api/vibo/sync/resolve/route.ts`
- `CLAUDE.md`

## Verification

1. `pnpm -r typecheck` — all 7 workspace projects Done (exit 0).
2. `pnpm --filter @vibonitor/web build` — 28 routes compile, including
   the new `/api/vibo/kanban/project/[id]/issue/[issueId]`.
3. `pnpm db:test` — 7/7 smoke suites pass (repository, watcher-bridge,
   schema, repo-integration + unit variants).

## Constraints honored

- No commits, no pushes.
- No new dependencies.
- No forbidden file touched (`lib/agent-model*.ts`, `.ouroboros/seed*.yaml`,
  terminal/sidebar/scope/daily-note/sync UI packages, workspace pages,
  non-kanban/non-sync API routes, `scripts/db-seed.ts`,
  `scripts/publish-roadmap.ts`).
- Each individual file change stays under ~80 lines of diff.

# Vibonitor

Personal OS + vibecoding workspace: a unified sidebar, kanban board,
embedded terminals, and auto-aggregating daily notes — running on both
the web and the desktop shell, with files as the source of truth and
GitHub Issues wired in via explicit pull/push.

## Stack

- Next.js 15 (App Router) + React 19 + TypeScript (strict)
- Tailwind 3 + shadcn-style primitives from `@vibonitor/ui`
- SQLite (better-sqlite3) for the sidebar / kanban projection
- Electron desktop shell (`apps/desktop`) using the same Next.js bundle
- node-pty terminals bridged through `@vibonitor/runtime`
- Claude Opus 4.7 at max effort for every in-app agent call
  (see `lib/agent-model.ts` — the model is locked; there is no picker)

## Quickstart

```bash
pnpm install
pnpm --filter @vibonitor/db migrate
pnpm --filter @vibonitor/web db:seed   # seed `.vibomonitor/vibonitor.db`
pnpm dev                               # → http://localhost:3100
```

`pnpm dev` maps to `pnpm --filter @vibonitor/web dev` under the hood;
the web workspace listens on port **3100** (see
`apps/web/package.json`). The desktop shell loads the same bundle —
`pnpm desktop:dev` boots Electron once the web dev server is up.

## Pillars

| Surface      | Route                          | What it does                                                                   |
|--------------|--------------------------------|--------------------------------------------------------------------------------|
| Sidebar      | Every `(workspace)` route      | Notion-style collapsible tree. Drag-reorder, right-click → terminal, new-project CTA. |
| Kanban       | `/project/[id]/kanban`         | Issue-backed board. Drag cards between columns; create / edit / comment.       |
| Scope        | `/project/[id]/scope`          | Milestones, north star, principles. Reads/writes `.vibomonitor/manifest.yml`.  |
| Daily Note   | `/daily-note` + `/daily-note/[date]` | Auto-aggregates kanban moves, terminal logs, GitHub activity. 3-line AI briefing via `/api/vibo/agent/briefing`. |
| Terminals    | Bottom dock on every page      | PTY sessions scoped to a project or kanban card. cwd + history + scrollback survive restart. |

## GitHub sync (explicit pull/push)

The workspace never auto-syncs: you press **Pull** or **Push** in the
workspace header (see `<PullPushToolbar>` in `@vibonitor/ui/sync`) and
the route runs a 3-way merge:

1. `POST /api/vibo/sync/status` — compute per-row local/remote dirty.
2. `POST /api/vibo/sync/pull` — 3-way merge remote → local. On conflict
   the route returns 409 + a Claude-drafted proposal set.
3. `POST /api/vibo/sync/push` — 3-way merge local → remote (PATCH).
   Only runs when `VIBO_GITHUB_WRITE_ENABLED=true`.
4. `POST /api/vibo/sync/resolve` — user picks a proposal; route writes
   the chosen content and clears the conflict.

All agent proposals route through `lib/agent-model.ts`'s
`buildClaudeAgentRequest()` so the locked model + max-effort tier can
never be downgraded silently.

## Environment variables

Every var below is read somewhere in the running codebase. Copy
`.env.example` → `.env.local` and fill in values. All vars have safe
defaults except the API keys.

### Secrets

| Var                  | Purpose                                                                                      |
|----------------------|----------------------------------------------------------------------------------------------|
| `GITHUB_PAT`         | Used by `@vibonitor/core/github` for read + optional PATCH. Requires `repo` or `public_repo`.|
| `ANTHROPIC_API_KEY`  | Claude — powers the daily-briefing and conflict-resolution agent calls.                      |

### Write-enable split (see `apps/web/lib/write-flags.ts`)

| Var                          | Default | Effect                                                 |
|------------------------------|---------|--------------------------------------------------------|
| `VIBO_LOCAL_WRITE_ENABLED`   | `true`  | Gates on-disk writes (daily notes, manifest YAML).     |
| `VIBO_GITHUB_WRITE_ENABLED`  | `false` | Gates GitHub PATCH/PUT. Opt-in only.                   |
| `VIBO_WRITE_ENABLED`         | unset   | Legacy back-compat. If set, overrides both flags.      |

### SQLite / watcher

| Var                    | Effect                                                                    |
|------------------------|---------------------------------------------------------------------------|
| `VIBO_DB_PATH`         | Override the SQLite path. Default: `<monorepo>/.vibomonitor/vibonitor.db`.|
| `VIBO_DISABLE_WATCHER` | Disable the `.vibomonitor/*` chokidar watcher (used in CI).               |

### GitHub defaults

| Var                        | Effect                                                                   |
|----------------------------|--------------------------------------------------------------------------|
| `VIBONITOR_GITHUB_OWNER`   | Fallback owner when a `sync_state` row has no remote reference.          |
| `VIBONITOR_GITHUB_REPO`    | Fallback repo for the same scenario.                                     |

### Desktop

| Var                            | Effect                                                   |
|--------------------------------|----------------------------------------------------------|
| `VIBONITOR_DESKTOP_MODE`       | `development` / `production` — forwarded to the main.    |
| `VIBONITOR_WEB_URL`            | Origin the renderer loads. Default `http://localhost:3100`. |
| `VIBONITOR_WEB_STANDALONE`     | Set to `1` to use a pre-built standalone web bundle.     |
| `VIBONITOR_DESKTOP_DEVTOOLS`   | Set to `1` to auto-open DevTools.                        |

### E2E / Playwright

| Var                                 | Effect                                              |
|-------------------------------------|-----------------------------------------------------|
| `VIBONITOR_E2E_WEB_TARGET`          | `development` (default local) or `production` (CI). |
| `VIBONITOR_E2E_DESKTOP_TARGET`      | `packaged` to exercise a built artefact.            |
| `VIBONITOR_E2E_SKIP_DESKTOP_BUILD`  | `1` to skip the `pnpm desktop:build` prelude.       |

## Agent model lock (AC 9)

Every in-app Claude invocation goes through
`lib/agent-model.ts#buildClaudeAgentRequest()` which hard-pins the
model to `claude-opus-4-7` at maximum effort. There is intentionally
no user-facing model picker. If a future product decision unblocks
that, the correct move is to delete the lock module first — not to
patch around it.

## Roadmap

Non-goal items for the MVP (mobile app, plugin API / marketplace,
Jira/Linear integrations, real-time multi-user collaboration) are
captured as deferred roadmap entries rather than deleted, so the
product vision is not lost as MVP scope hardens.

- Machine-readable source of truth: `.vibomonitor/roadmap.yml`
- Human-readable mirror: [`.vibomonitor/ROADMAP.md`](./.vibomonitor/ROADMAP.md)

### Opt-in: Publish non-goals as GitHub issues

`pnpm roadmap:publish` mirrors every entry in
`.vibomonitor/roadmap.yml` to a labelled GitHub issue on the target
repo so the deferred list is trackable in a place the whole team can
see. The command is gated behind `VIBO_GITHUB_WRITE_ENABLED=true` — the
same write-flag that gates the sync push path — so accidentally
running it in dry-run mode is the default and impossible-to-misfire
outcome. Every managed issue carries a `<!-- vibonitor-roadmap-id -->`
body marker, which makes the publisher idempotent: re-running PATCHes
existing issues instead of duplicating them.

- Dry-run (default): `pnpm roadmap:publish`
- Real run: `VIBO_GITHUB_WRITE_ENABLED=true pnpm roadmap:publish`

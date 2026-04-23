# CLAUDE.md — Vibonitor monorepo guide

Operational notes for Claude Code and other agents working in this repo. Read this before editing; it encodes constraints that are not obvious from the code alone.

## What this repo is

Vibonitor is a **personal OS + vibecoding workspace** — a unified Notion-style hierarchical sidebar, issue-based kanban board, per-card and per-project embedded terminals, and auto-aggregating daily notes, running on **both web (Next.js 15) and desktop (Electron)**. It targets a single developer managing multiple projects and treats AI agents as team members whose work is coordinated via the kanban + scope views.

Problem statement (drives every trade-off): raw-terminal vibecoding has poor readability and high context-switching cost. Every view here must be more scannable than the terminal equivalent and must preserve state across context switches.

## Monorepo layout

```
vibonitor/
├── apps/
│   ├── web/            Next.js 15 (primary runtime; port 3100)
│   ├── desktop/        Electron shell, wraps apps/web and adds native PTY
│   └── e2e/            Playwright — web + desktop projects + parity matrix
├── packages/
│   ├── core/           Types, data config, GitHub + OpenAI/Anthropic helpers (was root `types/data/utils`)
│   ├── db/              SQLite schema, migrations, repositories, 3-way merge + agent resolver
│   ├── runtime/         Runtime DI, chokidar watcher, PTY backend, terminal-session-manager
│   └── ui/              shadcn-style primitives + sidebar/kanban/daily-note/scope/terminal/sync feature packages
├── lib/                 **Agent model lock** (do NOT move). Keeps legacy compat for the `@/lib/*` alias.
│   ├── agent-model.ts         Source of truth for AC 9 — LOCKED_CLAUDE_MODEL + effort
│   ├── agent-model.self-check.ts
│   └── claude-client.ts       Fetch-based Anthropic client that enforces the lock defensively
├── scripts/
│   └── db-seed.ts        Seeds SQLite from vibo.config.json (idempotent)
├── .vibomonitor/         Per-repo metafiles (SSOT for manifest, today, sync base snapshots, terminal sessions)
│   ├── manifest.yml        northStar / principles / currentFocus / successMetric / milestones[]
│   ├── today.md             daily note (auto-aggregated + free-form)
│   ├── .sync/*.base.md      3-way merge base snapshots (git-ignored in the consuming repo)
│   ├── .sessions/<id>/      terminal scrollback + history (git-ignored)
│   ├── roadmap.yml + ROADMAP.md    non-goals captured as roadmap — explicitly tracked (not ignored)
└── .ouroboros/           Ouroboros seed + supplements + per-batch gap-fill reports (internal)
```

## Binding constraints — do not weaken

### AC 9 — agent model lock

All in-app agent invocations (conflict resolution, daily briefing, issue reconstruction) MUST go through `buildClaudeAgentRequest()` in `lib/agent-model.ts`.

- Model: `claude-opus-4-7` (`LOCKED_CLAUDE_MODEL`)
- Effort: `max` (`LOCKED_CLAUDE_EFFORT`)
- MVP has NO user-facing model picker (`MODEL_PICKER_ENABLED = false`)
- `lib/claude-client.ts` asserts the lock a second time defensively
- Codex CLI integration keeps its own model — the lock applies to the **Claude** path only

Never add a second agent code path that bypasses this module. If you need a different model for experimentation, gate it behind a flag and document it in a new ADR under `.ouroboros/`.

### Three-layer data architecture

`.vibomonitor/*` files are the **single source of truth**. SQLite is an index/cache. GitHub Issues is a mirror of Vibonitor state (not the other way around).

```
.vibomonitor/*.{yml,md,json}   ← SSOT (file watcher keeps SQLite in sync)
         ↕
  SQLite (index/cache only — vibonitor.db in VIBO_DB_PATH)
         ↕
  GitHub Issues (mirror — explicit Pull/Push only; never background sync)
```

Pull and push happen ONLY on explicit user action. On conflict, the 3-way merge kicks in — see next section.

### Agent-driven 3-way merge

`.vibomonitor/.sync/<entity_id>.base.md` snapshots are written on every successful sync. On conflict, the agent produces:

1. Natural-language summary of what changed on each side
2. 3–4 resolution proposals with rationale
3. One proposal MUST preserve local unchanged; one MUST preserve remote unchanged; others are creative merges

The user picks a proposal; the agent executes (file write + base update + GitHub PATCH).

### Drag-reorder node-type discipline

- `project` / `folder` / `daily_note` nodes → updates only `manifest.yml` + SQLite. NEVER move files on disk.
- `file` nodes → perform real filesystem move.

This split is a UX choice, not a limitation — see `packages/ui/src/sidebar/SidebarTree.tsx` drop handler.

### Scope/Roadmap is local-only

`project_scope` (northStar / principles / currentFocus / successMetric) and `roadmap_milestone` rows are persisted to `.vibomonitor/manifest.yml` and NEVER synced to GitHub. Only per-issue milestone labels (on `kanban_issue`) participate in the GitHub sync.

### MVP sync scope: kanban_issue only

The `/api/vibo/sync/{pull,push,resolve}` pipeline and the 3-way-merge helpers in `packages/db/src/sync/three-way-merge.ts` only accept `entity_type === "kanban_issue"`. Scope, roadmap, daily-note, and file nodes stay local by design — passing any other `entity_type` into `assertSupportedSyncEntityType()` throws `UnsupportedSyncEntityTypeError`, and the sync routes log a structured warning + annotate the skipped row with `skipped_reason: "non_kanban_sync_not_supported_in_mvp"` in their response. Expansion is tracked in [`.vibomonitor/roadmap.yml`](.vibomonitor/roadmap.yml).

### Non-goals (do not build in MVP)

- Real-time multi-user collaboration
- Plugin API / marketplace
- Non-GitHub issue-tracker integration (Jira, Linear, etc.)
- Mobile app

These are tracked as first-class roadmap items in `.vibomonitor/roadmap.yml` + `ROADMAP.md`. If a task or PR pushes in any of these directions, redirect it to a roadmap entry.

## Running the app

```bash
pnpm install               # fetches better-sqlite3 (native) + workspace links
pnpm db:migrate            # creates SQLite schema at VIBO_DB_PATH or .vibomonitor/vibonitor.db
pnpm db:seed               # seeds one project per entry in vibo.config.json (idempotent)
pnpm dev                   # same as pnpm web:dev — Next.js on port 3100

# Optional:
pnpm desktop:dev           # Electron shell; requires apps/web running at 3100
pnpm e2e:web               # Playwright against the web build
pnpm e2e:desktop           # Playwright against the Electron shell
pnpm e2e:parity            # Runs the same tests across both targets
```

## Environment

Copy `.env.example` → `.env.local` and fill in at least:

- `ANTHROPIC_API_KEY` — Claude Opus 4.7 API key (in-app briefings + conflict resolution)
- `GITHUB_PAT` — required only for pull/push against private repos

Write-enable flags (default safe for dev):

- `VIBO_LOCAL_WRITE_ENABLED=true` — file writes under `.vibomonitor/*`. Default on.
- `VIBO_GITHUB_WRITE_ENABLED=false` — GitHub PATCH/Contents API. Default OFF — opt in.
- `VIBO_WRITE_ENABLED` — legacy back-compat. If explicitly set, overrides both.

See `.env.example` for the full list.

## Writing code in this repo

### Import discipline

Prefer workspace package imports over monorepo-relative `../../../`:

```ts
// ✓
import { ManifestSchema } from "@vibonitor/core/types";
import { fetchIssue } from "@vibonitor/core/github";
import { SidebarTree } from "@vibonitor/ui/sidebar";
import { createRepositoryRegistry } from "@vibonitor/db";

// ✗
import { ManifestSchema } from "../../../types/manifest";
```

`apps/web/tsconfig.json` maintains `@/lib/*` → root `lib/*` ONLY so the preserved agent-model + claude-client modules resolve cleanly. Do not rely on that pattern for anything else — route new code through `@vibonitor/core`.

### TypeScript strictness

- Strict mode on every package; no `any` in shipped code (use `unknown` + a narrow predicate or `zod.parse`).
- Prefer functional React components. No class components.
- No emojis in commits, comments, or code unless the user explicitly asks for them.

### Comments

Default to writing no comments. Only add one when the WHY is non-obvious — a hidden constraint, a non-local invariant, or a workaround for a specific upstream bug. Don't narrate what the code does.

### Testing

- Unit/integration smokes live under `packages/*/src/__tests__/` — run `pnpm -r test`.
- E2E under `apps/e2e/tests/*.spec.ts` — run `pnpm e2e` or the specific target.
- The `seeded` describe blocks need `apps/e2e/src/fixtures/seed.ts`; the `unseeded` blocks fall back to `test.skip` so CI stays green without fixture setup.

### Git workflow

- Feature work on `ooo/run/*` branches (the Ouroboros-driven pivot uses `ooo/run/vibonitor-pivot`).
- Do NOT commit unless the user asks; never push without explicit permission.
- Never edit `lib/agent-model*.ts` without a matching ADR.

## Ouroboros context

This repo is under active Ouroboros orchestration (see `.ouroboros/`):

- `seed.yaml` — immutable spec generated from interview `interview_20260420_153555` (ambiguity 0.152)
- `seed-supplement.md` — binding addendum covering three gaps (project scope, problem statement, agent model lock)
- `gap-fill-report-*.md` — per-batch execution logs from the pivot build-out

The MCP server at `~/.ouroboros/config.yaml` is configured with **all tiers locked to `claude-opus-4-7`** and automatic Claude→Codex fallback (`claude_with_codex_fallback` backend) when Anthropic rate-limits. Don't change these without the user's direct sign-off.

## Conventions summary for agents

1. Routing agent calls → `buildClaudeAgentRequest()` from `lib/agent-model.ts`. Always.
2. New shared types/helpers → `packages/core/src/**` + add to its barrel.
3. New UI features → `packages/ui/src/<feature>/` with `types.ts`, `hooks.ts`, a component file, and `index.ts`. Export from `packages/ui/src/index.ts`.
4. New API routes → `apps/web/app/api/vibo/<area>/...` with the existing error/response shape.
5. New non-goals that come up during conversations → append to `.vibomonitor/roadmap.yml` with a rationale, do not silently drop.
6. Before finishing a task → `pnpm -r typecheck`. All 7 workspace projects must pass.

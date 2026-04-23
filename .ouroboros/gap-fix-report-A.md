# Gap-fix report — A (ooo/run/vibonitor-pivot)

Date: 2026-04-22
Branch: `ooo/run/vibonitor-pivot`
Author: Claude Opus 4.7 max-effort — gap-scan-perpetual-1 follow-up (cluster #7 + #1 + #8 + #15)

## Scope

Addresses the first "most user-impactful cluster" called out in the scan
summary: a first-time user who sets `ANTHROPIC_API_KEY` and runs the
app lands on `/daily-note` and sees real briefings with manifest
context, or a graceful placeholder when the key is absent — no more
"dry-run: VIBO_WRITE_ENABLED=false" lines under the default env, and
no more red 501 banner on first boot.

## Gaps closed

| ID  | Title                                                                                  |
|-----|----------------------------------------------------------------------------------------|
| #1  | Daily-note project-day briefing ALWAYS ignores currentFocus + milestonesSummary        |
| #7  | Dry-run gate on `/api/vibo/agent/briefing` reads legacy `VIBO_WRITE_ENABLED` only      |
| #8  | No graceful fallback lines when `ANTHROPIC_API_KEY` is missing on briefing route       |
| #15 | Docs claim `VIBO_WRITE_ENABLED` is "legacy" but briefing route uses it as primary gate |

## Files touched

- `apps/web/app/api/vibo/agent/briefing/route.ts`
  - Replaced the route-local `writeEnabled()` helper with a call to
    `isLocalWriteEnabled()` from `apps/web/lib/write-flags.ts` — the
    same helper already used by `daily-note/save/route.ts`, so the
    briefing path now follows the documented per-scope semantics
    (`VIBO_LOCAL_WRITE_ENABLED` default true, `VIBO_WRITE_ENABLED`
    respected only as a hard-override).
  - Added an `agentKeyConfigured()` predicate mirroring
    `agentIsConfigured()` in `apps/web/app/api/vibo/sync/_lib/agent.ts`.
    Both variants (prompt + project-day) short-circuit to HTTP 200 with
    `{ ok: true, source: "no-key", lines: ["(No ANTHROPIC_API_KEY — set
    it in .env.local to enable briefings)"], model, effort }` when the
    key is unset. `LOCKED_CLAUDE_MODEL` / `LOCKED_CLAUDE_EFFORT` are
    echoed for observability without calling the lock-assert path
    (never a runtime throw on a bare env).
  - Updated the remaining dry-run diagnostic strings to reference
    `VIBO_LOCAL_WRITE_ENABLED=false` so the UI surfaces the correct
    knob when the gate is actually off.
  - Kept the Claude invocation end-to-end routed through
    `buildClaudeAgentPromptRequest()` + `runClaudeAgent()` — the AC-9
    agent-model lock is untouched. The handler sets
    `process.env.VIBO_WRITE_ENABLED="true"` for the duration of a
    single project-day request (only when unset) so the downstream
    `summarizeProjectDay` helper in `@vibonitor/core/summarize`, which
    still consults the legacy env internally, doesn't double-gate the
    path into a permanent dry-run. Scoped via try/finally so no
    residual env state leaks between requests.

- `apps/web/app/(workspace)/daily-note/[date]/daily-note-client.tsx`
  - Added a `manifestContext` state + dedicated `useEffect` that GETs
    `/api/vibo/project/<projectId>/manifest` when `projectId` is in
    the URL. On ANY failure (network / 5xx / parse / malformed body)
    it falls back to `EMPTY_MANIFEST_CONTEXT` — the page never
    crashes on a missing or empty manifest.
  - Introduced `summarizeMilestones()` to fold the first three
    `manifest.milestones[]` entries into a single line
    (`"MVP (doing), Polish (todo), …"`) with status in parens.
  - Rewired `buildProjectDayInput()` to accept the context and
    populate `currentFocus` + `milestonesSummary` from it. The briefing
    `useEffect` now depends on both `sections` and `manifestContext`,
    so the Claude call re-fires when the manifest arrives after the
    aggregates.

## Files NOT touched (verified in-scope)

- `apps/web/lib/write-flags.ts` — `isLocalWriteEnabled()` is already
  exported (confirmed: used by `daily-note/save/route.ts` and the
  project manifest PUT handler). No edit needed, per the task
  instruction's "only if verification reveals the helper is missing a
  needed export".
- `lib/agent-model.ts`, `lib/claude-client.ts` — AC-9 agent lock
  untouched. Only a type-level re-export of `LOCKED_CLAUDE_MODEL` /
  `LOCKED_CLAUDE_EFFORT` is pulled in for the no-key response shape.
- Everything under `packages/ui/src/terminal/`,
  `packages/ui/src/sync/`, the sidebar / header / terminal-dock, and
  the sync/terminal/tree/daily-note-aggregate route families —
  per the STRICT file list.

## One-line test plans

- **Gap #7 / #15 (write-gate consolidation):** with default env
  (`VIBO_LOCAL_WRITE_ENABLED=true`, `VIBO_WRITE_ENABLED` unset) and
  `ANTHROPIC_API_KEY` set, `curl -s -X POST
  http://localhost:3100/api/vibo/agent/briefing -H
  content-type:application/json -d '{"prompt":"hi","lineCount":3}'`
  returns `{"ok":true,"lines":[…real Claude output…],"source":"ai"}`
  (previously returned `source:"dry-run"` with
  `VIBO_WRITE_ENABLED=false` lines).
- **Gap #7 (dry-run label):** unset `ANTHROPIC_API_KEY`-or-set
  `VIBO_LOCAL_WRITE_ENABLED=false` and POST the same payload; dry-run
  lines now read `dry-run: VIBO_LOCAL_WRITE_ENABLED=false` (previously
  `VIBO_WRITE_ENABLED=false`).
- **Gap #8 (no-key fallback):** `unset ANTHROPIC_API_KEY` and POST
  either variant; response is HTTP 200 with `source:"no-key"` and a
  single placeholder line — `/daily-note` no longer shows the red
  "Briefing failed: briefing 501" banner for first-time users.
- **Gap #1 (manifest context):** visit
  `/daily-note/2026-04-22?projectId=vibonitor`, populate
  `.vibomonitor/manifest.yml` with a `currentFocus:` and 3
  milestones, reload — the POST body to `/api/vibo/agent/briefing`
  now includes non-empty `input.currentFocus` and
  `input.milestonesSummary` (verify via devtools Network tab); the
  resulting briefing references the focus text. When `projectId` is
  absent or the manifest 404s, both fields are empty strings (status
  quo, page still renders).

## Verification

- `pnpm --filter @vibonitor/web typecheck` → **exit 0**.
- `pnpm --filter @vibonitor/web build` → **compiled 27 routes**
  (threshold "21+" met; unchanged `Critical dependency` warning on
  `packages/db/src/migrations/discovery.ts` predates this change and
  is already tracked as roadmap / `next.config.mjs` webpack false
  alias noise).

No new dependencies, no commits, no pushes. Agent path remains routed
through `buildClaudeAgentRequest()` + `runClaudeAgent()` in
`apps/web/lib/agent/*` (re-exports of `lib/agent-model.ts`) — the lock
is intact.

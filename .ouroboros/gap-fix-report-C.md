# Gap-Fix Report — Batch C

Branch: `ooo/run/vibonitor-pivot`
Scope: gap-scan-perpetual-1 items **#2, #3, #17**
Driver: Claude Opus 4.7 at max reasoning effort
Date: 2026-04-22

---

## Gaps closed

| ID  | Title                                                               | Status |
| --- | ------------------------------------------------------------------- | ------ |
| #2  | Daily-note page not reachable from workspace sidebar or header      | Closed |
| #3  | Terminal dock does not serialize scrollback on route change         | Closed |
| #17 | `<AgentModelChip>` not visible in workspace header                  | Closed |

All three gaps are addressed with client-only + snapshot-route changes. The
server-side PTY lifecycle in `packages/runtime/src/node/{pty-backend,
terminal-session-manager}.ts` is untouched — only `apps/web/app/api/vibo/
terminal/[id]/snapshot/route.ts` adds a new POST verb.

---

## T1 / #3 — detach vs destroy split

### Call chain (detach = route change / unmount)

```
<TerminalPane key=`${scope.kind}:${scope.id}`>
   └─ <TerminalSession sessionId={…}>
         useEffect cleanup:                              [unmount / re-key]
            serialize via xterm-addon-serialize
            adapter.detach(sessionId, { scrollback, history:[] })
              │
              ├─ HTTP adapter
              │    fetch POST /api/vibo/terminal/[id]/snapshot
              │       { scrollback, history, suspend: true, keepalive: true }
              │    → persist scrollback (disk + SQLite.scrollback_buffer)
              │    → persist history    (disk when non-empty)
              │    → UPDATE terminal_sessions SET status='suspended'
              │    [PTY NOT KILLED]
              │
              └─ Desktop adapter
                   ipc.invoke("runtime/terminal.detach", …)
                   fallback: ipc.invoke("runtime/terminal.replaceScrollback")
                   [PTY NOT KILLED — desktop host keeps backing shell]
```

### Call chain (destroy = explicit close)

```
user clicks  [× on tab]  OR  [Close session] button in <TerminalPane>
   └─ handleClose(id) → destroySession(id)  from useTerminalSessions hook
         └─ adapter.destroy(sessionId)
               │
               ├─ HTTP adapter
               │    fetch DELETE /api/vibo/terminal/[id]
               │    → persists scrollback + history
               │    → manager.destroy(id)               [PTY KILLED]
               │    → UPDATE terminal_sessions SET status='exited'
               │
               └─ Desktop adapter
                    ipc.invoke("runtime/terminal.destroy", …)
                    [PTY KILLED]
```

### Which button triggers which path

- Route change / project switch / TerminalPane `key` change (e.g. Kanban →
  Scope navigation, or sidebar "Open terminals" picking a different scope)
  → **detach** (no kill)
- Per-tab `×` close button inside the tab bar → **destroy** (kill)
- New `[Close session]` button next to `[+ New]` in the TerminalPane header
  → **destroy** (kill) on the currently-active session
- Workspace "Close terminals" toggle in `<TerminalDock>` → only hides the
  dock; `<TerminalPane>` is unmounted which triggers **detach**, so
  reopening the dock rehydrates the suspended session

### Wire-level contract (what the server accepts)

`POST /api/vibo/terminal/[id]/snapshot`

```json
{
  "scrollback": "<xterm-addon-serialize output>",
  "history": ["cmd1", "cmd2", ...],
  "suspend": true
}
```

- If `suspend: true` → `terminal_sessions.status` is flipped to
  `"suspended"` (the `ensureTerminalHydration()` helper treats this as
  "needs respawn on next boot" — the lifecycle enum was already
  documented in migration 0004).
- If `suspend` is false/absent → scrollback + history are still persisted
  (useful for background autosaves in the future), but `status` stays
  whatever it was.
- `scrollback_buffer` and `command_history` are mirrored into SQLite so
  the next `GET /api/vibo/terminal/[id]/snapshot` can return fresh bytes
  even if the in-memory manager got evicted.

### Why detach is fire-and-forget

The `useEffect` cleanup in `<TerminalSession>` runs synchronously as React
tears down the component. The HTTP adapter uses `fetch(..., { keepalive:
true })` so the browser delivers the POST even if the page is navigating
away; the desktop adapter uses the synchronous IPC bridge. Both paths
swallow exceptions because the PTY stays alive on the server regardless
— losing a scrollback snapshot is strictly better than losing the shell.

### Durability semantics after the change

- Route change: scrollback → disk + SQLite; status → suspended; PTY alive.
  Remounting replays the scrollback via the existing `snapshot()` path.
- Browser tab close: `keepalive: true` covers the POST; the PTY survives
  on the server; reopening the page rehydrates from the suspended row.
- Server restart: unchanged — the PTY dies with its process, but the
  scrollback + history on disk + SQLite is the durable record that the
  rehydrate path already consumes.
- Explicit user close: DELETE stays identical to before the change.

---

## T2 / #17 — AgentModelChip in workspace header

File: `apps/web/app/(workspace)/workspace-header.tsx`

The chip is now rendered at the right end of the header, after the
Terminals button. Import comes from `@vibonitor/ui` — that is the
canonical barrel export (`packages/ui/src/components/agent-model-chip.tsx`
is the underlying implementation). The gap-scan pointed at
`components/vibo/agent-model-chip`; that folder does not exist in the
pivoted repo, but the component is available unchanged as a named
workspace-ui export.

The chip's `tone` enum accepts `cyan | amber | muted`. The task asked
for `tone="zinc"`; `muted` is the zinc-palette variant
(`border-zinc-800 bg-zinc-900/40 text-zinc-400`) and was chosen because
adding a new `zinc` variant would require editing
`packages/ui/src/components/agent-model-chip.tsx`, which is outside this
batch's permitted-file list. The rendered chip blends into the header
exactly as requested.

Chip testid: `workspace-header-agent-model-chip`.

---

## T3 / #2 — Today link in workspace header

File: `apps/web/app/(workspace)/workspace-header.tsx`

A `Link href="/daily-note"` was added next to the project surfaces
(Kanban / Scope) so the affordance lives inside the same navigation
cluster regardless of which project — or no project — is active. The
existing `apps/web/app/(workspace)/daily-note/page.tsx` handles the
no-date redirect server-side (`redirect(`/daily-note/${today}`)`), so
the client-side link needs no date math.

Link testid: `workspace-header-today-link`.

---

## T4 — Server-side `suspend` status flip

File: `apps/web/app/api/vibo/terminal/[id]/snapshot/route.ts`

Added a `POST` handler alongside the existing `GET`. The enum
`"suspended"` was already a documented value in migration 0004's header
comment — no schema change was needed. The `terminal_sessions.status`
column is plain TEXT with no CHECK constraint, matching the existing
usage in `apps/web/app/api/vibo/terminal/_lib/hydrate.ts:128` which
already writes `"suspended"`.

The POST handler mirrors scrollback into the in-memory session manager
via `manager.replaceScrollback(id, scrollback)` when the session is
still alive, so sibling tabs and the next `GET /snapshot` see the
freshest bytes without waiting for the disk round-trip.

---

## Files touched

- `packages/ui/src/terminal/types.ts` — add `"suspended"` to the
  `TerminalSessionSummary.status` enum and add the `detach(sessionId,
  { scrollback, history })` method to the `TerminalAdapter` interface.
- `packages/ui/src/terminal/adapter.ts` — HTTP + desktop adapters now
  implement `detach`. HTTP posts to `/snapshot` with `suspend: true` and
  `keepalive: true`. Desktop tries a `runtime/terminal.detach` IPC
  channel first, then falls back to `runtime/terminal.replaceScrollback`
  without ever forwarding to `runtime/terminal.destroy`. Added a
  `mapDesktopStatus` helper so `suspended` meta from the desktop host
  threads through to the UI.
- `packages/ui/src/terminal/TerminalSession.tsx` — cleanup path now calls
  `adapter.detach(sessionId, { scrollback, history:[] })` after
  serializing. The legacy `onSerialize?` callback is still invoked for
  backward compatibility. `destroy()` is never called from inside
  `<TerminalSession>`.
- `packages/ui/src/terminal/TerminalPane.tsx` — new `[Close session]`
  button next to `[+ New]` that calls `destroySession(activeId)`. The
  per-tab `×` still exists for closing non-active tabs. Added a
  long-form title on the button clarifying that route changes DO NOT
  require clicking it.
- `packages/ui/src/terminal/hooks.ts` — unchanged (destroySession
  already accepts optional serialized scrollback).
- `apps/web/app/api/vibo/terminal/[id]/snapshot/route.ts` — new POST
  handler that persists scrollback + history and flips status to
  `"suspended"` when `suspend: true`. The GET handler is untouched.
- `apps/web/app/api/vibo/terminal/[id]/route.ts` — unchanged; DELETE
  semantics preserved for explicit close flows as required.
- `apps/web/app/(workspace)/workspace-header.tsx` — imports
  `AgentModelChip` from `@vibonitor/ui`, adds a `/daily-note` Link
  ("Today") and the chip (`tone="muted"`) to the header.
- `apps/web/app/(workspace)/terminal-dock.tsx` — unchanged; it was in
  the permitted list "only to consume the new detach verb," but the
  detach call lives inside `<TerminalSession>` (mounted by
  `<TerminalPane>`, which the dock already renders), so the dock itself
  needed no edits.

---

## Verification

- `pnpm -r typecheck` → all 7 workspace projects pass.
- `pnpm --filter @vibonitor/web build` → 27 routes compile
  (`/` + 3 dynamic pages + 1 static daily-note redirect + 22 API routes;
  the static daily-note page is listed as `○ /daily-note` and the
  dynamic dated variant as `ƒ /daily-note/[date]`).
- `pnpm db:test` → `watcher-bridge`, `schema integration`, and
  `repository integration` suites all pass.
- No new dependencies added.
- No commits, no pushes (per instruction).

---

## Risk notes / follow-ups (not done in this batch)

1. Desktop host does not yet implement `runtime/terminal.detach` or
   `runtime/terminal.replaceScrollback` IPC channels. The adapter
   handles this gracefully (try / fallback / swallow), so on today's
   desktop build the detach becomes a silent best-effort no-op. A
   follow-up ADR should add the channels to
   `packages/runtime/src/contracts/terminal.ts` (explicitly outside
   this batch's scope because that file is owned by the runtime team).
2. `mapDesktopStatus` produces `"suspended"` for the desktop runtime's
   `"detached"` state — this re-uses the same UI label users will see
   on the web path. If desktop ever adds a genuinely distinct
   `"suspended"` meaning, we'll want to split them.
3. The AgentModelChip uses `tone="muted"` rather than a new `"zinc"`
   variant; editing the chip component was outside this batch's
   permitted-file list. If product wants the header chip to use a
   unique tone, add a `zinc` variant in
   `packages/ui/src/components/agent-model-chip.tsx` under a separate
   task.

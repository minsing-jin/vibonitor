# Gap Fix Report — MED-2 (perpetual pass 1)

Branch: `ooo/run/vibonitor-pivot`
Scope: close gaps #9, #11, #12 (MED) + #10, #18 (LOW) from
`.ouroboros/gap-scan-perpetual-1.md`.

## Gaps closed

| Gap | Priority | Task | Summary |
|-----|----------|------|---------|
| #9  | MED | T1 | `db-seed.ts` skips projects whose `github.owner` matches a placeholder sentinel so fresh clones surface the sidebar empty-state CTA. |
| #10 | LOW | T4 | README now documents `pnpm roadmap:publish` with dry-run + real-run one-liners and the `VIBO_GITHUB_WRITE_ENABLED=true` opt-in gate. |
| #11 | MED | T2 | Terminal-create API rejects `scope.id` values that don't exist in `tree_nodes`; TerminalDock disables its toggle for sentinel scopes and surfaces the clear hint "Open a project to spawn a terminal here."; TerminalPane renders the API error inline via `data-testid="terminal-pane-error"`. |
| #12 | MED | T3 | Desktop production boot now probes the renderer URL with a 3 s deadline. If unreachable, shows a native `dialog.showErrorBox` with the exact `pnpm --filter @vibonitor/web start` hint, then quits. Option (a) spawning a bundled `.next/standalone/server.js` child is implemented as an opt-in behind `VIBONITOR_WEB_STANDALONE=1` (stretch). |
| #18 | LOW | T5 | Added `apps/e2e/tests/scope.spec.ts` with three cases: scope-fields presence, DnD-ready milestone list (soft drag), and a Save → PUT `/api/vibo/project/<id>/manifest` route-intercept assertion. Skips gracefully on unseeded targets. |

## Desktop option chosen

**Option (b) — baseline.** The minimum-viable fix is a native dialog
+ quit when the renderer URL is unreachable within 3 seconds. This is
what ships unconditionally in production mode.

Option (a) — spawning `.next/standalone/server.js` as a child process
— is additionally wired as a stretch opt-in gated on
`VIBONITOR_WEB_STANDALONE=1`. When the env var is set AND a bundled
`server.js` is found under any of the standard packaging paths, the
main process spawns it, pipes stdout/stderr to the Electron logs, and
kills it on `before-quit` / `window-all-closed`. The reachability
probe still runs afterwards so a broken embedded server falls through
to the native dialog rather than rendering a white window.

## Files touched

- `scripts/db-seed.ts` — added `isPlaceholderOwner()` helper, early-skip in
  tree-insert loop + manifest loop + GitHub-pointer loop.
- `apps/web/app/api/vibo/terminal/create/route.ts` — hoisted registry
  resolution, added tree-node existence check for `project` scopes.
- `apps/web/app/(workspace)/terminal-dock.tsx` — sentinel-scope
  detection (`scope.id.startsWith("__")`), disabled toggle + single-
  line hint + pane suppression.
- `packages/ui/src/terminal/TerminalPane.tsx` — inline red caption
  (`data-testid="terminal-pane-error"`) for create errors that the
  hook surfaces through its `error` state without flipping `status`.
- `apps/desktop/electron/main.ts` — web-server probe (`probeRendererReachable`
  + `waitForRenderer`), native dialog (`showWebServerMissingDialog`),
  standalone child-process spawn (`maybeSpawnStandaloneServer` +
  `disposeWebServerChild`) wired into the bootstrap + quit flows.
- `apps/desktop/electron/config.ts` — updated module-header comment to
  describe the new production launch contract.
- `README.md` — added "Opt-in: Publish non-goals as GitHub issues"
  subsection under the Roadmap heading.
- `apps/e2e/src/adapter/selectors.ts` — added `SCOPE_VIEW` selector
  constants.
- `apps/e2e/tests/scope.spec.ts` — new file (three tests).

## Files NOT touched

Per the task constraints, no changes were made to `@vibonitor/ui/kanban`,
`@vibonitor/ui/sidebar`, `@vibonitor/ui/sync`, `@vibonitor/ui/scope`,
`@vibonitor/ui/daily-note`, any `apps/web/app/api/vibo/{sync,kanban,tree,agent,daily-note,project}/`
route, the workspace header/sidebar, `apps/web/lib/`, the agent-model
lock modules, or the Ouroboros seed file. `packages/ui/src/terminal/hooks.ts`
was left alone — the dock already prevents the pane from mounting with
a sentinel scope, so the create path never fires for `__default__`.

## Verification (all green)

```
pnpm -r typecheck                    # all 7 projects pass
pnpm --filter @vibonitor/web build   # 28 routes compiled
pnpm --filter @vibonitor/desktop build  # clean build, no new errors
pnpm --filter @vibonitor/e2e typecheck  # scope.spec.ts compiles cleanly
```

## Constraints respected

- No commits, no pushes.
- No new runtime deps (used Node stdlib `node:child_process`,
  `node:http`, `node:https`, `node:fs`). `@types/node` was already a
  desktop devDependency.
- Each file change is minimal.

— end report —

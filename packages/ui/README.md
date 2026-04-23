# @vibonitor/ui

Shared UI primitives for the Vibonitor personal-OS + vibecoding workspace.

This package holds shadcn-style, Tailwind-powered React 19 primitives plus the
feature-level components (sidebar, kanban, daily-note, scope, terminal, sync)
that make up the workspace shell. It is consumed **identically** by both
runtimes so visual and behavioural parity are guaranteed:

- `apps/web` — Next.js 15 web client (renders the UI bundle directly).
- `apps/desktop` — Electron shell (loads the Next.js bundle over HTTP; the
  same `@vibonitor/ui` modules run inside the renderer process).

Because the desktop renderer consumes the exact same Next.js HTML + JS served
by `apps/web`, every primitive in this package is effectively runtime-shared
the moment it ships. Keeping this package runtime-agnostic is what makes that
parity safe.

## Runtime-agnostic contract

Anything in `packages/ui/src/**` MUST NOT reach into runtime-specific APIs.
Concretely:

- No Node.js builtins (`fs`, `path`, `os`, `crypto`, `child_process`,
  `node:*`, ...). The UI bundle runs inside a browser / renderer process.
- No Electron APIs (`electron`, `electron/main`, `electron/renderer`, ...).
  Those belong inside `apps/desktop/electron/**`.
- No native-binding packages (`better-sqlite3`, `chokidar`, `fsevents`,
  `node-pty`). Those are owned by `@vibonitor/runtime`'s `src/node/*`
  subpath.
- No direct use of `window.require`, `process.versions.electron`, or other
  runtime sniffing other than the narrow feature-detect pattern described
  below.

When a UI surface legitimately needs runtime-specific capability (terminal
streams, filesystem watch, SQLite queries), reach for it through
`@vibonitor/runtime` — an adapter interface whose concrete implementation
is chosen at render time by feature-detecting the desktop preload bridge
on `window.vibonitor`. The canonical example lives in
`src/terminal/adapter.ts`:

```ts
// Picks a desktop IPC adapter if window.vibonitor is present, otherwise
// falls back to the web SSE adapter. Both implement the same interface
// so the rest of the UI never branches on runtime.
export function resolveTerminalAdapter(): TerminalAdapter { /* ... */ }
```

### Guard

The contract is enforced by a static scanner:

```bash
pnpm --filter @vibonitor/ui test
# or just the guard:
pnpm --filter @vibonitor/ui check:runtime-agnostic
```

`scripts/check-runtime-agnostic.mjs` walks every `.ts` / `.tsx` file under
`src/` and fails CI if any file imports a forbidden module. A companion
self-test (`check-runtime-agnostic.self-test.mjs`) proves the guard still
fires by feeding it fixtures with known-bad specifiers.

## Consumer setup

Both runtimes already consume `@vibonitor/ui` via the pnpm workspace
(`"@vibonitor/ui": "workspace:*"`). Two extra bits are required in the
web consumer so Tailwind and Next.js pick up the package's sources:

- `apps/web/tailwind.config.ts` — `content` includes
  `"../../packages/ui/src/**/*.{js,ts,jsx,tsx}"` so utility classes survive
  the JIT purge.
- `apps/web/next.config.mjs` — `transpilePackages` lists `@vibonitor/ui` so
  Next.js bundles its TS sources directly and honours the `.js` → `.ts`
  extension alias used by relative imports.

No additional wiring is needed in `apps/desktop`: it loads the Next.js
bundle over HTTP, so the shared UI reaches the Electron renderer through
the web pipeline. The workspace dependency is still declared on the
desktop package so the package graph (and therefore the dev-mode
`pnpm install`) stays honest about what the shell needs at runtime.

## Exports

```ts
// Top-level primitives + barrels
import { Button, Input, Dialog, AgentModelChip, cn } from "@vibonitor/ui";

// Finer-grained, tree-shakable subpaths
import { Button, Input, Dialog, Card, Badge } from "@vibonitor/ui/primitives";
import { Button } from "@vibonitor/ui/button"; // legacy back-compat subpath
import { SidebarTree, useTreeNodes } from "@vibonitor/ui/sidebar";
import { KanbanBoard } from "@vibonitor/ui/kanban";
import { DailyNoteEditor } from "@vibonitor/ui/daily-note";
import { ScopeView } from "@vibonitor/ui/scope";
import { TerminalPane, resolveTerminalAdapter } from "@vibonitor/ui/terminal";
import { PullPushToolbar, ConflictResolutionDialog } from "@vibonitor/ui/sync";
```

| Subpath                         | Surface                                                                        |
| ------------------------------- | ------------------------------------------------------------------------------ |
| `@vibonitor/ui`                 | Re-exports everything below (preferred for ad-hoc imports).                    |
| `@vibonitor/ui/primitives`      | shadcn-style atoms: `Button`, `Input`, `Textarea`, `Select`, `Label`, `Dialog` (+ `DialogHeader`/`DialogTitle`/`DialogDescription`/`DialogBody`/`DialogFooter`/`DialogCloseButton`), `Card` (+ `CardHeader`/`CardTitle`/`CardDescription`/`CardContent`/`CardFooter`), `Badge`. |
| `@vibonitor/ui/button`          | Back-compat shim re-exporting `Button`, `buttonVariants`, `ButtonProps` from the primitives barrel. |
| `@vibonitor/ui/agent-model-chip`| `AgentModelChip` — read-only badge that advertises the AC 9 agent model lock.  |
| `@vibonitor/ui/cn`              | `twMerge(clsx(...))` helper.                                                   |
| `@vibonitor/ui/sidebar`         | `SidebarTree`, `useTreeNodes`, flatten / move helpers.                         |
| `@vibonitor/ui/kanban`          | `KanbanBoard`, column / card / detail-panel primitives + `useKanbanBoard`.     |
| `@vibonitor/ui/daily-note`      | `DailyNoteEditor`, `DailyNoteAggregates`.                                      |
| `@vibonitor/ui/scope`           | `ScopeView`, `MilestoneList`, `EMPTY_SCOPE_MANIFEST`.                          |
| `@vibonitor/ui/terminal`        | `TerminalPane`, `TerminalSession`, `resolveTerminalAdapter`.                   |
| `@vibonitor/ui/sync`            | `PullPushToolbar`, `ConflictResolutionDialog`, `useSync`.                      |

Every consumer ships Tailwind — this package emits class names, not CSS.

## Scripts

```bash
pnpm --filter @vibonitor/ui typecheck              # no-emit type check
pnpm --filter @vibonitor/ui check:runtime-agnostic # static guard
pnpm --filter @vibonitor/ui test                   # guard + guard self-test
pnpm --filter @vibonitor/ui build                  # emit dist/ with .js + .d.ts
pnpm --filter @vibonitor/ui dev                    # watch-mode tsc
pnpm --filter @vibonitor/ui clean                  # remove dist + .tsbuildinfo
```

`build` is optional for the in-repo runtimes (web + desktop consume the
`src/` sources directly through Next.js `transpilePackages`). The build
output exists mostly for future external consumers (CLI, scripts) that
cannot participate in the TS bundler pipeline.

## Adding a new primitive

1. Create `src/primitives/<name>.tsx` for shadcn-style atoms (buttons,
   inputs, modals, cards, badges). Feature-level surfaces keep living
   under `src/<feature>/<Component>.tsx`.
2. Re-export from `src/primitives/index.ts` (the primitives barrel) and
   from the top-level barrel (`src/index.ts`). Feature surfaces export
   through their own `src/<feature>/index.ts` barrel.
3. If the primitive should be importable as `@vibonitor/ui/<name>`, add a
   subpath entry under `package.json#exports`. The preferred entry for
   new atoms is `@vibonitor/ui/primitives`; dedicated subpaths remain
   for legacy back-compat (`@vibonitor/ui/button`).
4. Keep the module runtime-agnostic (see the contract above). Any
   capability that needs filesystem / PTY / SQLite / Electron must go
   through `@vibonitor/runtime` via the adapter pattern, not a direct
   import.
5. Run `pnpm --filter @vibonitor/ui typecheck test` before opening a PR —
   the guard catches contract violations that typecheck alone wouldn't.

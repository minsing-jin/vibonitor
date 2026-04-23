# @vibonitor/desktop

Electron shell for Vibonitor — the personal OS + vibecoding workspace. The
desktop app is intentionally a **thin wrapper** around the shared Next.js UI
bundle that lives in [`apps/web`](../web). Web and desktop ship with feature
parity; we wrap, we do not fork.

## Layout

```
apps/desktop/
├── electron/
│   ├── main.ts      # Electron main process entry
│   ├── preload.ts   # contextBridge exposing window.vibonitor
│   ├── config.ts    # Dev/prod mode + URL resolution
│   └── types.ts     # Shared preload bridge types
├── tsconfig.json        # Editor + typecheck config (noEmit)
├── tsconfig.main.json   # Emit config for dist/main.js + dist/preload.js
└── package.json
```

## Runtime model

1. **Main process** boots a single `BrowserWindow` styled to match the web
   app (dark, Zinc), enforces single-instance, and routes `target="_blank"`
   links to the system browser.
2. **Renderer** loads the shared Next.js bundle from `apps/web` over HTTP
   (`http://localhost:3100` by default). No duplicate React tree, no forked
   components.
3. **Preload** exposes a minimal read-only metadata object at
   `window.vibonitor` so the UI can feature-detect desktop mode without
   importing Electron APIs directly. Richer IPC (terminals, SQLite, file
   watcher, GitHub sync) will be layered onto this bridge in later sub-ACs.

## Dev workflow

Two-terminal workflow keeps Next.js HMR and Electron main-process rebuilds
independent:

```bash
# Terminal 1 — shared Next.js UI bundle
pnpm --filter @vibonitor/web dev

# Terminal 2 — Electron shell (compiles main+preload, then launches)
pnpm --filter @vibonitor/desktop dev
```

Environment overrides:

| Variable                         | Default                   | Purpose                                 |
| -------------------------------- | ------------------------- | --------------------------------------- |
| `VIBONITOR_DESKTOP_MODE`         | `development`             | `development` or `production` boot mode |
| `VIBONITOR_WEB_URL`              | `http://localhost:3100`   | Where the BrowserWindow loads the UI    |
| `VIBONITOR_DESKTOP_DEVTOOLS`     | `1` in dev                | Set `0` to suppress DevTools on boot    |

## Production mode

`pnpm --filter @vibonitor/desktop start` expects a running `next start` on
`http://localhost:3100`. An embedded `next start` child process inside the
packaged binary is out of scope for MVP — the shell still loads the
renderer over HTTP from the Next.js process managed by the web workspace.

## Packaging (AC 70203 / sub-AC 3)

The desktop shell is packaged with
[electron-builder](https://www.electron.build/). Config lives in
[`electron-builder.yml`](./electron-builder.yml) — one file owns every
platform target, file allow-list, and naming rule so CI and release
scripts never disagree.

| Command                                               | Purpose                                                                    |
| ----------------------------------------------------- | -------------------------------------------------------------------------- |
| `pnpm --filter @vibonitor/desktop package:dir`        | Build `dist/` + produce an *unpacked* app directory in `dist-electron/`.   |
| `pnpm --filter @vibonitor/desktop package`            | Same inputs, but produce the platform installer (dmg/exe/AppImage).        |
| `pnpm --filter @vibonitor/desktop package:clean`      | Delete `dist-electron/` without touching `dist/`.                          |
| `pnpm desktop:package:dir` (root alias)               | Convenience wrapper used by `ci:desktop-smoke`.                            |

### What ends up inside the binary

Only what the main process needs. The shell is a thin wrapper — the full
React tree lives in `apps/web` and is loaded over HTTP at boot, so we do
not ship the Next.js bundle into the asar. The file allow-list in
`electron-builder.yml` keeps the packaged bundle to just:

- `dist/` (compiled main + preload + IPC router)
- `package.json` (so Electron's loader can resolve `main`)
- Electron itself (pulled in by electron-builder)

`node-pty` is the only native module in the desktop graph and is listed
under `optionalDependencies`. For the MVP smoke gate we explicitly
exclude it from the package and keep `npmRebuild: false` so CI does not
have to spend minutes on an Electron ABI rebuild the smoke suite does
not exercise. A full release pipeline flips both back on.

### Feeding the smoke suite

`apps/e2e` can drive either the compiled entry script (fast, default for
local iteration) or the packaged binary (matches what ships in CI). The
target is selected via env vars:

| Env var                                 | Effect                                                                                   |
| --------------------------------------- | ---------------------------------------------------------------------------------------- |
| *(unset)*                               | Adapter launches `apps/desktop/dist/main.js` via the devDep Electron.                    |
| `VIBONITOR_E2E_DESKTOP_TARGET=packaged` | Adapter auto-resolves the packaged binary inside `dist-electron/` and launches it.       |
| `VIBONITOR_E2E_DESKTOP_BINARY=<path>`   | Adapter launches the given absolute path — escape hatch for custom builds / matrices.    |

Convenience scripts:

```bash
# Package + run the smoke suite against the packaged binary in one step
pnpm e2e:desktop:packaged

# CI pipeline: build web prod artefact, package desktop, run smoke suite
pnpm ci:desktop-smoke
```

### CI wiring

[`.github/workflows/desktop-smoke.yml`](../../.github/workflows/desktop-smoke.yml)
runs on every push to `main` and every pull request. It builds the
production web artefact, packages the Electron shell with
`electron-builder --dir`, and launches the resulting Linux binary under
xvfb to run the Playwright smoke suite. See the workflow header for the
rationale behind keeping it split from `web-smoke.yml`.

## Constraints honored by this scaffold

- **Feature parity with web**: renderer loads the exact same Next.js bundle,
  no forked UI.
- **Asset reuse**: depends on `@vibonitor/ui` over the pnpm workspace and
  consumes `apps/web` over HTTP; nothing in this workspace duplicates shadcn
  primitives or app routes.
- **Security**: `contextIsolation: true`, `nodeIntegration: false`, external
  navigation is denied and handed to the system browser.
- **Single-instance**: opening the app twice focuses the live window.

/**
 * Desktop target adapter — launches the Vibonitor Electron shell and
 * returns its first BrowserWindow as a Playwright {@link Page} so the
 * same specs that run against the web dev server can run against the
 * desktop renderer with zero changes.
 *
 * Two launch modes are supported:
 *
 *   1. **"entry" mode (default, fast path for local iteration).**
 *      `_electron.launch({ args: [entryScript] })` spawns Electron with
 *      the compiled `apps/desktop/dist/main.js` as the entry script. This
 *      is the same binary Playwright used before Sub-AC 3 — no OS
 *      packaging required, fast to iterate on.
 *
 *   2. **"binary" mode (CI / release QA).**
 *      `_electron.launch({ executablePath })` launches the packaged
 *      platform executable produced by
 *      `pnpm --filter @vibonitor/desktop package:dir` (see
 *      `apps/desktop/electron-builder.yml`). This exercises the real
 *      on-disk artefact — .app on macOS, renamed-electron binary on
 *      Linux, .exe on Windows — proving that the packaging pipeline
 *      itself still boots into a parity-complete renderer.
 *
 *      Binary mode activates when either:
 *        - the env var `VIBONITOR_E2E_DESKTOP_BINARY=<abs-path>` is set;
 *        - OR `VIBONITOR_E2E_DESKTOP_TARGET=packaged` is set and the
 *          resolver in `@vibonitor/desktop/electron/packaged-paths`
 *          finds a packaged build on disk.
 *
 *      The desktop CI workflow sets these vars after a `package:dir`
 *      step so the smoke suite runs against the packaged artefact
 *      automatically.
 *
 * Both modes end up handing the same {@link WorkspaceAdapter} shape to
 * the spec files — Playwright tests never branch on how the shell was
 * launched; they just open the landing route and assert parity.
 */
import { _electron as electron, type ElectronApplication, type Page } from "@playwright/test";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type { WorkspaceAdapter } from "./types";
import { WORKSPACE_ROUTES } from "./selectors";

export interface CreateDesktopAdapterOptions {
  /**
   * Override the entry script to launch in "entry" mode (the default).
   * Defaults to `apps/desktop/dist/main.js`, resolved relative to this
   * source file so `pnpm --filter @vibonitor/e2e test` works regardless
   * of the shell's current working directory.
   *
   * Ignored when {@link binaryPath} (or the `VIBONITOR_E2E_DESKTOP_BINARY`
   * env var) is set — binary mode always wins because it exercises the
   * real packaged artefact, which is strictly closer to what ships.
   */
  entryScript?: string;
  /**
   * Absolute path to the packaged platform executable produced by
   * `pnpm --filter @vibonitor/desktop package:dir`. When provided the
   * adapter enters "binary" mode and Electron is launched via
   * `electron.launch({ executablePath })`. See the module header for the
   * env-var equivalents.
   */
  binaryPath?: string;
  /**
   * Override `VIBONITOR_WEB_URL` passed to the spawned Electron main
   * process. The Electron shell loads the shared Next.js bundle from this
   * URL, so tests can point the desktop renderer at an alternate host
   * (staging, a different port) without touching the shell config.
   */
  webUrl?: string;
  /**
   * Override `VIBONITOR_DESKTOP_MODE`. Tests run in production mode by
   * default so the shell behaves as it would for an end user.
   */
  mode?: "development" | "production";
  /** Additional env merged onto the spawned process. */
  extraEnv?: NodeJS.ProcessEnv;
  /** Optional seed route to load after the renderer boots. */
  initialRoute?: string;
}

/**
 * Which on-disk artefact the desktop adapter should drive for a given
 * Playwright run.
 */
export type DesktopLaunchMode = "entry" | "binary";

export interface ResolvedDesktopTarget {
  readonly mode: DesktopLaunchMode;
  /** Absolute path on disk. `main.js` in entry mode, platform exe in binary mode. */
  readonly path: string;
  /**
   * Short label surfaced in error messages so it is obvious from a log
   * line which artefact a CI job tried to launch.
   */
  readonly label: string;
}

/**
 * Absolute path to `apps/desktop/dist/main.js`. We resolve from the module
 * URL rather than `process.cwd()` so the path is correct under both
 * `pnpm --filter @vibonitor/e2e test` (cwd = apps/e2e) and
 * `pnpm -w test` (cwd = repo root).
 */
export function resolveDesktopEntry(): string {
  const here = fileURLToPath(new URL(".", import.meta.url));
  // apps/e2e/src/adapter → ../../../desktop/dist/main.js
  return resolve(here, "..", "..", "..", "desktop", "dist", "main.js");
}

/**
 * Absolute path to `apps/desktop/dist-electron/`. Used by the packaged-
 * binary resolver below to find whichever platform subdirectory
 * electron-builder chose.
 */
function resolveDistElectronRoot(): string {
  const here = fileURLToPath(new URL(".", import.meta.url));
  // apps/e2e/src/adapter → ../../../desktop/dist-electron
  return resolve(here, "..", "..", "..", "desktop", "dist-electron");
}

/**
 * Platform-specific candidate subdirectories electron-builder uses for a
 * `--dir` target. Kept in sync with `apps/desktop/electron/packaged-paths.ts`
 * — we redeclare here rather than importing so the e2e package can resolve
 * packaging paths without depending on the desktop workspace being built
 * into its `dist/` tree at the time `tsc --noEmit` runs.
 *
 * Order matters: the first entry whose executable exists on disk wins, so
 * arch-native layouts (mac-arm64, win-arm64-unpacked) are listed ahead of
 * the fallback x64 locations on runners whose `process.arch` matches.
 */
function packagedBinaryCandidates(): readonly {
  readonly dir: string;
  readonly relativeExecutable: string;
}[] {
  switch (process.platform) {
    case "darwin":
      return [
        {
          dir: process.arch === "arm64" ? "mac-arm64" : "mac",
          relativeExecutable: "Vibonitor.app/Contents/MacOS/Vibonitor"
        },
        { dir: "mac", relativeExecutable: "Vibonitor.app/Contents/MacOS/Vibonitor" },
        {
          dir: "mac-arm64",
          relativeExecutable: "Vibonitor.app/Contents/MacOS/Vibonitor"
        },
        {
          dir: "mac-universal",
          relativeExecutable: "Vibonitor.app/Contents/MacOS/Vibonitor"
        }
      ];
    case "linux":
      return [
        { dir: "linux-unpacked", relativeExecutable: "vibonitor" },
        { dir: "linux-arm64-unpacked", relativeExecutable: "vibonitor" }
      ];
    case "win32":
      return [
        { dir: "win-unpacked", relativeExecutable: "Vibonitor.exe" },
        { dir: "win-arm64-unpacked", relativeExecutable: "Vibonitor.exe" }
      ];
    default:
      return [];
  }
}

/**
 * Walk the candidate list and return the first packaged binary that
 * actually exists on disk. Returns `null` when nothing is found so
 * callers can print a diagnostic that lists every path probed.
 */
export function resolvePackagedBinary(): string | null {
  const root = resolveDistElectronRoot();
  for (const candidate of packagedBinaryCandidates()) {
    const full = resolve(root, candidate.dir, candidate.relativeExecutable);
    if (existsSync(full)) {
      return full;
    }
  }
  return null;
}

/**
 * Inspect `VIBONITOR_E2E_DESKTOP_TARGET` / `VIBONITOR_E2E_DESKTOP_BINARY`
 * alongside explicit adapter options and decide which artefact the
 * current Playwright run should drive.
 *
 * Precedence (highest wins):
 *   1. `options.binaryPath`                              — explicit request
 *   2. `VIBONITOR_E2E_DESKTOP_BINARY=/abs/path`          — CI override
 *   3. `VIBONITOR_E2E_DESKTOP_TARGET=packaged`           — auto-resolve
 *   4. `options.entryScript`                             — explicit request
 *   5. `apps/desktop/dist/main.js` (default fallback)    — local iteration
 */
export function resolveDesktopTarget(
  options: Pick<CreateDesktopAdapterOptions, "binaryPath" | "entryScript"> = {}
): ResolvedDesktopTarget {
  // (1) explicit binaryPath option
  if (options.binaryPath) {
    return {
      mode: "binary",
      path: options.binaryPath,
      label: `binaryPath option (${options.binaryPath})`
    };
  }

  // (2) env var — absolute path to a packaged binary
  const envBinary = process.env.VIBONITOR_E2E_DESKTOP_BINARY?.trim();
  if (envBinary && envBinary.length > 0) {
    return {
      mode: "binary",
      path: envBinary,
      label: `VIBONITOR_E2E_DESKTOP_BINARY (${envBinary})`
    };
  }

  // (3) env var — explicit target selector. Strictly validated so a typo
  // (e.g. `VIBONITOR_E2E_DESKTOP_TARGET=packageed`) cannot silently fall
  // through to entry mode and let a "packaged smoke" CI job pass green
  // without actually exercising the packaged artefact. Mirrors the strict
  // validation `playwright.config.ts` already applies to
  // `VIBONITOR_E2E_WEB_TARGET`.
  const rawTargetMode = process.env.VIBONITOR_E2E_DESKTOP_TARGET?.trim();
  if (rawTargetMode && rawTargetMode.length > 0) {
    const targetMode = rawTargetMode.toLowerCase();
    if (targetMode !== "packaged" && targetMode !== "entry") {
      throw new Error(
        `[vibonitor/e2e] VIBONITOR_E2E_DESKTOP_TARGET="${rawTargetMode}" is not a valid value. ` +
          `Use "packaged" (launch the electron-builder --dir output) or "entry" ` +
          `(launch the compiled dist/main.js).`
      );
    }
    if (targetMode === "packaged") {
      const resolved = resolvePackagedBinary();
      if (!resolved) {
        throw new Error(
          "[vibonitor/e2e] VIBONITOR_E2E_DESKTOP_TARGET=packaged but no packaged " +
            "binary was found. Probed paths:\n" +
            packagedBinaryCandidates()
              .map((c) =>
                "  - " +
                resolve(resolveDistElectronRoot(), c.dir, c.relativeExecutable)
              )
              .join("\n") +
            "\nRun `pnpm --filter @vibonitor/desktop package:dir` first " +
            "(or unset VIBONITOR_E2E_DESKTOP_TARGET to fall back to the " +
            "compiled dist/main.js entry script)."
        );
      }
      return {
        mode: "binary",
        path: resolved,
        label: `packaged (${resolved})`
      };
    }
    // targetMode === "entry" falls through to the entry-script branch
    // below, giving CI an explicit way to pin entry mode too.
  }

  // (4 / 5) entry-script fallback
  const entry = options.entryScript ?? resolveDesktopEntry();
  return {
    mode: "entry",
    path: entry,
    label: `dist/main.js (${entry})`
  };
}

/** Lightweight guard so we surface a useful failure when the artefact is missing. */
function assertDesktopTargetExists(target: ResolvedDesktopTarget): void {
  if (existsSync(target.path)) return;

  if (target.mode === "entry") {
    throw new Error(
      `[vibonitor/e2e] desktop entry not found at "${target.path}". ` +
        "Run `pnpm --filter @vibonitor/desktop build` first, or use " +
        "`pnpm --filter @vibonitor/e2e test:desktop` which builds it " +
        "automatically."
    );
  }

  throw new Error(
    `[vibonitor/e2e] packaged desktop binary not found at "${target.path}". ` +
      "Run `pnpm --filter @vibonitor/desktop package:dir` first, or use " +
      "`pnpm --filter @vibonitor/e2e test:desktop:packaged` which packages " +
      "and runs in one step."
  );
}

export interface DesktopAdapterHandle {
  readonly adapter: WorkspaceAdapter;
  readonly app: ElectronApplication;
  readonly page: Page;
}

/**
 * Launch the Electron shell and build a {@link WorkspaceAdapter} around
 * its first renderer window. Callers (the Playwright fixture) are
 * responsible for awaiting `handle.adapter.dispose()` in teardown to
 * release the spawned Electron process.
 *
 * Picks between entry and binary mode via {@link resolveDesktopTarget}.
 * In entry mode the compiled `dist/main.js` is handed to the dev-deps
 * Electron binary as a script argument; in binary mode the packaged
 * platform executable is launched directly and discovers its entry
 * point from its embedded `app.asar`.
 */
export async function launchDesktopAdapter(
  options: CreateDesktopAdapterOptions = {}
): Promise<DesktopAdapterHandle> {
  const target = resolveDesktopTarget({
    binaryPath: options.binaryPath,
    entryScript: options.entryScript
  });
  assertDesktopTargetExists(target);

  const webUrl =
    options.webUrl ??
    process.env.VIBONITOR_WEB_URL?.trim() ??
    process.env.PLAYWRIGHT_BASE_URL?.trim() ??
    "http://localhost:3100";

  const mode = options.mode ?? "production";

  // `electron.launch({ env })` wants `{ [k: string]: string }` — we have
  // to flatten `process.env` (whose values are `string | undefined`)
  // into a strict string-valued map first so TypeScript accepts it.
  const launchEnv: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === "string") launchEnv[key] = value;
  }
  // Ensure the shell is deterministic under test regardless of how the
  // dev shell was previously run — the IPC router, path-guard, and
  // terminal handler all consult these env vars.
  launchEnv.VIBONITOR_WEB_URL = webUrl;
  launchEnv.VIBONITOR_DESKTOP_MODE = mode;
  launchEnv.VIBONITOR_DESKTOP_DEVTOOLS = "0";
  launchEnv.ELECTRON_ENABLE_LOGGING = "1";
  if (options.extraEnv) {
    for (const [key, value] of Object.entries(options.extraEnv)) {
      if (typeof value === "string") launchEnv[key] = value;
    }
  }

  const app =
    target.mode === "binary"
      ? await electron.launch({
          // Binary mode: launch the packaged platform executable. The
          // entry script is baked into its asar, so we pass NO args —
          // electron-builder wires the `main` field during packaging.
          executablePath: target.path,
          env: launchEnv
        })
      : await electron.launch({
          // Entry mode: drive the devDep electron with the compiled
          // main.js. This is the fast-iteration path and is what the
          // default `pnpm e2e:desktop` uses locally.
          args: [target.path],
          env: launchEnv
        });

  // `firstWindow()` resolves as soon as the renderer emits `did-finish-load`.
  // The Vibonitor main process also gates on `ready-to-show`, so by the time
  // this resolves the Next.js bundle has already painted once.
  const page = await app.firstWindow();
  await page.waitForLoadState("domcontentloaded");

  if (options.initialRoute && options.initialRoute !== WORKSPACE_ROUTES.landing) {
    // Rename to avoid shadowing the outer `target` (ResolvedDesktopTarget).
    const initialUrl = new URL(options.initialRoute, webUrl).toString();
    await page.goto(initialUrl, { waitUntil: "domcontentloaded" });
  }

  const adapter: WorkspaceAdapter = {
    target: "desktop",
    page,
    async gotoRoute(path = WORKSPACE_ROUTES.landing) {
      // The Electron BrowserWindow navigates in-place — same semantics as
      // a browser page.goto — so the spec body is runtime-agnostic.
      const url = new URL(path, webUrl).toString();
      await page.goto(url, { waitUntil: "domcontentloaded" });
      return page;
    },
    async dispose() {
      // Closing the Electron app tears down the main process, preload,
      // and IPC router in one step. Guard against the app already being
      // closed so reruns in watch mode don't throw.
      try {
        await app.close();
      } catch {
        // Intentionally swallowed — dispose is best-effort.
      }
    }
  };

  return { adapter, app, page };
}

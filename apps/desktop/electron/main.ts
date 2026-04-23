/**
 * Vibonitor desktop shell — Electron main process entry.
 *
 * Responsibilities of this module:
 *   1. Boot a single BrowserWindow styled to match the web app (dark, Zinc).
 *   2. Point the renderer at the shared Next.js UI bundle served by
 *      `apps/web` (dev server in development, `next start` in production).
 *   3. Wire a hardened preload bridge that exposes minimal desktop metadata
 *      to the renderer under `window.vibonitor`.
 *   4. Install the main-process IPC router (`./ipc`) so the renderer-side
 *      `@vibonitor/runtime` desktop adapter can reach native fs + PTY
 *      capabilities over a typed, allow-listed channel surface.
 *
 * Everything richer (SQLite index, GitHub sync, sessions-on-disk) lives in
 * later sub-ACs. The router registration here is deliberately the ONLY
 * place native capabilities get exposed to the renderer — the preload is
 * a pure forwarder, so this file is the single enforcement point for what
 * the desktop runtime is allowed to do.
 *
 * Production web-server launch (gap #12)
 * --------------------------------------
 * The renderer targets `http://localhost:3100` by default. On a cold
 * production boot that URL is NOT alive unless the operator has run
 * `pnpm --filter @vibonitor/web start` in another terminal first. Two
 * strategies are supported:
 *
 *   (a) STRETCH: when `VIBONITOR_WEB_STANDALONE=1` and a bundled Next
 *       `.next/standalone/server.js` is present, we spawn it as a child
 *       process and kill it on window close. Logs are piped to the
 *       Electron process so operators can debug without a second terminal.
 *
 *   (b) BASELINE: if neither path is configured and the renderer URL is
 *       unreachable after a short probe window, we show a native dialog
 *       explaining the required command and quit. This is the minimum
 *       bar — the desktop happy-path never silently renders a dead URL.
 *
 * Option (b) is the chosen minimum. Option (a) stays opt-in.
 */

import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  shell,
  type BrowserWindowConstructorOptions
} from "electron";
import { spawn, type ChildProcess } from "node:child_process";
import * as fs from "node:fs";
import * as http from "node:http";
import * as https from "node:https";
import * as path from "node:path";

import { loadDesktopConfig, type DesktopConfig } from "./config";
import { createDesktopIpcRouter, type DesktopIpcRouter } from "./ipc";

const WINDOW_DEFAULTS: BrowserWindowConstructorOptions = {
  width: 1440,
  height: 900,
  minWidth: 1024,
  minHeight: 720,
  title: "Vibonitor",
  // Match `apps/web/app/layout.tsx` body background so the window does not
  // flash white before the renderer finishes its first paint.
  backgroundColor: "#09090b",
  show: false,
  autoHideMenuBar: true
};

let mainWindow: BrowserWindow | null = null;
let ipcRouter: DesktopIpcRouter | null = null;
let webServerChild: ChildProcess | null = null;

/**
 * Locate a bundled Next standalone server relative to the desktop build.
 * Checks two canonical locations so packaged and dev builds both work:
 *   - `apps/desktop/dist/web/.next/standalone/server.js` (packaged)
 *   - `apps/web/.next/standalone/server.js` (monorepo dev)
 * Returns `null` when neither exists.
 */
function locateStandaloneServer(): string | null {
  const candidates = [
    path.resolve(__dirname, "web", ".next", "standalone", "server.js"),
    path.resolve(__dirname, "..", "..", "web", ".next", "standalone", "server.js"),
    path.resolve(
      __dirname,
      "..",
      "..",
      "..",
      "apps",
      "web",
      ".next",
      "standalone",
      "server.js"
    )
  ];
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) return candidate;
    } catch {
      /* ignore */
    }
  }
  return null;
}

/**
 * Spawn the bundled Next standalone server as a child process when the
 * operator has opted into `VIBONITOR_WEB_STANDALONE=1`. Pipes stdout +
 * stderr to the Electron logs so silent boot failures are visible. The
 * child is killed by `disposeWebServerChild` on window close / quit.
 *
 * Returns `true` when a server was spawned, `false` when the opt-in was
 * not requested or the bundle is missing (caller falls back to option
 * (b) — the reachability probe + native dialog).
 */
function maybeSpawnStandaloneServer(config: DesktopConfig): boolean {
  if (config.mode !== "production") return false;
  if (process.env.VIBONITOR_WEB_STANDALONE !== "1") return false;
  const serverEntry = locateStandaloneServer();
  if (!serverEntry) {
    // eslint-disable-next-line no-console
    console.warn(
      "[vibonitor/desktop] VIBONITOR_WEB_STANDALONE=1 set but no .next/standalone/server.js was found — falling back to external web server."
    );
    return false;
  }

  const rendererUrl = new URL(config.rendererUrl);
  const port = rendererUrl.port || "3100";

  webServerChild = spawn(process.execPath, [serverEntry], {
    cwd: path.dirname(serverEntry),
    env: {
      ...process.env,
      PORT: port,
      HOSTNAME: rendererUrl.hostname || "127.0.0.1"
    },
    stdio: ["ignore", "pipe", "pipe"]
  });

  webServerChild.stdout?.on("data", (chunk) => {
    // eslint-disable-next-line no-console
    process.stdout.write(`[vibonitor/web] ${String(chunk)}`);
  });
  webServerChild.stderr?.on("data", (chunk) => {
    // eslint-disable-next-line no-console
    process.stderr.write(`[vibonitor/web] ${String(chunk)}`);
  });
  webServerChild.on("exit", (code, signal) => {
    // eslint-disable-next-line no-console
    console.warn(
      `[vibonitor/desktop] embedded web server exited (code=${code ?? "null"}, signal=${signal ?? "null"})`
    );
    webServerChild = null;
  });

  return true;
}

function disposeWebServerChild(): void {
  if (!webServerChild) return;
  const child = webServerChild;
  webServerChild = null;
  try {
    child.kill("SIGTERM");
  } catch {
    /* ignore */
  }
}

/**
 * HEAD-probe the renderer URL with a short timeout. Any HTTP response
 * (even 404) counts as "reachable" — we only care that a server is
 * listening on the port. Returns `false` on network error or timeout.
 */
function probeRendererReachable(
  rendererUrl: string,
  timeoutMs: number
): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const settle = (value: boolean) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };

    let parsed: URL;
    try {
      parsed = new URL(rendererUrl);
    } catch {
      settle(false);
      return;
    }

    const client = parsed.protocol === "https:" ? https : http;
    const req = client.request(
      {
        method: "HEAD",
        hostname: parsed.hostname,
        port: parsed.port || (parsed.protocol === "https:" ? 443 : 80),
        path: parsed.pathname || "/",
        timeout: timeoutMs
      },
      (res) => {
        res.resume();
        settle(true);
      }
    );
    req.on("error", () => settle(false));
    req.on("timeout", () => {
      req.destroy();
      settle(false);
    });
    req.end();
  });
}

/**
 * Poll `probeRendererReachable` until it returns `true` or the overall
 * deadline expires. Returns `true` on first success.
 */
async function waitForRenderer(
  rendererUrl: string,
  deadlineMs: number
): Promise<boolean> {
  const started = Date.now();
  // eslint-disable-next-line no-constant-condition
  while (true) {
    const remaining = deadlineMs - (Date.now() - started);
    if (remaining <= 0) return false;
    const probeTimeout = Math.min(remaining, 500);
    const ok = await probeRendererReachable(rendererUrl, probeTimeout);
    if (ok) return true;
    if (Date.now() - started >= deadlineMs) return false;
    await new Promise((r) => setTimeout(r, 150));
  }
}

/**
 * Display the native "web server missing" dialog and quit. Called when
 * the renderer URL stays unreachable for longer than the startup
 * deadline and the operator has NOT opted into the embedded server.
 */
function showWebServerMissingDialog(rendererUrl: string): void {
  const message =
    "Vibonitor needs the web server.\n\n" +
    `The renderer cannot reach ${rendererUrl}. ` +
    "Run `pnpm --filter @vibonitor/web start` in another terminal, " +
    "then restart the desktop app.";
  try {
    dialog.showErrorBox("Vibonitor — web server unreachable", message);
  } catch (err) {
    // If the native dialog cannot be shown (e.g. headless CI), at
    // least make sure the error is visible in the log.
    // eslint-disable-next-line no-console
    console.error("[vibonitor/desktop] web server unreachable:", message, err);
  }
}

async function createMainWindow(config: DesktopConfig): Promise<BrowserWindow> {
  const win = new BrowserWindow({
    ...WINDOW_DEFAULTS,
    webPreferences: {
      // Preload is compiled to CommonJS JS alongside main.js in `dist/`.
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      // Disallow remote module; keep the renderer pure and talk over IPC.
      webSecurity: true,
      spellcheck: false
    }
  });

  // Defer showing the window until the renderer reports a first paint to avoid
  // a pre-render flash — matches the feel-level UX target in the MVP spec.
  win.once("ready-to-show", () => {
    win.show();
    if (config.openDevTools) {
      win.webContents.openDevTools({ mode: "detach" });
    }
  });

  // Route any window.open / target="_blank" to the system browser; all real
  // navigation stays inside the BrowserWindow which owns the Next.js bundle.
  win.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url);
    return { action: "deny" };
  });

  // Harden the renderer: we never want it to navigate away from the shared
  // Next.js UI bundle. External links always open in the system browser.
  win.webContents.on("will-navigate", (event, targetUrl) => {
    try {
      const target = new URL(targetUrl);
      const current = new URL(config.rendererUrl);
      if (target.origin !== current.origin) {
        event.preventDefault();
        void shell.openExternal(targetUrl);
      }
    } catch {
      event.preventDefault();
    }
  });

  await win.loadURL(config.rendererUrl);
  return win;
}

/**
 * Install the IPC router once on boot. The router owns the main-process
 * fs + terminal handlers; its `getAttachedWindows()` callback always
 * returns the *live* window list so watcher/PTY events follow the current
 * BrowserWindow even after a reload.
 */
function ensureIpcRouter(): DesktopIpcRouter {
  if (ipcRouter) return ipcRouter;
  ipcRouter = createDesktopIpcRouter({
    ipcMain,
    getAttachedWindows: () => BrowserWindow.getAllWindows()
  });
  return ipcRouter;
}

async function disposeIpcRouter(): Promise<void> {
  const router = ipcRouter;
  ipcRouter = null;
  if (router) {
    try {
      await router.dispose();
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error("[vibonitor/desktop] failed to dispose IPC router", err);
    }
  }
}

function bootstrap(): void {
  // Enforce single-instance so opening the app twice focuses the live window
  // rather than spawning a second BrowserWindow with a stale renderer.
  const gotLock = app.requestSingleInstanceLock();
  if (!gotLock) {
    app.quit();
    return;
  }

  app.on("second-instance", () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  const config = loadDesktopConfig();

  app.whenReady().then(async () => {
    // Install native IPC handlers BEFORE the renderer loads so the first
    // invoke from the bundle never hits a "no handler registered" window.
    ensureIpcRouter();

    // Stretch: spawn the bundled standalone Next server when the
    // operator has opted in. Regardless of which path was taken, we
    // probe the renderer URL below — a spawned child still needs to
    // bind its listener before we call `loadURL`.
    maybeSpawnStandaloneServer(config);

    // Baseline (option b): in production we must not silently render a
    // dead URL. Probe with a bounded deadline and, if the URL never
    // becomes reachable, show a native dialog + quit. Development mode
    // skips this because the Next dev server typically outlives the
    // Electron boot and users expect hot-reload.
    if (config.mode === "production") {
      const reachable = await waitForRenderer(config.rendererUrl, 3000);
      if (!reachable) {
        showWebServerMissingDialog(config.rendererUrl);
        disposeWebServerChild();
        app.quit();
        return;
      }
    }

    mainWindow = await createMainWindow(config);

    app.on("activate", async () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        mainWindow = await createMainWindow(config);
      }
    });
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") {
      disposeWebServerChild();
      app.quit();
    }
  });

  // Give the router a chance to kill PTYs, close watchers, and remove
  // ipcMain handlers cleanly before the process tears down. Using
  // `before-quit` (not `will-quit`) because it fires even on macOS where
  // the app stays alive after the last window closes.
  app.on("before-quit", () => {
    // Intentionally fire-and-forget: Electron does not await async
    // listeners on quit lifecycle events, but kicking off dispose still
    // ensures PTY children receive SIGTERM before the main process exits.
    void disposeIpcRouter();
    disposeWebServerChild();
  });
}

bootstrap();

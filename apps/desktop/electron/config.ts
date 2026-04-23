/**
 * Runtime configuration for the Vibonitor desktop shell.
 *
 * The desktop shell is intentionally thin: it boots an Electron main process,
 * opens a BrowserWindow, and points the renderer at the *shared* Next.js UI
 * bundle that lives in `apps/web`. Feature parity with the web runtime is a
 * hard constraint for the MVP, so we never fork the UI — we only wrap it.
 *
 * Two modes are supported:
 *   - "development": loads the Next.js dev server (default http://localhost:3100)
 *   - "production":  loads the production `next start` server of apps/web (same
 *                    default URL, 3100). `apps/desktop/electron/main.ts` probes
 *                    the URL on startup; if it is unreachable within 3 seconds
 *                    a native dialog instructs the operator to run
 *                    `pnpm --filter @vibonitor/web start` in another terminal
 *                    and then quits. Setting `VIBONITOR_WEB_STANDALONE=1` opts
 *                    into spawning a bundled `.next/standalone/server.js`
 *                    child process instead (stretch path).
 *
 * Both modes can be overridden with environment variables so CI and packaging
 * pipelines can redirect the shell at alternative hosts without code changes.
 */

export type DesktopMode = "development" | "production";

export interface DesktopConfig {
  mode: DesktopMode;
  /** Fully qualified URL the BrowserWindow should load on startup. */
  rendererUrl: string;
  /** Whether the renderer should auto-open DevTools on boot. */
  openDevTools: boolean;
  /** Vibonitor runtime token exposed to the renderer via the preload bridge. */
  runtime: "desktop";
}

const DEFAULT_DEV_URL = "http://localhost:3100";
const DEFAULT_PROD_URL = "http://localhost:3100";

function resolveMode(): DesktopMode {
  const raw = process.env.VIBONITOR_DESKTOP_MODE?.toLowerCase();
  if (raw === "production" || raw === "prod") {
    return "production";
  }
  // Default to development when running `electron .` without an explicit flag
  // so `pnpm --filter @vibonitor/desktop dev` Just Works against the local
  // Next.js dev server.
  return "development";
}

export function loadDesktopConfig(): DesktopConfig {
  const mode = resolveMode();

  const rendererUrl =
    process.env.VIBONITOR_WEB_URL?.trim() ||
    (mode === "development" ? DEFAULT_DEV_URL : DEFAULT_PROD_URL);

  const openDevTools =
    mode === "development" && process.env.VIBONITOR_DESKTOP_DEVTOOLS !== "0";

  return {
    mode,
    rendererUrl,
    openDevTools,
    runtime: "desktop"
  };
}

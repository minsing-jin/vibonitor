/**
 * Preload-bridge contract — desktop-only.
 *
 * Why this file exists separate from the cross-runtime pillar specs:
 *
 *   - The cross-runtime `tests/terminal.spec.ts` already proves that
 *     `window.vibonitor.runtime === "desktop"` and that the IPC bridge
 *     exposes invoke/subscribe entry points. That assertion is the
 *     PARITY gate — desktop must not regress into a stub.
 *   - This file is the desktop-only deepening of that gate. The preload
 *     bridge is the single trust boundary between the renderer and
 *     native capabilities, so we need to lock down:
 *       1. The metadata shape the renderer feature-detects on
 *          (`runtime`, `platform`, `arch`, `mode`, `versions`).
 *       2. The IPC channel allow-list. A bogus channel must throw at
 *          the preload layer BEFORE it can reach the main process —
 *          this is the defense-in-depth check that keeps a future
 *          renderer XSS from reaching arbitrary `ipcMain` handlers.
 *       3. The minimum native FS surface (`runtime/fs.workspaceRoot`)
 *          works end-to-end, so the renderer-side fs-over-ipc adapter
 *          has something real to bind against.
 *
 * Channel allow-list reference: `apps/desktop/electron/ipc/router.ts`
 *   DESKTOP_IPC_CHANNEL_PREFIXES = ["runtime/fs.", "runtime/terminal."]
 *
 * Spec scope: this file does NOT spawn PTYs. Native PTY behaviour lives
 * in `tests/desktop/native-pty.spec.ts` so a PTY regression and a
 * bridge-shape regression fail with distinct, targeted reports.
 */
import process from "node:process";

import { test, expect } from "../../src/fixtures";
import { WORKSPACE_ROUTES } from "../../src/adapter/selectors";

test.describe("desktop: preload bridge", () => {
  test.beforeEach(async ({ workspace, target }) => {
    test.skip(
      target !== "desktop",
      "preload-bridge spec is desktop-only by design"
    );
    // Loading any route inside the workspace shell is fine — the
    // preload bridge is exposed at window-init time, before the React
    // tree mounts, so the landing route is the cheapest probe.
    await workspace.gotoRoute(WORKSPACE_ROUTES.landing);
  });

  test("bridge metadata advertises desktop runtime + platform info", async ({
    workspace,
  }) => {
    const meta = await workspace.page.evaluate(() => {
      const w = window as unknown as {
        vibonitor?: {
          runtime?: string;
          platform?: string;
          arch?: string;
          mode?: string;
          versions?: { electron?: string; chrome?: string; node?: string };
          ipc?: { invoke?: unknown; subscribe?: unknown };
        };
      };
      const v = w.vibonitor;
      if (!v) return null;
      return {
        runtime: v.runtime ?? null,
        platform: v.platform ?? null,
        arch: v.arch ?? null,
        mode: v.mode ?? null,
        electronVersion: v.versions?.electron ?? null,
        chromeVersion: v.versions?.chrome ?? null,
        nodeVersion: v.versions?.node ?? null,
        hasInvoke: typeof v.ipc?.invoke === "function",
        hasSubscribe: typeof v.ipc?.subscribe === "function",
      };
    });

    expect(meta, "window.vibonitor must exist on the desktop runtime").not.toBeNull();
    expect(meta?.runtime).toBe("desktop");

    // Platform / arch are exposed so the renderer can branch on
    // capability without importing Electron APIs. Compare against the
    // current process — the renderer runs in the same OS environment as
    // Playwright, so any drift here is a real bug.
    expect(meta?.platform).toBe(process.platform);
    expect(meta?.arch).toBe(process.arch);

    // Mode is normalised in the preload to "production" or "development".
    // The desktop adapter pins it to "production" by default, so accept
    // either deterministic value but not a free-form string.
    expect(["production", "development"]).toContain(meta?.mode ?? "");

    // The version bag is what the renderer's diagnostic UI surfaces. We
    // don't care about exact values, only that the strings are populated.
    expect((meta?.electronVersion ?? "").length).toBeGreaterThan(0);
    expect((meta?.chromeVersion ?? "").length).toBeGreaterThan(0);
    expect((meta?.nodeVersion ?? "").length).toBeGreaterThan(0);

    expect(meta?.hasInvoke).toBe(true);
    expect(meta?.hasSubscribe).toBe(true);
  });

  test("bridge object is frozen so renderer code cannot mutate trust boundary", async ({
    workspace,
  }) => {
    // Object.freeze is the preload's last-line defence against a
    // renderer-side script swapping out `window.vibonitor.ipc.invoke`
    // for an attacker-controlled shim. If this assertion ever fails,
    // somebody removed the `Object.freeze` calls in `preload.ts` and the
    // entire allow-list goes from "enforced" to "advisory".
    const frozen = await workspace.page.evaluate(() => {
      const w = window as unknown as { vibonitor?: object };
      if (!w.vibonitor) return null;
      return {
        bridge: Object.isFrozen(w.vibonitor),
        ipc: Object.isFrozen(
          (w.vibonitor as { ipc?: object }).ipc ?? {}
        ),
        versions: Object.isFrozen(
          (w.vibonitor as { versions?: object }).versions ?? {}
        ),
      };
    });
    expect(frozen).not.toBeNull();
    expect(frozen?.bridge).toBe(true);
    expect(frozen?.ipc).toBe(true);
    expect(frozen?.versions).toBe(true);
  });

  test("ipc.invoke rejects channels outside the runtime/* allow-list", async ({
    workspace,
  }) => {
    // The preload guard runs in the same isolated world as the bridge,
    // so an invocation against a non-runtime/* channel must reject
    // before the IPC ever leaves the renderer process. We capture the
    // rejection inside `evaluate` and surface a tagged result so the
    // test reports the exact channel name on failure.
    const result = await workspace.page.evaluate(async () => {
      const w = window as unknown as {
        vibonitor?: { ipc?: { invoke?: (c: string, p: unknown) => Promise<unknown> } };
      };
      const invoke = w.vibonitor?.ipc?.invoke;
      if (typeof invoke !== "function") return { ok: false, error: "no-invoke" };
      try {
        await invoke("evil/channel.exfiltrate", { secret: 1 });
        return { ok: true, error: null };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    });

    expect(result.ok, "bogus channel must throw at the preload layer").toBe(
      false
    );
    expect(result.error ?? "").toMatch(/non-allowed|not allowed|allow|reach/i);
  });

  test("ipc.invoke rejects a runtime/* channel that has no main-side handler", async ({
    workspace,
  }) => {
    // `runtime/fs.` is allow-listed by prefix, but only specific
    // channels (workspaceRoot, readFile, …) have main-process handlers
    // installed. A made-up `runtime/fs.absolutelyFake` should NOT trip
    // the preload guard (the prefix matches), but Electron's ipcMain
    // will reject because no handler is registered. That two-layer
    // failure mode is the shape we want — the suite asserts the
    // error path completes rather than hangs the renderer.
    const result = await workspace.page.evaluate(async () => {
      const w = window as unknown as {
        vibonitor?: { ipc?: { invoke?: (c: string, p: unknown) => Promise<unknown> } };
      };
      const invoke = w.vibonitor?.ipc?.invoke;
      if (typeof invoke !== "function") return { ok: false, error: "no-invoke" };
      try {
        await invoke("runtime/fs.absolutelyFakeChannelName", null);
        return { ok: true, error: null };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    });
    expect(result.ok).toBe(false);
    expect((result.error ?? "").length).toBeGreaterThan(0);
  });

  test("runtime/fs.workspaceRoot returns the absolute workspace path", async ({
    workspace,
  }) => {
    // The renderer-side `fs-over-ipc` adapter calls this on first boot
    // to anchor every later path. A failure here cascades into every
    // file-touching desktop flow, so we lock the contract independently
    // of the file routes that ride on it.
    const root = await workspace.page.evaluate(async () => {
      const w = window as unknown as {
        vibonitor?: { ipc?: { invoke?: (c: string, p: unknown) => Promise<unknown> } };
      };
      const invoke = w.vibonitor?.ipc?.invoke;
      if (typeof invoke !== "function") return null;
      const result = await invoke("runtime/fs.workspaceRoot", null);
      return typeof result === "string" ? result : null;
    });

    expect(root, "runtime/fs.workspaceRoot must return a string").not.toBeNull();
    // Path-guard normalises to POSIX separators; either way the path
    // must be absolute. A relative path here would mean the workspace
    // resolver picked up `process.cwd()` of the wrong process.
    expect(root!.length).toBeGreaterThan(1);
    expect(root!.startsWith("/") || /^[A-Za-z]:/.test(root!)).toBe(true);
  });

  test("runtime/fs.exists answers truthfully for the workspace root", async ({
    workspace,
  }) => {
    // exists() proves the FS handler is live AND that path-guard
    // accepts the workspace root itself (the boundary case that has
    // tripped the guard in the past). We resolve the root via the
    // adapter and immediately probe `exists` against `.` which the
    // handler treats as the workspace root.
    const result = await workspace.page.evaluate(async () => {
      const w = window as unknown as {
        vibonitor?: { ipc?: { invoke?: (c: string, p: unknown) => Promise<unknown> } };
      };
      const invoke = w.vibonitor?.ipc?.invoke;
      if (typeof invoke !== "function") return null;
      const root = (await invoke("runtime/fs.workspaceRoot", null)) as string;
      const exists = (await invoke("runtime/fs.exists", { path: root })) as boolean;
      return { root, exists };
    });

    expect(result, "runtime/fs.exists must return a result").not.toBeNull();
    expect(result?.exists).toBe(true);
  });
});

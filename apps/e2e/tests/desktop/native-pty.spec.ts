/**
 * Native PTY behaviour — desktop-only.
 *
 * The terminal pillar promises that BOTH project nodes (free work) and
 * kanban cards (per-issue HITL) can attach to embedded PTY sessions.
 * On the web runtime those PTYs spawn server-side and stream over SSE.
 * On the desktop runtime the renderer talks to `node-pty` (or a
 * `child_process.spawn` fallback) directly via the preload bridge —
 * that is the path this file exercises end-to-end.
 *
 * Specs in `tests/terminal.spec.ts` already prove the pillar copy and
 * the preload bridge SHAPE survive the runtime swap. This file goes one
 * level deeper: it actually drives the IPC contract and asserts the
 * native PTY round-trips real bytes through the Electron main process
 * back into the renderer's subscriber.
 *
 * Why these tests live in `tests/desktop/` rather than `tests/`:
 *   - The web project has no native PTY surface to compare against.
 *     `/api/vibo/terminal/*` covers the HTTP contract on the web side
 *     in `tests/web/terminal.spec.ts`.
 *   - The IPC channels (`runtime/terminal.spawn`, `.write`, `.data`,
 *     `.exit`, `.kill`) only exist when the Electron main process
 *     installed its handler registrations — running them in a browser
 *     would either be skipped or hang.
 *
 * Cleanup discipline:
 *   - Every test that spawns a PTY also kills it in a `try/finally`
 *     block so an assertion failure cannot leave a zombie shell holding
 *     a session slot. The session manager caps the pool, so leaks
 *     would manifest as "too many sessions" failures on later runs.
 */
import { test, expect } from "../../src/fixtures";
import { WORKSPACE_ROUTES } from "../../src/adapter/selectors";

interface DesktopTerminalMeta {
  id: string;
  cwd: string;
  shell: string;
  cols: number;
  rows: number;
  status: string;
  createdAt: number;
  lastActivityAt: number;
  sessionKey?: string;
}

test.describe("desktop: native PTY contract", () => {
  test.beforeEach(async ({ workspace, target }) => {
    test.skip(
      target !== "desktop",
      "native-pty spec exercises the Electron preload bridge"
    );
    await workspace.gotoRoute(WORKSPACE_ROUTES.landing);
  });

  test("spawn → list → kill round-trips through the preload bridge", async ({
    workspace,
  }) => {
    // The handler resolves an empty cwd to the workspace root, so we
    // pass "." as the canonical "open this terminal at the workspace
    // top-level" sentinel. Cols/rows are required numbers in the
    // contract; pick the same defaults the renderer xterm uses.
    const sessionKey = `e2e-desktop-roundtrip-${Date.now()}`;

    const result = await workspace.page.evaluate(async (key) => {
      const w = window as unknown as {
        vibonitor?: {
          ipc?: { invoke?: (c: string, p: unknown) => Promise<unknown> };
        };
      };
      const invoke = w.vibonitor?.ipc?.invoke;
      if (typeof invoke !== "function") return { ok: false, reason: "no-ipc" };

      let spawnError: string | null = null;
      let spawned: unknown;
      try {
        spawned = await invoke("runtime/terminal.spawn", {
          cwd: ".",
          cols: 80,
          rows: 24,
          sessionKey: key,
        });
      } catch (err) {
        spawnError = err instanceof Error ? err.message : String(err);
      }
      if (spawnError) {
        return { ok: false, reason: "spawn-failed", error: spawnError };
      }
      const meta = spawned as {
        id?: string;
        cwd?: string;
        shell?: string;
        cols?: number;
        rows?: number;
        status?: string;
        sessionKey?: string;
      };
      if (!meta?.id) {
        return { ok: false, reason: "spawn-no-id" };
      }

      const sessionId = meta.id;
      try {
        const listed = (await invoke("runtime/terminal.list", null)) as Array<{
          id: string;
          status: string;
        }>;
        const found = Array.isArray(listed)
          ? listed.find((s) => s.id === sessionId)
          : undefined;
        return {
          ok: true,
          spawn: meta,
          listed: Array.isArray(listed) ? listed.length : -1,
          listedFound: Boolean(found),
          listedStatus: found?.status ?? null,
        };
      } finally {
        // Best-effort cleanup. We use kill (not destroy) so the test
        // exercises the "renderer asked to terminate the process"
        // path the UI uses.
        try {
          await invoke("runtime/terminal.kill", { sessionId });
        } catch {
          /* ignore — the next test's pool prune will sweep stragglers */
        }
      }
    }, sessionKey);

    if (!result.ok && result.reason === "spawn-failed") {
      // node-pty is a native binding. On runners where it failed to
      // build, the manager's `child_process.spawn` fallback should
      // still respond — but if BOTH paths are dead (eg. truly bare
      // CI image) we skip with a clear marker rather than reporting
      // a misleading IPC contract failure.
      test.skip(
        true,
        `terminal.spawn rejected — likely no PTY backend available: ${result.error}`
      );
      return;
    }

    expect(result.ok, `unexpected failure: ${JSON.stringify(result)}`).toBe(true);
    if (!result.ok) return;

    const spawn = result.spawn as DesktopTerminalMeta;
    expect(typeof spawn.id).toBe("string");
    expect(spawn.id.length).toBeGreaterThan(0);
    expect(spawn.cols).toBe(80);
    expect(spawn.rows).toBe(24);
    expect(spawn.sessionKey).toBe(sessionKey);
    expect(["starting", "running"]).toContain(spawn.status);

    expect(result.listedFound).toBe(true);
    expect(result.listedStatus === "starting" || result.listedStatus === "running")
      .toBe(true);
  });

  test("write → data event fans out through the subscribe channel", async ({
    workspace,
  }) => {
    // We probe the actual byte path: spawn a PTY, install a subscriber
    // on `runtime/terminal.data`, write a stamp string, and assert the
    // subscriber observed bytes that echo the stamp back. The shell is
    // OS-dependent so we use a tiny universal command (`printf` exists
    // on macOS/Linux/Git-Bash on Windows).
    const stamp = `e2e-pty-stamp-${Date.now().toString(36)}`;

    // Set up the spawn + subscriber. We poll the captured chunks
    // outside this evaluate so the test can use Playwright's
    // expect.poll with an actual timeout.
    const spawnResult = await workspace.page.evaluate(async (markerStamp) => {
      const w = window as unknown as {
        vibonitor?: {
          ipc?: {
            invoke?: (c: string, p: unknown) => Promise<unknown>;
            subscribe?: (
              c: string,
              h: (payload: unknown) => void
            ) => () => void;
          };
        };
        __ptyEvents?: Array<{ sessionId: string; chunk: string }>;
        __ptyExits?: Array<{ sessionId: string; exitCode: number | null }>;
        __ptyUnsubscribe?: () => void;
        __ptyUnsubscribeExit?: () => void;
      };
      const invoke = w.vibonitor?.ipc?.invoke;
      const subscribe = w.vibonitor?.ipc?.subscribe;
      if (typeof invoke !== "function" || typeof subscribe !== "function") {
        return { ok: false, reason: "no-ipc" } as const;
      }

      const events: Array<{ sessionId: string; chunk: string }> = [];
      const exits: Array<{ sessionId: string; exitCode: number | null }> = [];
      w.__ptyEvents = events;
      w.__ptyExits = exits;

      let spawned: { id?: string } | null = null;
      try {
        spawned = (await invoke("runtime/terminal.spawn", {
          cwd: ".",
          cols: 80,
          rows: 24,
        })) as { id?: string };
      } catch (err) {
        return {
          ok: false,
          reason: "spawn-failed",
          error: err instanceof Error ? err.message : String(err),
        } as const;
      }
      if (!spawned?.id) {
        return { ok: false, reason: "spawn-no-id" } as const;
      }
      const sessionId = spawned.id;

      w.__ptyUnsubscribe = subscribe("runtime/terminal.data", (payload) => {
        const ev = payload as { sessionId?: string; chunk?: string };
        if (ev?.sessionId === sessionId && typeof ev.chunk === "string") {
          events.push({ sessionId: ev.sessionId, chunk: ev.chunk });
        }
      });
      w.__ptyUnsubscribeExit = subscribe("runtime/terminal.exit", (payload) => {
        const ev = payload as {
          sessionId?: string;
          exitCode?: number | null;
        };
        if (ev?.sessionId === sessionId) {
          exits.push({
            sessionId: ev.sessionId,
            exitCode: ev.exitCode ?? null,
          });
        }
      });

      // Use a printf so the bytes arrive immediately without waiting
      // for a prompt-redraw cycle — and end with a newline so the PTY
      // flushes the line to the listener.
      try {
        await invoke("runtime/terminal.write", {
          sessionId,
          data: `printf '${markerStamp}\\n'\n`,
        });
      } catch (err) {
        // Surface but keep the session id so cleanup still runs.
        return {
          ok: false,
          sessionId,
          reason: "write-failed",
          error: err instanceof Error ? err.message : String(err),
        } as const;
      }

      return { ok: true, sessionId } as const;
    }, stamp);

    if (!spawnResult.ok && spawnResult.reason === "spawn-failed") {
      test.skip(
        true,
        `terminal.spawn rejected — no PTY backend on runner: ${spawnResult.error}`
      );
      return;
    }
    expect(
      spawnResult.ok,
      `unexpected spawn/write failure: ${JSON.stringify(spawnResult)}`
    ).toBe(true);
    if (!spawnResult.ok) return;
    const sessionId = spawnResult.sessionId;

    try {
      // Poll until the renderer sees the stamp echoed back. PTYs are
      // free to fragment output across chunks, so we concat everything
      // we got so far before checking — that mirrors how the xterm
      // consumer actually parses the stream.
      await expect
        .poll(
          async () => {
            return workspace.page.evaluate(() => {
              const w = window as unknown as {
                __ptyEvents?: Array<{ sessionId: string; chunk: string }>;
              };
              return (w.__ptyEvents ?? []).map((e) => e.chunk).join("");
            });
          },
          {
            timeout: 15_000,
            message:
              "expected the PTY data subscriber to receive the printf marker echoed back from the shell",
          }
        )
        .toContain(stamp);
    } finally {
      // Cleanup: unsubscribe + kill the session, regardless of test outcome.
      await workspace.page
        .evaluate(async (id) => {
          const w = window as unknown as {
            vibonitor?: {
              ipc?: { invoke?: (c: string, p: unknown) => Promise<unknown> };
            };
            __ptyUnsubscribe?: () => void;
            __ptyUnsubscribeExit?: () => void;
          };
          try {
            w.__ptyUnsubscribe?.();
            w.__ptyUnsubscribeExit?.();
          } catch {
            /* ignore */
          }
          try {
            await w.vibonitor?.ipc?.invoke?.("runtime/terminal.kill", {
              sessionId: id,
            });
          } catch {
            /* ignore */
          }
        }, sessionId)
        .catch(() => undefined);
    }
  });

  test("scrollback returns the buffered output for a live session", async ({
    workspace,
  }) => {
    // Scrollback is the persistence-feel guarantee: even if the
    // renderer detaches and reattaches, recent shell output stays
    // available. We cannot test cross-process restoration here
    // (that needs `.vibomonitor/.sessions/` durability), but we CAN
    // test in-process: write a stamp, wait for it to echo, then ask
    // the manager for the scrollback and check the stamp is present.
    const stamp = `e2e-pty-scrollback-${Date.now().toString(36)}`;

    const sessionId = await workspace.page.evaluate(async (markerStamp) => {
      const w = window as unknown as {
        vibonitor?: {
          ipc?: { invoke?: (c: string, p: unknown) => Promise<unknown> };
        };
      };
      const invoke = w.vibonitor?.ipc?.invoke;
      if (typeof invoke !== "function") return null;
      let meta: { id?: string } | null = null;
      try {
        meta = (await invoke("runtime/terminal.spawn", {
          cwd: ".",
          cols: 80,
          rows: 24,
        })) as { id?: string };
      } catch {
        return null;
      }
      if (!meta?.id) return null;
      try {
        await invoke("runtime/terminal.write", {
          sessionId: meta.id,
          data: `printf '${markerStamp}\\n'\n`,
        });
      } catch {
        /* ignore — the scrollback assertion will fail explicitly below */
      }
      return meta.id;
    }, stamp);

    if (!sessionId) {
      test.skip(true, "terminal.spawn unavailable on this runner");
      return;
    }

    try {
      await expect
        .poll(
          async () => {
            return workspace.page.evaluate(async (id) => {
              const w = window as unknown as {
                vibonitor?: {
                  ipc?: {
                    invoke?: (c: string, p: unknown) => Promise<unknown>;
                  };
                };
              };
              const invoke = w.vibonitor?.ipc?.invoke;
              if (typeof invoke !== "function") return "";
              const out = (await invoke("runtime/terminal.scrollback", {
                sessionId: id,
              })) as string;
              return typeof out === "string" ? out : "";
            }, sessionId);
          },
          {
            timeout: 15_000,
            message: "scrollback must contain the printf marker once the shell echoes it",
          }
        )
        .toContain(stamp);
    } finally {
      await workspace.page
        .evaluate(async (id) => {
          const w = window as unknown as {
            vibonitor?: {
              ipc?: { invoke?: (c: string, p: unknown) => Promise<unknown> };
            };
          };
          try {
            await w.vibonitor?.ipc?.invoke?.("runtime/terminal.kill", {
              sessionId: id,
            });
          } catch {
            /* ignore */
          }
        }, sessionId)
        .catch(() => undefined);
    }
  });

  test("detach + reattach keeps the session alive without killing the PTY", async ({
    workspace,
  }) => {
    // Detach is renderer-side bookkeeping — the PTY must NOT die. We
    // assert that the detached session still appears in the listing
    // (with the IPC-layered `detached` status) and can be re-attached
    // without spawning a new shell.
    const result = await workspace.page.evaluate(async () => {
      const w = window as unknown as {
        vibonitor?: {
          ipc?: { invoke?: (c: string, p: unknown) => Promise<unknown> };
        };
      };
      const invoke = w.vibonitor?.ipc?.invoke;
      if (typeof invoke !== "function") return { ok: false, reason: "no-ipc" };

      let meta: { id?: string } | null = null;
      try {
        meta = (await invoke("runtime/terminal.spawn", {
          cwd: ".",
          cols: 80,
          rows: 24,
        })) as { id?: string };
      } catch (err) {
        return {
          ok: false,
          reason: "spawn-failed",
          error: err instanceof Error ? err.message : String(err),
        };
      }
      if (!meta?.id) return { ok: false, reason: "spawn-no-id" };
      const sessionId = meta.id;

      try {
        await invoke("runtime/terminal.detach", { sessionId });
        const afterDetach = (await invoke(
          "runtime/terminal.list",
          null
        )) as Array<{ id: string; status: string }>;
        const detachedEntry = afterDetach.find((s) => s.id === sessionId);

        const reattached = (await invoke("runtime/terminal.attach", {
          sessionId,
        })) as { id?: string; status?: string } | null;

        const afterReattach = (await invoke(
          "runtime/terminal.list",
          null
        )) as Array<{ id: string; status: string }>;
        const reattachedEntry = afterReattach.find((s) => s.id === sessionId);

        return {
          ok: true,
          detachedStatus: detachedEntry?.status ?? null,
          reattachedSnapshotStatus: reattached?.status ?? null,
          reattachedListedStatus: reattachedEntry?.status ?? null,
          sessionId,
        };
      } finally {
        try {
          await invoke("runtime/terminal.kill", { sessionId });
        } catch {
          /* ignore */
        }
      }
    });

    if (!result.ok && result.reason === "spawn-failed") {
      test.skip(true, `terminal.spawn rejected: ${result.error}`);
      return;
    }
    expect(
      result.ok,
      `unexpected detach/attach failure: ${JSON.stringify(result)}`
    ).toBe(true);
    if (!result.ok) return;

    expect(result.detachedStatus).toBe("detached");
    // The reattach snapshot status must NOT be "detached" — and the
    // session must still be present in the listing with a live status.
    expect(["running", "starting"]).toContain(
      result.reattachedSnapshotStatus ?? ""
    );
    expect(["running", "starting"]).toContain(
      result.reattachedListedStatus ?? ""
    );
  });

  test("kill removes the session from the pool", async ({ workspace }) => {
    // After kill the session must disappear from `list`. This is the
    // contract the renderer's "close terminal tab" UX relies on —
    // leaking sessions silently would inflate the per-scope cap and
    // make the next spawn fail with a confusing "pool full" error.
    const result = await workspace.page.evaluate(async () => {
      const w = window as unknown as {
        vibonitor?: {
          ipc?: { invoke?: (c: string, p: unknown) => Promise<unknown> };
        };
      };
      const invoke = w.vibonitor?.ipc?.invoke;
      if (typeof invoke !== "function") return { ok: false, reason: "no-ipc" };

      let meta: { id?: string } | null = null;
      try {
        meta = (await invoke("runtime/terminal.spawn", {
          cwd: ".",
          cols: 80,
          rows: 24,
        })) as { id?: string };
      } catch (err) {
        return {
          ok: false,
          reason: "spawn-failed",
          error: err instanceof Error ? err.message : String(err),
        };
      }
      if (!meta?.id) return { ok: false, reason: "spawn-no-id" };
      const sessionId = meta.id;

      const before = (await invoke("runtime/terminal.list", null)) as Array<{
        id: string;
      }>;
      await invoke("runtime/terminal.kill", { sessionId });
      const after = (await invoke("runtime/terminal.list", null)) as Array<{
        id: string;
      }>;
      return {
        ok: true,
        beforeHas: before.some((s) => s.id === sessionId),
        afterHas: after.some((s) => s.id === sessionId),
      };
    });

    if (!result.ok && result.reason === "spawn-failed") {
      test.skip(true, `terminal.spawn rejected: ${result.error}`);
      return;
    }
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.beforeHas).toBe(true);
    expect(result.afterHas).toBe(false);
  });
});

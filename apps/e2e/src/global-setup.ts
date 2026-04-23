/**
 * Playwright `globalSetup` — runs once before any test project starts.
 *
 * Responsibility: make sure the desktop shell's artefact exists on disk
 * so `_electron.launch()` in the desktop adapter has something to
 * spawn. There are two shapes to prepare:
 *
 *   - **entry mode (default)** — compile `apps/desktop/dist/main.js` via
 *     `pnpm --filter @vibonitor/desktop build`. Fast and used by local
 *     `pnpm e2e:desktop` runs.
 *   - **binary mode (CI)** — the smoke suite has been asked to drive
 *     the packaged binary (via `VIBONITOR_E2E_DESKTOP_TARGET=packaged`
 *     or an explicit `VIBONITOR_E2E_DESKTOP_BINARY` path). We do NOT
 *     invoke `package:dir` here because packaging is expensive and the
 *     CI workflow has already run it as a dedicated step. Instead we
 *     just assert the binary exists so a misconfigured workflow fails
 *     loudly at setup time instead of deep inside a spec's
 *     `electron.launch` call.
 *
 * When only the `web` project is selected we skip everything desktop-
 * related to keep `pnpm test:web` fast. We do NOT start the Next.js
 * server here — that is owned by the Playwright `webServer` config,
 * which gives us `waitForUrl` and `reuseExistingServer` for free.
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type { FullConfig } from "@playwright/test";

import { resolveDesktopTarget } from "./adapter/desktop";

function repoRoot(): string {
  const here = fileURLToPath(new URL(".", import.meta.url));
  // apps/e2e/src → ../../.. → repo root
  return resolve(here, "..", "..", "..");
}

function runCommand(
  command: string,
  args: string[],
  cwd: string
): Promise<void> {
  return new Promise((resolveFn, rejectFn) => {
    const child = spawn(command, args, {
      cwd,
      // Inherit stdio so CI logs show pnpm output when the build breaks —
      // a silent desktop-build failure is the most painful way for the
      // parity suite to fail mysteriously on the desktop project.
      stdio: "inherit",
      shell: process.platform === "win32"
    });
    child.on("error", rejectFn);
    child.on("exit", (code) => {
      if (code === 0) {
        resolveFn();
      } else {
        rejectFn(
          new Error(
            `[vibonitor/e2e] command "${command} ${args.join(" ")}" exited with code ${code}`
          )
        );
      }
    });
  });
}

/**
 * Returns true when at least one configured project is `desktop`. Specs
 * default to running both, but `--project=web` skips the desktop build.
 */
function desktopProjectSelected(config: FullConfig): boolean {
  return config.projects.some((project) => project.name === "desktop");
}

export default async function globalSetup(config: FullConfig): Promise<void> {
  if (!desktopProjectSelected(config)) {
    return;
  }

  const target = resolveDesktopTarget();

  if (target.mode === "binary") {
    // CI / release QA mode: the workflow has already run
    // `pnpm --filter @vibonitor/desktop package:dir`. We do NOT re-run
    // packaging here (it can take minutes and download the Electron
    // distributable) — we just fail loudly if the artefact the user
    // asked for is missing. That gives CI a single, targeted error line
    // instead of a fake "Electron exited before first window" downstream.
    if (!existsSync(target.path)) {
      throw new Error(
        `[vibonitor/e2e] ${target.label} not found on disk. ` +
          "Run `pnpm --filter @vibonitor/desktop package:dir` before the " +
          "smoke suite, or unset VIBONITOR_E2E_DESKTOP_TARGET / " +
          "VIBONITOR_E2E_DESKTOP_BINARY to fall back to the entry-script " +
          "build."
      );
    }
    return;
  }

  // Entry mode: ensure `dist/main.js` is current. The explicit
  // opt-out keeps `pnpm e2e:desktop` fast when the developer already
  // rebuilt in another terminal.
  if (
    existsSync(target.path) &&
    process.env.VIBONITOR_E2E_SKIP_DESKTOP_BUILD === "1"
  ) {
    return;
  }

  await runCommand(
    "pnpm",
    ["--filter", "@vibonitor/desktop", "build"],
    repoRoot()
  );

  if (!existsSync(target.path)) {
    throw new Error(
      `[vibonitor/e2e] desktop build reported success but "${target.path}" is missing.`
    );
  }
}

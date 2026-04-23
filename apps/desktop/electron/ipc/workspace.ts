/**
 * Workspace-root resolution for the Vibonitor desktop shell.
 *
 * The desktop runtime scopes every filesystem operation and every spawned
 * terminal session to a single "workspace root" — the directory that owns
 * `.vibomonitor/*` metafiles, `vibo.config.json`, and the user's project
 * tree. Anchoring operations here is the security backbone of the desktop
 * adapter: the path guard in `./path-guard.ts` rejects any `fs.*` request
 * that tries to escape this directory.
 *
 * Resolution order (first match wins):
 *   1. `VIBONITOR_WORKSPACE_ROOT` environment variable (explicit override).
 *   2. Walk upward from `process.cwd()` looking for a folder that contains
 *      either a `.vibomonitor/` directory or a `vibo.config.json` file.
 *   3. Electron's `userData` directory — only used as an absolute last
 *      resort so the shell never crashes on a fresh install.
 *
 * This module intentionally does not create the workspace on disk; creating
 * the `.vibomonitor/` tree is the job of the `vibo init` CLI and a later
 * onboarding flow. The desktop shell is a pure consumer.
 */

import * as path from "node:path";
import * as fs from "node:fs";

import { app } from "electron";

/** Files / directories that unambiguously mark a Vibonitor workspace root. */
const WORKSPACE_MARKERS = [".vibomonitor", "vibo.config.json"] as const;

/** Safety bound on the upward walk so we never scan the entire filesystem. */
const MAX_UPWARD_DEPTH = 12;

function isExistingPath(candidate: string): boolean {
  try {
    fs.accessSync(candidate, fs.constants.F_OK);
    return true;
  } catch {
    return false;
  }
}

function looksLikeWorkspace(dir: string): boolean {
  for (const marker of WORKSPACE_MARKERS) {
    if (isExistingPath(path.join(dir, marker))) return true;
  }
  return false;
}

function walkUpForWorkspace(start: string): string | null {
  let current = path.resolve(start);
  for (let depth = 0; depth < MAX_UPWARD_DEPTH; depth += 1) {
    if (looksLikeWorkspace(current)) return current;
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return null;
}

/**
 * Resolve the absolute OS path to the active Vibonitor workspace root. The
 * returned value is platform-native — callers that need a POSIX projection
 * for the renderer should pass it through `toPosixPath()` from
 * `./path-guard.ts`.
 */
export function resolveWorkspaceRoot(): string {
  const envRoot = process.env.VIBONITOR_WORKSPACE_ROOT?.trim();
  if (envRoot) {
    const resolved = path.resolve(envRoot);
    if (isExistingPath(resolved)) return resolved;
    // If the env var points somewhere that does not exist we still honour the
    // override rather than silently falling back: the path guard will surface
    // a readable error on first use instead of the user hunting for a bad env.
    return resolved;
  }

  const found = walkUpForWorkspace(process.cwd());
  if (found) return found;

  // `app` is unavailable if this module is imported before Electron has
  // booted (e.g. unit tests). Guard so those call sites still work.
  try {
    if (app && typeof app.getPath === "function") {
      return app.getPath("userData");
    }
  } catch {
    // fallthrough
  }
  return process.cwd();
}

/** Convenience: log the resolution decision once on main-process startup. */
export function describeWorkspaceRoot(root: string): string {
  const marker = WORKSPACE_MARKERS.find((m) =>
    isExistingPath(path.join(root, m))
  );
  if (marker) return `${root} (detected via ${marker})`;
  if (process.env.VIBONITOR_WORKSPACE_ROOT) {
    return `${root} (VIBONITOR_WORKSPACE_ROOT override)`;
  }
  return `${root} (fallback — no workspace marker found)`;
}

/**
 * Terminal session persistence + rehydration helpers.
 *
 * Durability contract (AC 5):
 *   - On create:   insert a `terminal_sessions` row and persist metadata.
 *   - On write:    the PTY keeps the scrollback in memory (see the session
 *                  manager's own circular buffer). We do NOT fsync on every
 *                  byte — that would kill throughput.
 *   - On close:    snapshot the xterm-addon-serialize blob + the recorded
 *                  command history to SQLite and to
 *                  `.vibomonitor/.sessions/<id>/scrollback.raw` +
 *                  `history.json`.
 *   - On boot:     `ensureTerminalHydration()` reads all rows with
 *                  status in ("active", "suspended") and tags them so the
 *                  next API call treats them as "restorable" (the PTY
 *                  process itself does NOT survive a restart — we respawn
 *                  fresh at the stored cwd; the scrollback is replayed
 *                  when xterm asks for its initial snapshot).
 *
 * A `globalThis`-backed flag makes the hydrate call idempotent across
 * Next.js hot reloads in dev.
 */

import * as fs from "node:fs/promises";
import * as path from "node:path";

import { getRepositoryRegistry } from "../../../../../lib/db/registry";
import { getTerminalSessionManager } from "@vibonitor/runtime/node/terminal-session-manager";

const GLOBAL_KEY = "__vibonitor_terminal_hydrated__";

export function getSessionStorageRoot(): string {
  return path.resolve(
    process.cwd(),
    "..",
    "..",
    ".vibomonitor",
    ".sessions"
  );
}

export function sessionDir(sessionId: string): string {
  return path.join(getSessionStorageRoot(), sessionId);
}

export async function ensureSessionDir(sessionId: string): Promise<string> {
  const dir = sessionDir(sessionId);
  await fs.mkdir(dir, { recursive: true });
  return dir;
}

export async function persistSessionScrollback(
  sessionId: string,
  scrollback: string
): Promise<void> {
  const dir = await ensureSessionDir(sessionId);
  await fs.writeFile(
    path.join(dir, "scrollback.raw"),
    scrollback,
    "utf8"
  );
}

export async function persistSessionHistory(
  sessionId: string,
  history: string[]
): Promise<void> {
  const dir = await ensureSessionDir(sessionId);
  const limited = history.slice(-500);
  await fs.writeFile(
    path.join(dir, "history.json"),
    JSON.stringify(limited, null, 2),
    "utf8"
  );
}

export async function readPersistedScrollback(
  sessionId: string
): Promise<string> {
  try {
    return await fs.readFile(
      path.join(sessionDir(sessionId), "scrollback.raw"),
      "utf8"
    );
  } catch {
    return "";
  }
}

export async function readPersistedHistory(
  sessionId: string
): Promise<string[]> {
  try {
    const raw = await fs.readFile(
      path.join(sessionDir(sessionId), "history.json"),
      "utf8"
    );
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as string[]) : [];
  } catch {
    return [];
  }
}

/**
 * Mark any previously-alive sessions as `suspended` so list views can
 * label them as "needs respawn". The actual PTY is not respawned here —
 * the next explicit `create` from the UI does that, using the cwd we
 * have in SQLite.
 *
 * Safe to call from any API route on first hit; the global flag skips
 * subsequent runs.
 */
export async function ensureTerminalHydration(): Promise<void> {
  const g = globalThis as unknown as { [GLOBAL_KEY]?: boolean };
  if (g[GLOBAL_KEY]) return;
  g[GLOBAL_KEY] = true;
  try {
    const registry = await getRepositoryRegistry();
    const actives = [
      ...(await registry.terminalSessions.listByStatus("active")),
      ...(await registry.terminalSessions.listByStatus("running")),
    ];
    const manager = getTerminalSessionManager();
    for (const row of actives) {
      // Skip sessions the in-memory pool already knows about (dev hot reload).
      if (manager.get(row.id)) continue;
      await registry.terminalSessions.update(row.id, {
        status: "suspended",
        pid: null,
      });
    }
  } catch {
    // First boot may predate the DB — re-hydration is best-effort.
  }
}

/**
 * Lazy per-process repository registry for apps/web route handlers.
 *
 * Next.js route handlers run in an isolated Node.js runtime per
 * serverless function. We keep a module-scoped cache so the SQLite
 * handle is opened exactly once per runtime and shared across hot
 * reloads in dev — `openConnection()` is idempotent but skipping the
 * pragma round-trip on every request saves ~10ms in dev.
 *
 * All registry access is async because the underlying loader does a
 * dynamic `import("better-sqlite3")`. The first call therefore pays a
 * one-time cost; subsequent calls resolve synchronously.
 */

import path from "node:path";
import {
  createRepositoryRegistry,
  getDbHandle,
  runMigrationsOnStartup,
  type RepositoryRegistry,
} from "@vibonitor/db";

let cached: Promise<RepositoryRegistry> | null = null;

function resolveDbPath(): string {
  if (process.env.VIBO_DB_PATH) return process.env.VIBO_DB_PATH;
  // Default: .vibomonitor/vibonitor.db at the monorepo root. apps/web
  // runs its Next.js process from the apps/web directory so we climb
  // two levels to reach the monorepo root.
  return path.resolve(process.cwd(), "..", "..", ".vibomonitor", "vibonitor.db");
}

export async function getRepositoryRegistry(): Promise<RepositoryRegistry> {
  if (cached) return cached;
  cached = (async () => {
    // Use the singleton DB handle so every route handler on this
    // runtime shares one WAL-backed connection.
    const handle = await getDbHandle({ path: resolveDbPath() });
    // Bring the schema up to the latest migration. `runMigrationsOnStartup`
    // is a no-op when there's nothing to apply; after the first boot it
    // costs a single metadata read.
    await runMigrationsOnStartup({ handle });
    return createRepositoryRegistry(handle.driver);
  })().catch((err) => {
    cached = null;
    throw err;
  });
  return cached;
}

/**
 * Startup helper that keeps schema migrations off the app bootstrap path.
 *
 * Desktop and CLI entry points want one idempotent call that opens (or
 * reuses) a connection, applies pending migrations, and reports what
 * happened. This file composes the existing connection and migrator
 * APIs without changing their behavior, so callers can opt into a
 * startup hook while the hand-curated registry remains the default.
 */

import { performance } from "node:perf_hooks";

import {
  getDbHandle,
  openConnection,
  resolveDbPath,
  type ConnectionLoader,
  type DbHandle,
  type PragmaValue,
} from "./connection";
import { migrations as defaultMigrations } from "./migrations";
import { migrateUp, migrationStatus, type Migration } from "./migrator";

export interface RunMigrationsOnStartupOptions {
  /** Override the default DB path. Forwarded to openConnection / getDbHandle. */
  dbPath?: string;
  /** Forwarded to openConnection / getDbHandle. */
  pragmas?: Record<string, PragmaValue>;
  /** Pluggable connection loader (used by tests). */
  loader?: ConnectionLoader;
  /** Migrations to apply. Defaults to the built-in hand-curated registry. */
  migrations?: readonly Migration[];
  /** Use a pre-opened handle instead of opening one. The handle is NOT closed by this function. */
  handle?: DbHandle;
  /** When true, use the singleton cache (getDbHandle); otherwise open a fresh connection. Default: true. */
  singleton?: boolean;
  /** Optional logger — both applied-message stream and summary line go here. */
  logger?: (message: string) => void;
  /** Upper-bound id passed to migrateUp. */
  to?: number;
}

export interface StartupMigrationResult {
  dbPath: string;
  appliedIds: number[];
  totalRegistered: number;
  totalApplied: number;
  pendingIds: number[];
  durationMs: number;
}

function resolveResultPath(
  dbPath: string | undefined,
  handle: DbHandle | undefined
): string {
  if (dbPath !== undefined) return resolveDbPath(dbPath);
  if (handle) return handle.path;
  return resolveDbPath();
}

export async function runMigrationsOnStartup(
  options: RunMigrationsOnStartupOptions = {}
): Promise<StartupMigrationResult> {
  const registry = options.migrations ?? defaultMigrations;
  const startedAt = performance.now();
  let handle = options.handle;
  let shouldCloseHandle = false;

  if (!handle) {
    if (options.singleton !== false) {
      handle = await getDbHandle({
        path: options.dbPath,
        pragmas: options.pragmas,
        loader: options.loader,
      });
    } else {
      handle = await openConnection({
        path: options.dbPath,
        pragmas: options.pragmas,
        loader: options.loader,
      });
      shouldCloseHandle = true;
    }
  }

  try {
    const applied = await migrateUp({
      driver: handle.driver,
      migrations: registry,
      to: options.to,
      logger: options.logger,
    });
    const status = await migrationStatus({
      driver: handle.driver,
      migrations: registry,
    });
    const durationMs = performance.now() - startedAt;
    const totalApplied = status.filter((row) => row.applied).length;
    const pendingIds = status
      .filter((row) => !row.applied)
      .map((row) => row.id);

    options.logger?.(
      `[vibonitor/db] applied ${applied.length} migration(s) in ` +
        `${Math.round(durationMs)}ms (total ${totalApplied}; pending ` +
        `${pendingIds.length})`
    );

    return {
      dbPath: resolveResultPath(options.dbPath, handle),
      appliedIds: applied.map((migration) => migration.id),
      totalRegistered: registry.length,
      totalApplied,
      pendingIds,
      durationMs,
    };
  } finally {
    if (shouldCloseHandle) {
      await handle.close();
    }
  }
}

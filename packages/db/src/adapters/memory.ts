/**
 * Minimal in-memory driver used to exercise the migration runner in
 * unit tests and to scaffold development environments before the real
 * SQLite runtime is available.
 *
 * The adapter is **not** a general-purpose SQL engine. It only knows
 * the narrow set of queries the migrator itself issues against
 * `schema_migrations`; every other statement (CREATE TABLE, INSERT,
 * etc. from user migrations) is recorded in `executedSql` for later
 * inspection but has no functional effect.
 *
 * For production use, swap in `createBetterSqlite3Driver` (desktop)
 * or the web adapter added in a subsequent sub-AC.
 */

import type { SqlDriver, SqlRunResult } from "../driver";
import type { AppliedMigrationRow } from "../schema-migrations";
import { SCHEMA_MIGRATIONS_TABLE } from "../schema-migrations";

export interface MemoryDriverEvent {
  kind: "exec" | "run" | "all" | "get";
  sql: string;
  params?: readonly unknown[];
}

export interface MemoryDriver extends SqlDriver {
  /** Every statement the driver has seen, in chronological order. */
  readonly executedSql: ReadonlyArray<MemoryDriverEvent>;
  /** Current contents of the simulated `schema_migrations` table. */
  readonly appliedMigrations: ReadonlyArray<AppliedMigrationRow>;
}

function matchesMigrationsTable(sql: string): boolean {
  return new RegExp(`\\b${SCHEMA_MIGRATIONS_TABLE}\\b`, "i").test(sql);
}

export function createMemoryDriver(): MemoryDriver {
  const applied = new Map<number, AppliedMigrationRow>();
  const log: MemoryDriverEvent[] = [];

  const driver: MemoryDriver = {
    executedSql: log as ReadonlyArray<MemoryDriverEvent>,
    get appliedMigrations() {
      return Array.from(applied.values()).sort((a, b) => a.id - b.id);
    },
    async exec(sql: string) {
      log.push({ kind: "exec", sql });
    },
    async run(
      sql: string,
      params: readonly unknown[] = []
    ): Promise<SqlRunResult> {
      log.push({ kind: "run", sql, params });
      if (matchesMigrationsTable(sql)) {
        const normalized = sql.trim().toUpperCase();
        if (normalized.startsWith("INSERT")) {
          const [id, name, applied_at] = params as [number, string, string];
          applied.set(id, { id, name, applied_at });
          return { changes: 1 };
        }
        if (normalized.startsWith("DELETE")) {
          const [id] = params as [number];
          const existed = applied.delete(id);
          return { changes: existed ? 1 : 0 };
        }
      }
      return { changes: 0 };
    },
    async all<T = Record<string, unknown>>(
      sql: string,
      params: readonly unknown[] = []
    ): Promise<T[]> {
      log.push({ kind: "all", sql, params });
      if (matchesMigrationsTable(sql) && /SELECT/i.test(sql)) {
        return Array.from(applied.values()).sort(
          (a, b) => a.id - b.id
        ) as unknown as T[];
      }
      return [] as T[];
    },
    async get<T = Record<string, unknown>>(
      sql: string,
      params: readonly unknown[] = []
    ): Promise<T | undefined> {
      const rows = await driver.all<T>(sql, params);
      return rows[0];
    },
    async transaction<T>(fn: () => Promise<T>): Promise<T> {
      // Snapshot-based rollback: good enough for unit tests, since the
      // memory driver does not honour user DDL anyway.
      const snapshot = new Map(applied);
      try {
        return await fn();
      } catch (error) {
        applied.clear();
        for (const [key, value] of snapshot) applied.set(key, value);
        throw error;
      }
    },
  };

  return driver;
}

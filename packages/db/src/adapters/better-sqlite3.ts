/**
 * Adapter that binds the migration runner to a `better-sqlite3`
 * database instance. We type the database structurally instead of
 * importing the package so the file compiles without `better-sqlite3`
 * installed — the dependency is introduced later when the desktop
 * runtime lands.
 */

import type { SqlDriver, SqlRunResult } from "../driver";

/** Minimal structural view of the `better-sqlite3` Database we rely on. */
export interface BetterSqlite3Database {
  exec(source: string): unknown;
  prepare(source: string): BetterSqlite3Statement;
  close(): void;
}

export interface BetterSqlite3Statement {
  run(...params: unknown[]): {
    changes: number;
    lastInsertRowid: number | bigint;
  };
  all(...params: unknown[]): unknown[];
  get(...params: unknown[]): unknown;
}

/**
 * Wrap a `better-sqlite3` database in an async `SqlDriver`.
 *
 * `better-sqlite3` is a synchronous library, so transactions are
 * implemented manually with `BEGIN` / `COMMIT` / `ROLLBACK` rather
 * than the library's `db.transaction(fn)` helper — that helper
 * cannot await promises and would silently swallow async work in
 * migration bodies.
 */
export function createBetterSqlite3Driver(
  db: BetterSqlite3Database
): SqlDriver {
  return {
    async exec(sql) {
      db.exec(sql);
    },
    async run(sql, params = []): Promise<SqlRunResult> {
      const statement = db.prepare(sql);
      const result = statement.run(...params);
      return {
        changes: result.changes,
        lastInsertRowid: result.lastInsertRowid,
      };
    },
    async all<T = Record<string, unknown>>(
      sql: string,
      params: readonly unknown[] = []
    ) {
      const statement = db.prepare(sql);
      return statement.all(...params) as T[];
    },
    async get<T = Record<string, unknown>>(
      sql: string,
      params: readonly unknown[] = []
    ) {
      const statement = db.prepare(sql);
      return statement.get(...params) as T | undefined;
    },
    async transaction<T>(fn: () => Promise<T>): Promise<T> {
      db.exec("BEGIN");
      try {
        const result = await fn();
        db.exec("COMMIT");
        return result;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    async close() {
      db.close();
    },
  };
}

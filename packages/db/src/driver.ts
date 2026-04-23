/**
 * Driver-agnostic SQL interface.
 *
 * The Vibonitor data layer targets both web (Next.js 15) and desktop
 * (Electron / Tauri) runtimes with feature parity. To keep the
 * migration runner portable, every SQL engine is accessed through
 * this minimal interface. Concrete implementations live under
 * `src/adapters/*`.
 *
 * All methods are async; synchronous drivers such as `better-sqlite3`
 * wrap their results in resolved promises so the runner never blocks
 * on driver-specific call conventions.
 */

export interface SqlRunResult {
  /** Number of rows affected by the most recent statement. */
  changes: number;
  /** Primary key of the last inserted row, when the driver reports one. */
  lastInsertRowid?: number | bigint;
}

export interface SqlDriver {
  /**
   * Execute one or more statements without returning rows. Used for
   * DDL (`CREATE TABLE`, `DROP TABLE`, ...) and multi-statement
   * scripts.
   */
  exec(sql: string): Promise<void>;

  /**
   * Execute a single parameterized statement and return row-count
   * metadata. Intended for `INSERT` / `UPDATE` / `DELETE`.
   */
  run(sql: string, params?: readonly unknown[]): Promise<SqlRunResult>;

  /** Return every row produced by the statement. */
  all<T = Record<string, unknown>>(
    sql: string,
    params?: readonly unknown[]
  ): Promise<T[]>;

  /** Return the first row, or `undefined` when there are no results. */
  get<T = Record<string, unknown>>(
    sql: string,
    params?: readonly unknown[]
  ): Promise<T | undefined>;

  /**
   * Execute `fn` inside an atomic transaction. Drivers must roll back
   * if `fn` throws and commit otherwise.
   */
  transaction<T>(fn: () => Promise<T>): Promise<T>;

  /** Release the underlying connection, if the driver owns one. */
  close?(): Promise<void>;
}

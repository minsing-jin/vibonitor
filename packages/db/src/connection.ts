/**
 * SQLite connection module — opens a better-sqlite3 database with the
 * pragmas the Vibonitor data layer depends on (WAL, foreign keys) and
 * exposes a singleton/handle accessor so the rest of the app does not
 * re-open the file on every call.
 *
 * Why this matters for the MVP:
 *   - Vibonitor's SSOT lives in `.vibomonitor/*.{md,yml,json}`; SQLite
 *     is the per-workspace *index* + cache. The desktop runtime holds
 *     exactly one DB per workspace and shares it across IPC handlers.
 *   - WAL is required: the renderer (via IPC), the Electron main, and
 *     the vibo CLI can read concurrently. The default rollback journal
 *     serialises every reader behind the writer — unacceptable for a
 *     responsive sidebar + kanban + terminal UI.
 *   - `PRAGMA foreign_keys` is OFF by default in SQLite. Our schema
 *     migrations rely on `REFERENCES … ON DELETE CASCADE`; they only
 *     enforce anything when foreign keys are explicitly enabled per
 *     connection.
 *
 * The `better-sqlite3` binding is loaded via an indirect dynamic
 * import so this package compiles without the native module installed
 * (the CLI does the same trick). Tests and environments without
 * better-sqlite3 can inject a synthetic loader via
 * `OpenConnectionOptions.loader`.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import * as process from "node:process";

import type { SqlDriver } from "./driver";
import {
  createBetterSqlite3Driver,
  type BetterSqlite3Database,
} from "./adapters/better-sqlite3";

export type PragmaValue = string | number;

export type ConnectionLogger = (message: string) => void;

/** Options accepted by the backing better-sqlite3 constructor. */
export interface LoaderOptions {
  readonly?: boolean;
  fileMustExist?: boolean;
  timeout?: number;
}

export type ConnectionLoader = (
  file: string,
  options: LoaderOptions
) => BetterSqlite3Database | Promise<BetterSqlite3Database>;

export interface OpenConnectionOptions {
  /** File path; falls back to `VIBO_DB_PATH` env and then `DEFAULT_DB_PATH`. */
  path?: string;
  readonly?: boolean;
  fileMustExist?: boolean;
  /** Busy timeout in ms — passed into the better-sqlite3 constructor. */
  timeoutMs?: number;
  /** Pragmas merged on top of `DEFAULT_PRAGMAS`. */
  pragmas?: Record<string, PragmaValue>;
  /**
   * Injection seam for tests. Defaults to a dynamic `better-sqlite3`
   * import; returning a synchronous value is fine because callers
   * `await` the loader result.
   */
  loader?: ConnectionLoader;
  /** Optional diagnostic logger — receives pragma warnings. */
  logger?: ConnectionLogger;
}

export interface DbHandle {
  /** Resolved absolute path (or `":memory:"` / `file:…`). */
  readonly path: string;
  /** Pragma values actually in effect after the `applyPragmas` pass. */
  readonly pragmas: Readonly<Record<string, PragmaValue>>;
  /** Async SqlDriver wired around the native DB — migrator consumers. */
  readonly driver: SqlDriver;
  /** Raw better-sqlite3 instance — escape hatch for advanced callers. */
  readonly db: BetterSqlite3Database;
  /** Whether this handle has been closed (cache eviction or explicit close). */
  readonly closed: boolean;
  /** Dispose and remove from the singleton cache. Idempotent. */
  close(): Promise<void>;
}

/** Default pragmas applied to every connection in order. */
export const DEFAULT_PRAGMAS: Readonly<Record<string, PragmaValue>> =
  Object.freeze({
    // WAL = concurrent readers + single writer. Required for the UI.
    journal_mode: "WAL",
    // SQLite defaults to OFF — our migrations assume ON.
    foreign_keys: "ON",
    // Paired with WAL — good durability/perf trade-off for a local index.
    synchronous: "NORMAL",
    // Block instead of erroring when another process is mid-write.
    busy_timeout: 5000,
  });

/** Default path relative to the current working directory. */
export const DEFAULT_DB_PATH = ".vibomonitor/vibonitor.db";

/**
 * Resolve a user-facing path to the absolute form we cache under.
 * `":memory:"` and `file:` URIs are passed through untouched so
 * better-sqlite3 can interpret them natively.
 */
export function resolveDbPath(input?: string): string {
  const raw = input ?? process.env.VIBO_DB_PATH ?? DEFAULT_DB_PATH;
  if (raw === ":memory:" || raw.startsWith("file:")) return raw;
  return path.isAbsolute(raw) ? raw : path.resolve(process.cwd(), raw);
}

/**
 * Ensure the parent directory for a file-backed database exists so the
 * native binding does not fail with ENOENT when the `.vibomonitor`
 * folder has not been materialised yet. No-op for `:memory:` / URIs.
 */
function ensureParentDir(file: string): void {
  if (file === ":memory:" || file.startsWith("file:")) return;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
  } catch {
    // If we cannot create the dir we surface the real failure when
    // the native binding itself tries to open the file.
  }
}

function formatPragmaValue(value: PragmaValue): string {
  if (typeof value === "number") return String(value);
  return value;
}

function extractPragmaRow(row: unknown): PragmaValue | undefined {
  if (!row || typeof row !== "object") return undefined;
  const values = Object.values(row as Record<string, unknown>);
  if (values.length === 0) return undefined;
  const first = values[0];
  if (typeof first === "string" || typeof first === "number") return first;
  if (typeof first === "bigint") return Number(first);
  return undefined;
}

/**
 * Apply each pragma, then read it back so the caller can observe the
 * value SQLite actually settled on (journal_mode can downgrade from
 * WAL to memory on in-memory DBs, etc).
 */
function applyPragmas(
  db: BetterSqlite3Database,
  requested: Record<string, PragmaValue>,
  logger?: ConnectionLogger
): Record<string, PragmaValue> {
  const applied: Record<string, PragmaValue> = {};
  for (const [key, value] of Object.entries(requested)) {
    const formatted = formatPragmaValue(value);
    try {
      db.exec(`PRAGMA ${key} = ${formatted}`);
    } catch (error) {
      logger?.(
        `[vibonitor/db] failed to set PRAGMA ${key}=${formatted}: ${
          error instanceof Error ? error.message : String(error)
        }`
      );
      applied[key] = value;
      continue;
    }
    try {
      const row = db.prepare(`PRAGMA ${key}`).get();
      const readBack = extractPragmaRow(row);
      applied[key] = readBack ?? value;
    } catch {
      // Some pragmas do not return a row on read-back; record request.
      applied[key] = value;
    }
  }
  return applied;
}

let cachedLoader: ConnectionLoader | null = null;

async function defaultLoader(
  file: string,
  opts: LoaderOptions
): Promise<BetterSqlite3Database> {
  if (cachedLoader) return cachedLoader(file, opts) as Promise<BetterSqlite3Database>;
  type BetterSqliteCtor = new (
    file: string,
    options?: LoaderOptions
  ) => BetterSqlite3Database;
  // Indirect specifier so tsc + Next.js's webpack pass leave the native
  // package alone at build time. Building the module id at runtime from
  // array join keeps webpack's static parser from following the import
  // into better-sqlite3's native `.node` binary; we then go through
  // Node's real `require` (grabbed via `eval("require")`) so it resolves
  // against `apps/web/node_modules/better-sqlite3` at runtime.
  const specifier = ["better", "sqlite3"].join("-");
  let Database: BetterSqliteCtor;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const nodeRequire = eval("require") as NodeRequire;
    const mod = nodeRequire(specifier) as unknown as {
      default?: BetterSqliteCtor;
    } & BetterSqliteCtor;
    Database = mod.default ?? (mod as unknown as BetterSqliteCtor);
  } catch (error) {
    throw new Error(
      `@vibonitor/db: opening a SQLite connection requires the 'better-sqlite3' package to be installed, or an OpenConnectionOptions.loader override.\n${
        error instanceof Error ? error.message : String(error)
      }`
    );
  }
  cachedLoader = (f, o) => new Database(f, o);
  return cachedLoader(file, opts) as Promise<BetterSqlite3Database>;
}

const handleCache = new Map<string, DbHandle>();

/**
 * Open a SQLite connection and apply Vibonitor's baseline pragmas.
 *
 * This always returns a *fresh* handle; if you want the workspace
 * singleton, use {@link getDbHandle} instead. Callers that take their
 * own handle are responsible for closing it — otherwise the native
 * file lock stays held for the lifetime of the process.
 */
export async function openConnection(
  options: OpenConnectionOptions = {}
): Promise<DbHandle> {
  const resolvedPath = resolveDbPath(options.path);
  const pragmas = { ...DEFAULT_PRAGMAS, ...(options.pragmas ?? {}) };

  ensureParentDir(resolvedPath);

  const loader = options.loader ?? defaultLoader;
  const loaderOptions: LoaderOptions = {};
  if (options.readonly !== undefined) loaderOptions.readonly = options.readonly;
  if (options.fileMustExist !== undefined) loaderOptions.fileMustExist = options.fileMustExist;
  if (options.timeoutMs !== undefined) loaderOptions.timeout = options.timeoutMs;
  const db = await loader(resolvedPath, loaderOptions);

  const appliedPragmas = applyPragmas(db, pragmas, options.logger);
  const driver = createBetterSqlite3Driver(db);

  let closed = false;
  const handle: DbHandle = {
    path: resolvedPath,
    pragmas: Object.freeze({ ...appliedPragmas }),
    driver,
    db,
    get closed() {
      return closed;
    },
    async close() {
      if (closed) return;
      closed = true;
      // Drop from the singleton cache *before* closing so a concurrent
      // getDbHandle() call cannot observe a handle mid-teardown.
      if (handleCache.get(resolvedPath) === handle) {
        handleCache.delete(resolvedPath);
      }
      try {
        if (driver.close) {
          await driver.close();
        } else {
          db.close();
        }
      } catch (error) {
        options.logger?.(
          `[vibonitor/db] error while closing ${resolvedPath}: ${
            error instanceof Error ? error.message : String(error)
          }`
        );
      }
    },
  };

  return handle;
}

/**
 * Return the cached singleton handle for `options.path`, opening one
 * lazily on first access. Re-using the same path returns the same
 * handle so the migrator, the IPC layer, and the CLI all share one
 * connection per workspace DB.
 *
 * The cache is keyed by the *resolved* absolute path so callers that
 * pass equivalent relative paths still share a handle.
 *
 * `getDb` is the canonical Sub-AC 1 accessor; `getDbHandle` is kept as
 * an alias so earlier call sites (startup, seed script, registry) keep
 * compiling without churn.
 */
export async function getDb(
  options: OpenConnectionOptions = {}
): Promise<DbHandle> {
  const key = resolveDbPath(options.path);
  const existing = handleCache.get(key);
  if (existing && !existing.closed) return existing;
  const handle = await openConnection({ ...options, path: key });
  handleCache.set(key, handle);
  return handle;
}

/** @deprecated use {@link getDb}. Preserved for existing call sites. */
export const getDbHandle = getDb;

/**
 * Close a cached handle and drop it from the singleton cache. Passing
 * no argument closes every cached handle (used at app shutdown and in
 * tests to reset state between runs).
 */
export async function closeDbHandle(file?: string): Promise<void> {
  if (file !== undefined) {
    const key = resolveDbPath(file);
    const handle = handleCache.get(key);
    if (!handle) return;
    await handle.close();
    return;
  }
  const pending = Array.from(handleCache.values());
  handleCache.clear();
  for (const handle of pending) {
    try {
      await handle.close();
    } catch {
      // best-effort during shutdown
    }
  }
}

/**
 * Peek at the cached handle without opening one. Intended for
 * diagnostics and tests — prefer {@link getDbHandle} in app code.
 */
export function peekDbHandle(file?: string): DbHandle | undefined {
  return handleCache.get(resolveDbPath(file));
}

/**
 * Test-only helper: drop every cached handle without calling close().
 * Useful when tests inject synthetic DBs whose `close()` throws, or
 * when we want to replace the cache between test cases without
 * cascading side effects.
 */
export function __resetConnectionCacheForTests(): void {
  handleCache.clear();
  cachedLoader = null;
}

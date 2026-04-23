import type { SqlDriver } from "../driver";
import { appendListOptions, definedEntries, requireRow } from "./_shared";
import type {
  AppMeta,
  AppMetaInsertInput,
  AppMetaRow,
  AppMetaUpdateInput,
  RepositoryClock,
  RepositoryListOptions,
} from "./types";

export interface AppMetaRepository {
  /** Shared SQL driver used by every method on this repository. */
  readonly driver: SqlDriver;

  /**
   * Insert a new `app_meta` row.
   *
   * This is a plain insert, not an upsert. Use `set()` when callers
   * want `INSERT .. ON CONFLICT(key) DO UPDATE`.
   */
  insert(input: AppMetaInsertInput): Promise<AppMeta>;

  /** Fetch one row by primary key. */
  findByKey(key: string): Promise<AppMeta | undefined>;

  /** Alias for `findByKey`; mirrors key/value-store terminology. */
  get(key: string): Promise<AppMeta | undefined>;

  /** List rows in ascending key order. */
  list(options?: RepositoryListOptions): Promise<AppMeta[]>;

  /** Alias for `list`; included for API clarity at call sites. */
  listAll(options?: RepositoryListOptions): Promise<AppMeta[]>;

  /**
   * Apply a partial patch to one row.
   *
   * When the patch is non-empty and `updated_at` is omitted, the
   * repository stamps it with `options.now()`.
   */
  update(key: string, patch: AppMetaUpdateInput): Promise<AppMeta | undefined>;

  /**
   * Upsert a key/value pair.
   *
   * Equivalent to `INSERT .. ON CONFLICT(key) DO UPDATE SET value,
   * updated_at`.
   */
  set(key: string, value: string, updatedAt?: string): Promise<AppMetaRow>;

  /** Delete one row by key. Returns `true` when a row was removed. */
  delete(key: string): Promise<boolean>;
}

export interface CreateAppMetaRepositoryOptions {
  /** Clock used for default `updated_at` values. */
  now: RepositoryClock;
}

/**
 * Create a typed repository over the `app_meta` table.
 *
 * The table is intentionally tiny, so the API reads like a focused
 * key/value store while still exposing the shared CRUD surface used by
 * the other repositories.
 */
export function createAppMetaRepository(
  driver: SqlDriver,
  options: CreateAppMetaRepositoryOptions
): AppMetaRepository {
  async function findByKey(key: string): Promise<AppMeta | undefined> {
    return driver.get<AppMetaRow>(`SELECT * FROM app_meta WHERE key = ?`, [key]);
  }

  async function list(optionsArg?: RepositoryListOptions): Promise<AppMeta[]> {
    return driver.all<AppMetaRow>(
      appendListOptions(`SELECT * FROM app_meta ORDER BY key ASC`, optionsArg)
    );
  }

  async function insert(input: AppMetaInsertInput): Promise<AppMeta> {
    const row: AppMetaRow = {
      key: input.key,
      value: input.value,
      updated_at: input.updated_at ?? options.now(),
    };

    await driver.run(
      `INSERT INTO app_meta (key, value, updated_at) VALUES (?, ?, ?)`,
      [row.key, row.value, row.updated_at]
    );

    return requireRow(
      await findByKey(row.key),
      `Inserted app_meta row "${row.key}" was not found.`
    );
  }

  async function update(
    key: string,
    patch: AppMetaUpdateInput
  ): Promise<AppMeta | undefined> {
    const inputEntries = definedEntries(patch);
    if (inputEntries.length === 0) {
      return findByKey(key);
    }

    const normalizedPatch: AppMetaUpdateInput = {
      ...patch,
      updated_at: patch.updated_at ?? options.now(),
    };
    const entries = definedEntries(normalizedPatch);
    const assignments = entries.map(([column]) => `${String(column)} = ?`);
    const params = entries.map(([, value]) => value);
    params.push(key);

    await driver.run(
      `UPDATE app_meta SET ${assignments.join(", ")} WHERE key = ?`,
      params
    );

    return findByKey(key);
  }

  async function set(
    key: string,
    value: string,
    updatedAt?: string
  ): Promise<AppMetaRow> {
    const row: AppMetaRow = {
      key,
      value,
      updated_at: updatedAt ?? options.now(),
    };

    await driver.run(
      `INSERT INTO app_meta (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      [row.key, row.value, row.updated_at]
    );

    return requireRow(
      await findByKey(key),
      `Upserted app_meta row "${key}" was not found.`
    );
  }

  async function remove(key: string): Promise<boolean> {
    const result = await driver.run(`DELETE FROM app_meta WHERE key = ?`, [key]);
    return result.changes > 0;
  }

  return {
    get driver() {
      return driver;
    },
    insert,
    findByKey,
    get: findByKey,
    list,
    listAll: list,
    update,
    set,
    delete: remove,
  };
}

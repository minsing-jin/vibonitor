/**
 * SQLite-backed cache for auto-aggregating daily notes.
 *
 * Architecture (per `CLAUDE.md`): daily notes live as markdown under
 * `.vibomonitor/today.md` (current day) and — once they roll over —
 * under dated snapshots. Those files are the single source of truth;
 * SQLite is an index/cache. This repository is the typed CRUD surface
 * UI surfaces (daily-note page, Cmd+K jump, sidebar badges) read from
 * when they need the body of a given day without paying for a
 * filesystem read on every render, and when they want to persist an
 * AI-produced briefing alongside the body.
 *
 * Storage strategy: the cache piggybacks on the existing `app_meta`
 * key/value table under keys of the form `daily_note:<YYYY-MM-DD>`.
 * The payload is JSON with the markdown body and an optional briefing
 * line, plus the date duplicated inside the payload so a dump recovered
 * out of context still self-identifies. Each write stamps
 * `updated_at` on the underlying row. The repository owns this key
 * namespace exclusively — callers MUST go through this surface rather
 * than reading `app_meta` directly so the encoding policy stays
 * consistent and so a future dedicated table can replace the backing
 * store without touching callers.
 *
 * Sync discipline: daily notes are local-only; they are not mirrored
 * to GitHub. The file-watcher bridge and the daily-note editor are
 * the only writers that should reach this repository.
 */

import type { SqlDriver } from "../driver";
import { requireRow } from "./_shared";
import type {
  DailyNoteEntry,
  DailyNoteInsertInput,
  DailyNoteUpdateInput,
  RepositoryClock,
  RepositoryListOptions,
} from "./types";

/** Prefix for every `app_meta` key owned by this repository. */
const DAILY_NOTE_KEY_PREFIX = "daily_note:";

/**
 * Build the canonical `app_meta` key for a date's daily-note cache.
 *
 * Centralised so reads and writes never disagree on the format, and
 * so the prefix can evolve in one place if a future table-backed
 * implementation lands.
 */
function dailyNoteKeyFor(date: string): string {
  return `${DAILY_NOTE_KEY_PREFIX}${date}`;
}

/**
 * Strip the `daily_note:` prefix back off an `app_meta` key. Returns
 * `undefined` for keys that do not belong to this repository so the
 * `list()` query can defend against stray rows.
 */
function dateFromKey(key: string): string | undefined {
  if (!key.startsWith(DAILY_NOTE_KEY_PREFIX)) return undefined;
  const date = key.slice(DAILY_NOTE_KEY_PREFIX.length);
  return date.length === 0 ? undefined : date;
}

export interface DailyNoteRepository {
  /** Shared SQL driver used by every method on this repository. */
  readonly driver: SqlDriver;

  /**
   * Insert a daily-note cache entry for one date.
   *
   * Throws when an entry already exists for the date. Use
   * {@link upsert} when callers want write-or-update semantics, which
   * is the common case for a SSOT-mirroring cache.
   */
  insert(input: DailyNoteInsertInput): Promise<DailyNoteEntry>;

  /**
   * Fetch the cached daily note for one date.
   *
   * Returns `undefined` when no entry has been written for the date
   * yet, or when the stored JSON is unrecoverable. The repository
   * deliberately drops malformed payloads on the floor so a corrupted
   * row never crashes the UI — the file SSOT is the recovery path.
   */
  findByDate(date: string): Promise<DailyNoteEntry | undefined>;

  /** Alias for {@link findByDate}; mirrors the `*Repository.findById` shape. */
  findById(date: string): Promise<DailyNoteEntry | undefined>;

  /**
   * List every cached daily-note entry, ordered by date **descending**
   * so the most recent day comes first.
   *
   * Useful for populating the Cmd+K recent-notes list and the daily-
   * note page history.
   */
  list(options?: RepositoryListOptions): Promise<DailyNoteEntry[]>;

  /**
   * Apply a partial patch to one entry.
   *
   * Returns the updated entry, or `undefined` when no entry exists
   * for the date and the patch contains no body/briefing to seed one
   * with. Passing `null` for `briefing` clears the existing value.
   */
  update(
    date: string,
    patch: DailyNoteUpdateInput
  ): Promise<DailyNoteEntry | undefined>;

  /**
   * Insert or replace the cache entry for one date.
   *
   * The common write path used by the file-watcher bridge and the
   * daily-note editor. Always returns the persisted entry.
   */
  upsert(input: DailyNoteInsertInput): Promise<DailyNoteEntry>;

  /**
   * Delete the cache entry for one date. Returns `true` when a row
   * was removed.
   */
  delete(date: string): Promise<boolean>;
}

export interface CreateDailyNoteRepositoryOptions {
  /** Clock used for default `updated_at` values. */
  now: RepositoryClock;
}

/** Internal row shape returned by the underlying `app_meta` table. */
interface AppMetaRowShape {
  key: string;
  value: string;
  updated_at: string;
}

/** Create a typed repository over the daily-note cache. */
export function createDailyNoteRepository(
  driver: SqlDriver,
  options: CreateDailyNoteRepositoryOptions
): DailyNoteRepository {
  async function findByDate(date: string): Promise<DailyNoteEntry | undefined> {
    const row = await driver.get<AppMetaRowShape>(
      `SELECT * FROM app_meta WHERE key = ?`,
      [dailyNoteKeyFor(date)]
    );
    return row ? decodeRow(row) : undefined;
  }

  async function list(
    optionsArg?: RepositoryListOptions
  ): Promise<DailyNoteEntry[]> {
    // The repository owns the `daily_note:` namespace exclusively, so a
    // prefix-LIKE filter combined with the existing `app_meta` PK index
    // is the natural projection. `list()` intentionally runs pagination
    // *after* dropping malformed rows so a corrupt entry cannot shift
    // the window and silently truncate good data.
    const rows = await driver.all<AppMetaRowShape>(
      `SELECT * FROM app_meta WHERE key LIKE ? ORDER BY key DESC`,
      [`${DAILY_NOTE_KEY_PREFIX}%`]
    );
    const decoded: DailyNoteEntry[] = [];
    for (const row of rows) {
      const entry = decodeRow(row);
      if (entry) decoded.push(entry);
    }
    const offset = optionsArg?.offset ?? 0;
    const limit = optionsArg?.limit;
    if (limit === undefined) {
      return decoded.slice(offset);
    }
    return decoded.slice(offset, offset + limit);
  }

  async function insert(
    input: DailyNoteInsertInput
  ): Promise<DailyNoteEntry> {
    const stamp = input.updated_at ?? options.now();
    const key = dailyNoteKeyFor(input.date);
    const payload = encodePayload(
      input.date,
      input.markdown ?? "",
      input.briefing ?? null
    );

    await driver.run(
      `INSERT INTO app_meta (key, value, updated_at) VALUES (?, ?, ?)`,
      [key, payload, stamp]
    );

    return requireRow(
      await findByDate(input.date),
      `Inserted daily_note cache entry "${input.date}" was not found.`
    );
  }

  async function update(
    date: string,
    patch: DailyNoteUpdateInput
  ): Promise<DailyNoteEntry | undefined> {
    const existing = await findByDate(date);
    if (!existing) {
      // No entry yet — only seed one when the caller supplied a body or
      // an explicit briefing. A pure timestamp patch against a missing
      // row would be a phantom write, so surface the miss instead.
      if (patch.markdown === undefined && patch.briefing === undefined) {
        return undefined;
      }
      return insert({
        date,
        markdown: patch.markdown,
        briefing: patch.briefing,
        updated_at: patch.updated_at,
      });
    }

    const nextMarkdown =
      patch.markdown !== undefined ? patch.markdown : existing.markdown;
    const nextBriefing =
      patch.briefing !== undefined ? patch.briefing : existing.briefing;
    const stamp = patch.updated_at ?? options.now();
    const payload = encodePayload(date, nextMarkdown, nextBriefing);

    await driver.run(
      `UPDATE app_meta SET value = ?, updated_at = ? WHERE key = ?`,
      [payload, stamp, dailyNoteKeyFor(date)]
    );

    return findByDate(date);
  }

  async function upsert(
    input: DailyNoteInsertInput
  ): Promise<DailyNoteEntry> {
    const stamp = input.updated_at ?? options.now();
    const key = dailyNoteKeyFor(input.date);
    const payload = encodePayload(
      input.date,
      input.markdown ?? "",
      input.briefing ?? null
    );

    await driver.run(
      `INSERT INTO app_meta (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      [key, payload, stamp]
    );

    return requireRow(
      await findByDate(input.date),
      `Upserted daily_note cache entry "${input.date}" was not found.`
    );
  }

  async function remove(date: string): Promise<boolean> {
    const result = await driver.run(`DELETE FROM app_meta WHERE key = ?`, [
      dailyNoteKeyFor(date),
    ]);
    return result.changes > 0;
  }

  return {
    get driver() {
      return driver;
    },
    insert,
    findByDate,
    findById: findByDate,
    list,
    update,
    upsert,
    delete: remove,
  };
}

/** Encode a daily-note payload for the `app_meta.value` column. */
function encodePayload(
  date: string,
  markdown: string,
  briefing: string | null
): string {
  // Persist the date alongside the payload so a row recovered out of
  // context (diagnostic dump, manual inspection) still knows which day
  // it belongs to. The lookup path doesn't need this duplication — the
  // key already encodes the date — so the extra field is integrity
  // belt-and-braces rather than a load-bearing field.
  return JSON.stringify({
    date,
    markdown,
    briefing,
  });
}

/**
 * Decode one `app_meta` row back into a {@link DailyNoteEntry}.
 *
 * Returns `undefined` for rows that do not belong to this repository
 * or whose payload cannot be parsed. Defensive on purpose — the file
 * SSOT is the recovery path, so a corrupt cache row should be dropped
 * rather than crashing the UI.
 */
function decodeRow(row: AppMetaRowShape): DailyNoteEntry | undefined {
  const dateFromKeyValue = dateFromKey(row.key);
  if (!dateFromKeyValue) return undefined;

  let parsed: unknown;
  try {
    parsed = JSON.parse(row.value);
  } catch {
    return undefined;
  }

  if (!isRecord(parsed)) return undefined;
  const markdown = typeof parsed.markdown === "string" ? parsed.markdown : "";
  const briefing =
    typeof parsed.briefing === "string" ? parsed.briefing : null;

  return {
    date: dateFromKeyValue,
    markdown,
    briefing,
    updated_at: row.updated_at,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

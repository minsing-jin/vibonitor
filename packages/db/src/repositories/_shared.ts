import type { RepositoryListOptions } from "./types";

const UNBOUNDED_LIMIT = Number.MAX_SAFE_INTEGER;

export function appendListOptions(
  sql: string,
  options: RepositoryListOptions = {}
): string {
  const limit = normalizeOptionalInteger(options.limit, "limit");
  const offset = normalizeOptionalInteger(options.offset, "offset");

  if (limit === undefined && offset === undefined) {
    return sql;
  }

  let nextSql = sql;
  if (limit !== undefined) {
    nextSql += ` LIMIT ${limit}`;
  } else {
    nextSql += ` LIMIT ${UNBOUNDED_LIMIT}`;
  }
  if (offset !== undefined) {
    nextSql += ` OFFSET ${offset}`;
  }
  return nextSql;
}

export function definedEntries<T extends object>(
  value: T
): Array<[keyof T, Exclude<T[keyof T], undefined>]> {
  const entries: Array<[keyof T, Exclude<T[keyof T], undefined>]> = [];

  for (const [key, entry] of Object.entries(value) as Array<
    [keyof T, T[keyof T]]
  >) {
    if (entry !== undefined) {
      entries.push([key, entry as Exclude<T[keyof T], undefined>]);
    }
  }

  return entries;
}

export function requireRow<T>(value: T | undefined, message: string): T {
  if (value === undefined) {
    throw new Error(message);
  }
  return value;
}

function normalizeOptionalInteger(
  value: number | undefined,
  label: string
): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`${label} must be a non-negative integer; received ${value}.`);
  }
  return value;
}

/**
 * Shared JSON encode / decode helpers for repository code.
 *
 * The SQLite schema stores array and object payloads as TEXT. These
 * helpers centralize the translation policy so every repository treats
 * malformed, empty, or legacy values the same way: decode failures
 * quietly fall back to an empty structure instead of throwing.
 */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Encode a string-array payload for storage in a TEXT column. */
export function encodeJsonArray(value?: readonly string[] | null): string {
  return JSON.stringify(value ?? []);
}

/**
 * Decode a JSON-backed string-array column.
 *
 * Invalid JSON, `NULL`, empty strings, and non-array payloads all
 * collapse to `[]` so repository reads remain defensive.
 */
export function decodeJsonArray(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.filter((entry): entry is string => typeof entry === "string");
  }
  if (typeof value !== "string" || value.trim() === "") {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((entry): entry is string => typeof entry === "string");
  } catch {
    return [];
  }
}

/** Encode a string-valued object payload for storage in a TEXT column. */
export function encodeJsonObject(
  value?: Readonly<Record<string, string>> | null
): string {
  return JSON.stringify(value ?? {});
}

/**
 * Decode a JSON-backed string-valued object column.
 *
 * Invalid JSON, `NULL`, empty strings, arrays, and non-string property
 * values all collapse to a sanitized empty object.
 */
export function decodeJsonObject(value: unknown): Record<string, string> {
  const source = readJsonObjectSource(value);
  if (!source) return {};

  const decoded: Record<string, string> = {};
  for (const [key, entry] of Object.entries(source)) {
    if (typeof entry === "string") {
      decoded[key] = entry;
    }
  }
  return decoded;
}

function readJsonObjectSource(value: unknown): Record<string, unknown> | null {
  if (isRecord(value)) return value;
  if (typeof value !== "string" || value.trim() === "") {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(value);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

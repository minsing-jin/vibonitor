/**
 * Parsers for each `.vibomonitor/*` metafile kind. Every parser takes the
 * raw UTF-8 file contents (or reads them itself for the main entry point)
 * and returns either a fully-typed payload or a structured `parseError`.
 * No parser throws — a corrupt file becomes a normal `parseError` event so
 * the watcher can keep running and downstream surfaces can render a
 * warning badge instead of the UI going blank.
 *
 * Rationale for defining Zod schemas inline rather than inside
 * `@vibonitor/core`:
 *   - The canonical TypeScript interfaces in `core/src/types/manifest.ts`
 *     already ship with matching fields; duplicating them here as Zod
 *     schemas lets us validate at the parse boundary without forcing core
 *     to take a Zod dependency surface it doesn't otherwise use.
 *   - The schemas are exported so tests (and the SQLite indexer, when it
 *     adopts them) can reuse the exact same validators the watcher uses.
 *     That keeps "valid on disk" and "valid in memory" in sync.
 */

import * as fs from "node:fs/promises";
import { load as yamlLoad } from "js-yaml";
import { z } from "zod";

import { ManifestSchema } from "@vibonitor/core/types/manifest";

import {
  extractSessionIdFromRelPath,
  extractSyncBaseEntityId,
} from "./classify";
import type {
  VibomonitorMetafileKind,
  VibomonitorMetafileParseError,
  VibomonitorMetafilePayload,
} from "./types";

export const ActionItemSchema = z.object({
  id: z.string().min(1),
  text: z.string(),
  done: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const ChallengeSchema = z.object({
  id: z.string().min(1),
  title: z.string(),
  description: z.string(),
  attempts: z.string(),
  status: z.enum(["open", "resolved"]),
  createdAt: z.string(),
  updatedAt: z.string(),
});

/**
 * Roadmap entries keep an open-ended shape — new fields show up as MVP
 * non-goals get refined (`rationale_for_deferral`, `likely_unblocks`,
 * `estimated_complexity`, `depends_on`, …). Validate only the two fields
 * every entry is guaranteed to have, then passthrough the rest so
 * downstream views can render newly-added fields without a schema bump.
 */
export const RoadmapEntrySchema = z
  .object({
    id: z.string().min(1),
    title: z.string().min(1),
  })
  .passthrough();

export const RoadmapFileSchema = z.object({
  version: z.number().default(1),
  entries: z.array(RoadmapEntrySchema).default([]),
});

/**
 * Accept either a bare array OR an object with an `items` field, because
 * both shapes exist in the wild: older metafiles were written as arrays,
 * newer ones wrap them so we have a place to add cross-cutting metadata
 * without a migration.
 */
const ActionItemsFileSchema = z.union([
  z.array(ActionItemSchema),
  z.object({ items: z.array(ActionItemSchema) }),
]);

const ChallengesFileSchema = z.union([
  z.array(ChallengeSchema),
  z.object({ items: z.array(ChallengeSchema) }),
]);

/** Inline YAML frontmatter — `---\n...\n---\n` at the start of the file. */
const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;

function splitFrontmatter(text: string): {
  frontmatter: Record<string, unknown> | null;
  markdown: string;
  parseError: VibomonitorMetafileParseError | null;
} {
  const match = text.match(FRONTMATTER_RE);
  if (!match) {
    return { frontmatter: null, markdown: text, parseError: null };
  }
  const rawHead = match[1] ?? "";
  const tail = text.slice(match[0].length);
  try {
    const loaded = yamlLoad(rawHead) as unknown;
    if (loaded == null) {
      return { frontmatter: {}, markdown: tail, parseError: null };
    }
    if (typeof loaded !== "object" || Array.isArray(loaded)) {
      // Frontmatter that isn't a mapping is legal YAML but semantically
      // unusable — surface it as a parse error rather than silently
      // coercing.
      return {
        frontmatter: null,
        markdown: tail,
        parseError: {
          message: "today.md frontmatter must be a YAML mapping",
          cause: loaded,
        },
      };
    }
    return {
      frontmatter: loaded as Record<string, unknown>,
      markdown: tail,
      parseError: null,
    };
  } catch (err) {
    return {
      frontmatter: null,
      markdown: tail,
      parseError: {
        message: err instanceof Error ? err.message : String(err),
        cause: err,
      },
    };
  }
}

function errorFromUnknown(err: unknown): VibomonitorMetafileParseError {
  return {
    message: err instanceof Error ? err.message : String(err),
    cause: err,
  };
}

/** Extract `YYYY-MM-DD` from a briefing basename; empty string on miss. */
export function extractBriefingDate(basename: string): string {
  const m = basename.match(/^(\d{4}-\d{2}-\d{2})\.md$/i);
  return m ? m[1] : "";
}

export interface ParseResult {
  payload: VibomonitorMetafilePayload | null;
  parseError: VibomonitorMetafileParseError | null;
}

/**
 * Main entry point. Reads the file and dispatches to the kind-specific
 * parser. Returns a structured result — never throws. The read is done
 * inside the main function (rather than inside each sub-parser) so a
 * classic "file vanished between emit and parse" race always surfaces the
 * same ENOENT error shape instead of each kind inventing its own.
 */
export async function parseMetafile(
  kind: VibomonitorMetafileKind,
  absPath: string,
  relPath: string,
  basename: string
): Promise<ParseResult> {
  let text: string;
  try {
    text = await fs.readFile(absPath, "utf8");
  } catch (err) {
    return { payload: null, parseError: errorFromUnknown(err) };
  }

  try {
    switch (kind) {
      case "manifest":
        return parseManifest(text);
      case "today":
        return parseToday(text);
      case "action_items":
        return parseActionItems(text);
      case "challenges":
        return parseChallenges(text);
      case "briefing":
        return parseBriefing(text, basename);
      case "roadmap":
        return parseRoadmap(text);
      case "sync_base":
        return parseSyncBase(text, basename);
      case "session":
        return parseSession(text, relPath);
      case "unknown":
      default:
        return {
          payload: { kind: "unknown", raw: text },
          parseError: null,
        };
    }
  } catch (err) {
    // Defence in depth: every sub-parser already wraps its own exceptions,
    // but if a future parser forgets to do so we still guarantee the no-
    // throw contract the watcher relies on.
    return { payload: null, parseError: errorFromUnknown(err) };
  }
}

function parseManifest(text: string): ParseResult {
  try {
    const raw = yamlLoad(text) as unknown;
    const data = ManifestSchema.parse(raw ?? {});
    return {
      payload: { kind: "manifest", data },
      parseError: null,
    };
  } catch (err) {
    return { payload: null, parseError: errorFromUnknown(err) };
  }
}

function parseToday(text: string): ParseResult {
  const { frontmatter, markdown, parseError } = splitFrontmatter(text);
  if (parseError) {
    return { payload: null, parseError };
  }
  return {
    payload: { kind: "today", markdown, frontmatter },
    parseError: null,
  };
}

function parseActionItems(text: string): ParseResult {
  try {
    const raw = JSON.parse(text);
    const parsed = ActionItemsFileSchema.parse(raw);
    const items = Array.isArray(parsed) ? parsed : parsed.items;
    return {
      payload: { kind: "action_items", items },
      parseError: null,
    };
  } catch (err) {
    return { payload: null, parseError: errorFromUnknown(err) };
  }
}

function parseChallenges(text: string): ParseResult {
  try {
    const raw = JSON.parse(text);
    const parsed = ChallengesFileSchema.parse(raw);
    const items = Array.isArray(parsed) ? parsed : parsed.items;
    return {
      payload: { kind: "challenges", items },
      parseError: null,
    };
  } catch (err) {
    return { payload: null, parseError: errorFromUnknown(err) };
  }
}

function parseBriefing(text: string, basename: string): ParseResult {
  const date = extractBriefingDate(basename);
  return {
    payload: { kind: "briefing", date, markdown: text },
    parseError: null,
  };
}

function parseRoadmap(text: string): ParseResult {
  try {
    const raw = yamlLoad(text) as unknown;
    const parsed = RoadmapFileSchema.parse(raw ?? {});
    return {
      payload: {
        kind: "roadmap",
        version: parsed.version,
        entries: parsed.entries,
      },
      parseError: null,
    };
  } catch (err) {
    return { payload: null, parseError: errorFromUnknown(err) };
  }
}

function parseSyncBase(text: string, basename: string): ParseResult {
  const entityId = extractSyncBaseEntityId(basename);
  return {
    payload: { kind: "sync_base", entityId, markdown: text },
    parseError: null,
  };
}

function parseSession(text: string, relPath: string): ParseResult {
  const sessionId = extractSessionIdFromRelPath(relPath) ?? "";
  return {
    payload: { kind: "session", sessionId, raw: text },
    parseError: null,
  };
}

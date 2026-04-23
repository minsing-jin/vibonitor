/**
 * Route a `.vibomonitor/`-relative path to its logical metafile kind.
 *
 * The classifier is intentionally directory-before-basename: sync snapshots
 * live under `.sync/` and reuse a `.base.md` suffix that would otherwise
 * classify as a generic markdown file, and session scrollback files sit
 * under a `.sessions/<id>/` prefix that must take precedence over their
 * arbitrary basenames. Keeping both the precedence order and the exact
 * suffix strings in this one module is what lets downstream consumers
 * (parsers, indexer, UI cache invalidators) share a single source of truth
 * for what a given metafile is supposed to be.
 *
 * The classifier is pure (no FS access) so it can run inside hot loops —
 * the watcher classifies every raw event before deciding whether to kick
 * off an async parse, and the indexer classifies repo-scan results using
 * the same entry point.
 */

import type { VibomonitorMetafileKind } from "./types";

/**
 * Normalize a relative path so the classifier can do purely-string
 * comparisons regardless of whether the caller passed a leading slash.
 * The watcher always emits POSIX rel paths with a leading `/`, but the
 * indexer sometimes feeds in results from `path.relative()` which doesn't.
 */
function normalizeRel(relPath: string): string {
  if (!relPath) return "/";
  return relPath.startsWith("/") ? relPath : `/${relPath}`;
}

export function classifyVibomonitorPath(
  relPath: string,
  basename: string
): VibomonitorMetafileKind {
  const rel = normalizeRel(relPath);

  // Directory-scoped classifications come first — their basenames could
  // otherwise match one of the later rules.
  if (rel.startsWith("/.sync/") && /\.base\.md$/i.test(basename)) {
    return "sync_base";
  }
  if (rel.startsWith("/.sessions/")) {
    return "session";
  }
  if (rel.startsWith("/briefings/") && /\.md$/i.test(basename)) {
    return "briefing";
  }

  // Basename-scoped classifications — the flat metafiles at the root of
  // `.vibomonitor/`.
  switch (basename) {
    case "manifest.yml":
      return "manifest";
    case "today.md":
      return "today";
    case "action-items.json":
      return "action_items";
    case "challenges.json":
      return "challenges";
    case "roadmap.yml":
      return "roadmap";
    default:
      return "unknown";
  }
}

/**
 * Strip the canonical `.base.md` suffix from a sync-base basename. Returns
 * the basename unchanged when the suffix is missing so callers can treat
 * the return value as "best-effort entity id".
 */
export function extractSyncBaseEntityId(basename: string): string {
  return basename.replace(/\.base\.md$/i, "");
}

/**
 * Pull the session id out of a `/.sessions/<id>/...` rel path. Returns
 * `null` when the path has no id segment (e.g. the `.sessions/` root
 * itself). We deliberately tolerate any id shape — the terminal session
 * manager assigns them and the watcher should not second-guess the format.
 */
export function extractSessionIdFromRelPath(relPath: string): string | null {
  const rel = normalizeRel(relPath);
  if (!rel.startsWith("/.sessions/")) return null;
  const rest = rel.slice("/.sessions/".length);
  if (!rest) return null;
  const slashIdx = rest.indexOf("/");
  const segment = slashIdx === -1 ? rest : rest.slice(0, slashIdx);
  return segment.length > 0 ? segment : null;
}

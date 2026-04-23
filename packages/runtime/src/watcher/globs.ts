/**
 * Glob configuration for the `.vibomonitor/*` metafile watcher.
 *
 * Sub-AC 1 of AC 201 requires the watcher module to scaffold an explicit
 * glob config covering `.vibomonitor/*.{yml,md,json}`. The runtime filter
 * that `createVibomonitorWatcher` installs is predicate-based (it walks the
 * whole `.vibomonitor/` tree and classifies by path so nested snapshots
 * under `.sync/`, session scrollback under `.sessions/`, and dated briefings
 * under `briefings/` are covered too). These constants are the *documented*
 * glob surface for consumers that need to describe the watched set in
 * glob form — e.g. chokidar-compatible tooling outside this package, the
 * SQLite indexer's full-sweep scanner, or UI code that wants to gate file
 * pickers to "metafiles only".
 *
 * The patterns are POSIX-style with `/` separators; every pattern is
 * relative to the workspace root so they can be handed straight to
 * chokidar / fast-glob / picomatch without further rewriting.
 */
import * as path from "node:path";

/**
 * Primary flat metafile extensions that live directly under `.vibomonitor/`.
 * Matches `manifest.yml`, `today.md`, `roadmap.yml`, `action-items.json`,
 * and `challenges.json` without enumerating each basename.
 */
export const VIBOMONITOR_ROOT_METAFILE_GLOB =
  ".vibomonitor/*.{yml,md,json}" as const;

/**
 * Extended glob set covering every nested metafile the watcher classifies:
 *   - root flat metafiles  (`*.{yml,md,json}`)
 *   - dated briefings      (`briefings/*.md`)
 *   - 3-way merge bases    (`.sync/*.base.md`)
 *   - terminal scrollback  (`.sessions/<id>/**`)
 *
 * Intentionally includes hidden-prefix directories (`.sync`, `.sessions`)
 * — chokidar's default does too, but downstream libraries (fast-glob,
 * globby) frequently need this surfaced so hidden files are included.
 */
export const VIBOMONITOR_METAFILE_GLOBS: readonly string[] = Object.freeze([
  VIBOMONITOR_ROOT_METAFILE_GLOB,
  ".vibomonitor/briefings/*.md",
  ".vibomonitor/.sync/*.base.md",
  ".vibomonitor/.sessions/**/*",
]);

/**
 * Editor / OS transient basenames that must never match the watcher's glob
 * set. Exported alongside the globs so external tooling can combine them
 * into a single chokidar config without re-deriving the list.
 */
export const VIBOMONITOR_METAFILE_IGNORE_GLOBS: readonly string[] = Object.freeze([
  "**/*.swp",
  "**/*.swo",
  "**/*.swx",
  "**/*~",
  "**/#*#",
  "**/.#*",
  "**/.DS_Store",
  "**/.goutputstream-*",
  "**/___jb_*___",
  "**/*.crdownload",
  "**/*.part",
  "**/*.tmp",
]);

/**
 * Resolve the metafile globs against an absolute workspace root. Useful
 * when handing them to chokidar directly (chokidar accepts both relative
 * and absolute globs, but consumers sometimes need the absolute form for
 * logging or dedup across multiple workspaces).
 */
export function resolveVibomonitorMetafileGlobs(
  workspaceRoot: string,
  globs: readonly string[] = VIBOMONITOR_METAFILE_GLOBS
): string[] {
  if (!path.isAbsolute(workspaceRoot)) {
    throw new Error(
      `[vibomonitor-watcher-globs] workspaceRoot must be absolute, got: ${workspaceRoot}`
    );
  }
  return globs.map((g) => {
    const joined = path.join(workspaceRoot, g);
    return path.sep === "/" ? joined : joined.split(path.sep).join("/");
  });
}

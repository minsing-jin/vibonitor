/**
 * Path safety utilities for the Vibonitor desktop IPC surface.
 *
 * Every `runtime/fs.*` request carries a caller-supplied path. Because the
 * preload forwards invokes from the renderer without inspecting their
 * payloads, the main-process handlers are the canonical enforcement point:
 * they MUST reject anything that resolves outside the active workspace
 * root. The helpers in this module provide that anchor.
 *
 * The runtime contract speaks POSIX (forward slashes) regardless of the
 * host platform — we convert to native separators on the way in and back
 * to POSIX on the way out so the renderer never sees Windows backslashes.
 */

import * as path from "node:path";

/**
 * Raised when the caller tried to reach a location outside the workspace.
 * Thrown in the main process and rethrown by the handler so the renderer
 * sees an `IPC_INVOKE_FAILED` with a readable message instead of a silent
 * permissions error buried in Node's errno codes.
 */
export class WorkspacePathError extends Error {
  public override readonly name = "WorkspacePathError";
  public readonly code: "WORKSPACE_ESCAPE" | "INVALID_PATH";

  constructor(code: WorkspacePathError["code"], message: string) {
    super(message);
    this.code = code;
  }
}

/** Convert a platform-native path to a POSIX-style string. */
export function toPosixPath(nativePath: string): string {
  if (path.sep === "/") return nativePath;
  return nativePath.split(path.sep).join("/");
}

/** Convert a POSIX-style path string to the host platform's separators. */
export function fromPosixPath(posix: string): string {
  if (path.sep === "/") return posix;
  return posix.split("/").join(path.sep);
}

/**
 * Resolve a caller-supplied path to an absolute OS path inside the
 * workspace. Accepts either:
 *   - Relative POSIX strings  — resolved against the workspace root.
 *   - Absolute POSIX strings  — must be rooted at the workspace root.
 *
 * Any attempt to escape the workspace (`..`, symlink-style absolute paths
 * pointing elsewhere) raises a `WorkspacePathError`.
 */
export function resolveSafePath(root: string, input: unknown): string {
  if (typeof input !== "string" || input.length === 0) {
    throw new WorkspacePathError(
      "INVALID_PATH",
      `Invalid path payload: expected non-empty string, got ${typeof input}.`
    );
  }

  // Normalise. Collapse "./a/../b" fragments before resolve so we never
  // accidentally preserve a sneaky traversal via windowed replacement.
  const nativeInput = fromPosixPath(input);
  const rootAbs = path.resolve(root);

  // If the caller sent an absolute path, accept it only when it sits
  // inside the workspace root. Otherwise treat as relative.
  const absolute = path.isAbsolute(nativeInput)
    ? path.resolve(nativeInput)
    : path.resolve(rootAbs, nativeInput);

  const rel = path.relative(rootAbs, absolute);
  const escapes =
    rel === ".."
    || rel.startsWith(`..${path.sep}`)
    || path.isAbsolute(rel);

  if (escapes) {
    throw new WorkspacePathError(
      "WORKSPACE_ESCAPE",
      `Refusing path "${input}" — resolves outside the workspace root "${toPosixPath(rootAbs)}".`
    );
  }

  return absolute;
}

/**
 * Convert an absolute OS path back into a workspace-relative POSIX string
 * that the renderer can reuse (e.g. in `readDir` entries). Returns the
 * project-root string ("/") when the target IS the workspace root.
 */
export function toWorkspaceRelative(root: string, abs: string): string {
  const rootAbs = path.resolve(root);
  const absResolved = path.resolve(abs);
  if (absResolved === rootAbs) return "/";
  const rel = path.relative(rootAbs, absResolved);
  return `/${toPosixPath(rel)}`;
}

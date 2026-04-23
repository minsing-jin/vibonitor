/**
 * Resolve the on-disk path of the packaged Vibonitor desktop binary produced
 * by `pnpm --filter @vibonitor/desktop package:dir`.
 *
 * electron-builder lays the `--dir` target out as:
 *
 *   apps/desktop/dist-electron/
 *     mac/Vibonitor.app/Contents/MacOS/Vibonitor       (macOS, x64 runner)
 *     mac-arm64/Vibonitor.app/Contents/MacOS/Vibonitor (macOS, arm64 runner)
 *     linux-unpacked/vibonitor                         (Linux, x64)
 *     win-unpacked/Vibonitor.exe                       (Windows, x64)
 *
 * The subdirectory name depends on electron-builder's target suffix, which
 * varies with platform *and* CPU arch. Rather than encode each exact suffix
 * we look up the platform-native sub-directories in the order
 * electron-builder uses and return the first candidate whose executable
 * exists, so CI runners on any architecture resolve the same way.
 *
 * This module is used by:
 *   - `apps/e2e/src/adapter/desktop.ts` — when `VIBONITOR_E2E_DESKTOP_BINARY`
 *     is not set, the adapter calls `resolvePackagedBinary()` to find the
 *     most recently packaged artefact.
 *   - `apps/e2e/src/global-setup.ts` — asserts the binary exists before
 *     any desktop-project spec starts, so a missing packaging step fails
 *     loudly with a single line instead of deep inside `_electron.launch`.
 *
 * Keeping the logic here (inside @vibonitor/desktop rather than @e2e) means
 * the workspace that *produces* the artefact is the single owner of where
 * it lands on disk — packaging + consumption can evolve together.
 */

import * as fs from "node:fs";
import * as path from "node:path";

export interface PackagedBinaryCandidate {
  /** Human-readable tag for CI logs / error messages. */
  readonly label: string;
  /** Absolute path to the platform executable inside the unpacked tree. */
  readonly executablePath: string;
}

export interface ResolvePackagedBinaryOptions {
  /**
   * Override the packaging output root. Defaults to
   * `apps/desktop/dist-electron/`, resolved relative to this module so
   * the lookup works regardless of the caller's `process.cwd()`.
   */
  distRoot?: string;
  /**
   * Override the platform under which to resolve. Defaults to
   * `process.platform`. Exposed for test coverage only.
   */
  platform?: NodeJS.Platform;
}

/**
 * Absolute path to `apps/desktop/dist-electron/`. Resolved from this
 * module's location so both ESM (e2e harness) and CJS (compiled main)
 * callers land on the same directory.
 */
export function resolveDistElectronRoot(): string {
  // __dirname works in CJS (the compiled output). For ESM callers who
  // import this file as TypeScript via tsx, `__dirname` is also present
  // because tsx shims it. We keep it simple rather than relying on
  // import.meta.url here — the TS config compiles to CommonJS for this
  // package.
  return path.resolve(__dirname, "..", "dist-electron");
}

/**
 * Ordered list of candidate subdirectories inside `dist-electron/` for the
 * current platform. electron-builder picks a name from `target-arch`
 * metadata; we search the most common ones in priority order so the
 * resolver "just works" on both x64 and arm64 runners.
 */
function candidateSubdirsFor(platform: NodeJS.Platform): readonly {
  readonly dir: string;
  readonly relativeExecutable: string;
}[] {
  switch (platform) {
    case "darwin":
      return [
        // arm64 runners produce `mac-arm64`; x64 runners produce `mac`.
        // Universal builds drop into `mac-universal`. We try them in the
        // order most likely to exist given the current runner.
        {
          dir: process.arch === "arm64" ? "mac-arm64" : "mac",
          relativeExecutable: "Vibonitor.app/Contents/MacOS/Vibonitor"
        },
        { dir: "mac", relativeExecutable: "Vibonitor.app/Contents/MacOS/Vibonitor" },
        {
          dir: "mac-arm64",
          relativeExecutable: "Vibonitor.app/Contents/MacOS/Vibonitor"
        },
        {
          dir: "mac-universal",
          relativeExecutable: "Vibonitor.app/Contents/MacOS/Vibonitor"
        }
      ];
    case "linux":
      return [
        { dir: "linux-unpacked", relativeExecutable: "vibonitor" },
        { dir: "linux-arm64-unpacked", relativeExecutable: "vibonitor" }
      ];
    case "win32":
      return [
        { dir: "win-unpacked", relativeExecutable: "Vibonitor.exe" },
        { dir: "win-arm64-unpacked", relativeExecutable: "Vibonitor.exe" }
      ];
    default:
      return [];
  }
}

/**
 * Return every candidate executable path for the current platform whether
 * or not it exists. Useful for writing an informative "could not find the
 * packaged binary; did you forget to run `package:dir`?" error message
 * that lists exactly which paths were probed.
 */
export function listPackagedBinaryCandidates(
  options: ResolvePackagedBinaryOptions = {}
): readonly PackagedBinaryCandidate[] {
  const root = options.distRoot ?? resolveDistElectronRoot();
  const platform = options.platform ?? process.platform;

  return candidateSubdirsFor(platform).map((candidate) => ({
    label: candidate.dir,
    executablePath: path.join(root, candidate.dir, candidate.relativeExecutable)
  }));
}

/**
 * Locate the packaged binary on disk. Returns the first candidate whose
 * executable exists. When nothing is found, returns `null` — callers are
 * expected to throw with a workflow-friendly hint (e.g. "run package:dir").
 */
export function resolvePackagedBinary(
  options: ResolvePackagedBinaryOptions = {}
): PackagedBinaryCandidate | null {
  for (const candidate of listPackagedBinaryCandidates(options)) {
    try {
      if (fs.existsSync(candidate.executablePath)) {
        return candidate;
      }
    } catch {
      // fs.existsSync can't actually throw under normal conditions, but
      // swallow defensively so a permission error on one subdir doesn't
      // abort the search.
    }
  }
  return null;
}

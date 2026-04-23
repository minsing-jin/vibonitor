/**
 * Shared types for the Vibonitor desktop shell.
 *
 * These types describe the surface area exposed from the Electron preload
 * into the renderer. They live here (not in the web app) because they are
 * *consumed* by the shared Next.js UI bundle via ambient declaration — the
 * renderer should be able to feature-detect desktop mode without a hard
 * dependency on `electron` or the desktop workspace.
 */

export type VibonitorDesktopMode = "development" | "production";

export interface VibonitorDesktopVersions {
  electron: string;
  chrome: string;
  node: string;
}

/**
 * Shape of the IPC bridge exposed to the renderer. Structurally identical to
 * `VibonitorDesktopIpcBridge` in `@vibonitor/runtime/adapters/desktop`, but
 * we do NOT import from the runtime package here so the preload stays
 * dependency-free at compile time (it ships inside Electron and is compiled
 * with the commonjs main-process config).
 */
export interface VibonitorDesktopIpcBridge {
  invoke<Req = unknown, Res = unknown>(
    channel: string,
    payload: Req
  ): Promise<Res>;
  subscribe<T = unknown>(
    channel: string,
    handler: (event: T) => void
  ): () => void;
}

export interface VibonitorDesktopBridge {
  /** Runtime marker — always "desktop" inside the Electron renderer. */
  runtime: "desktop";
  /** Node-style platform identifier (darwin, linux, win32, ...). */
  platform: NodeJS.Platform;
  /** Process architecture (x64, arm64, ...). */
  arch: string;
  /** Desktop boot mode as resolved by the main process. */
  mode: VibonitorDesktopMode;
  /** Electron / Chromium / Node versions for diagnostics. */
  versions: VibonitorDesktopVersions;
  /**
   * Bidirectional IPC bridge consumed by `@vibonitor/runtime`'s desktop
   * adapter. Absent when the preload has not yet wired the richer main-side
   * services (kanban / fs / terminal). The renderer adapter is tolerant:
   * when the bridge is missing, every invoke rejects with a typed
   * `RuntimeError("IPC_BRIDGE_MISSING")`, never a silent stub.
   */
  ipc?: VibonitorDesktopIpcBridge;
}

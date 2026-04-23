/**
 * Top-level `RuntimePlatform` contract.
 *
 * `RuntimePlatform` is the single object that the shared Next.js UI bundle
 * depends on to reach platform capabilities. A dependency-injection container
 * (see `container.ts`) resolves the concrete implementation once at bootstrap
 * — web adapter in `apps/web`, desktop adapter in the Electron renderer —
 * and UI code reads it via `useRuntime()` / `getRuntimePlatform()` without
 * importing any platform-specific module.
 */

import type { FsContract } from "./fs";
import type { IpcContract } from "./ipc";
import type { TerminalContract } from "./terminal";

export type RuntimeKind = "web" | "desktop" | "test";

export type RuntimeMode = "development" | "production" | "test";

export interface RuntimeInfo {
  kind: RuntimeKind;
  mode: RuntimeMode;
  /** Node-style platform identifier when known (e.g. "darwin"). Optional in web. */
  platform?: NodeJS.Platform | "browser";
  /** Human-readable adapter name — useful in telemetry / about dialogs. */
  adapter: string;
}

export interface RuntimePlatform {
  readonly info: RuntimeInfo;
  readonly fs: FsContract;
  readonly terminal: TerminalContract;
  readonly ipc: IpcContract;
  /** Optional: release every underlying handle (tests, hot-reload, logout). */
  dispose?(): Promise<void>;
}

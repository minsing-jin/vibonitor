/**
 * Capability-oriented `RuntimeAdapter` facade.
 *
 * The package already exports a low-level `RuntimePlatform` (fs + terminal +
 * ipc contracts, see `../contracts/platform.ts`). This module layers a
 * capability-aware view on top of it so UI code can ask questions like "can
 * this runtime actually host a PTY right now, and if not, why?" without
 * catching `RuntimeFeatureUnavailableError` after the fact.
 *
 * The reason we keep the adapter separate from the platform contract:
 *   - `RuntimePlatform` is the wire-shape every adapter must fill in.
 *   - `RuntimeAdapter` is the product-facing descriptor the sidebar, kanban
 *     and terminal surfaces read during render (greying out actions, showing
 *     explanatory tooltips, picking between native / proxied back-ends).
 *
 * Two capabilities are first-class for the MVP — PTY spawning and workspace
 * file access — because those are the two surfaces that differ most between
 * the desktop (native) and web (server-proxied) runtimes. Other capabilities
 * are intentionally left off until they have a concrete use-site; adding them
 * later is a source-compatible change.
 */

import type { FsContract } from "../contracts/fs";
import type {
  RuntimeKind,
  RuntimeMode,
  RuntimePlatform
} from "../contracts/platform";
import type { TerminalContract } from "../contracts/terminal";

/**
 * How the PTY capability is fulfilled.
 *
 * - `native`   — the adapter owns a local PTY backend (desktop / Electron
 *                main process exposing node-pty over IPC).
 * - `proxied`  — the adapter forwards PTY bytes through a remote transport
 *                (web runtime talking to a server-hosted PTY over SSE / WS).
 * - `none`     — the runtime cannot host or reach a PTY at all (pure
 *                browser MVP, SSR, test harness without fixtures). Callers
 *                must treat the terminal surface as read-only in this case.
 */
export type PtyCapabilityLevel = "native" | "proxied" | "none";

export interface PtyCapability {
  readonly level: PtyCapabilityLevel;
  /** Convenience mirror of `level !== "none"` — cheaper in render paths. */
  readonly supported: boolean;
  /** Concrete terminal contract the adapter exposes (always present). */
  readonly terminal: TerminalContract;
  /** Explains `supported === false`; surfaced verbatim in UI tooltips. */
  readonly unavailableReason?: string;
}

/**
 * How workspace files are reached.
 *
 * - `local`    — the adapter has direct access to the user's filesystem
 *                (desktop runtime, Node test harness).
 * - `proxied`  — the adapter routes reads/writes through an IPC / HTTP bus
 *                (web renderer talking to a Next.js route handler).
 * - `none`     — no fs capability (sandboxed preview, offline storybook).
 */
export type FileAccessLevel = "local" | "proxied" | "none";

export interface FileAccessCapability {
  readonly level: FileAccessLevel;
  readonly supported: boolean;
  readonly fs: FsContract;
  readonly unavailableReason?: string;
}

export interface RuntimeAdapterCapabilities {
  readonly pty: PtyCapability;
  readonly fileAccess: FileAccessCapability;
}

/**
 * Product-facing adapter descriptor. Wraps a `RuntimePlatform` and exposes
 * the capability shapes the rest of the app renders against.
 */
export interface RuntimeAdapter {
  readonly kind: RuntimeKind;
  readonly mode: RuntimeMode;
  /** Human-readable adapter label, mirrors `RuntimePlatform.info.adapter`. */
  readonly adapter: string;
  /** Underlying platform contracts — escape hatch for power users / tests. */
  readonly platform: RuntimePlatform;
  readonly capabilities: RuntimeAdapterCapabilities;
  dispose?(): Promise<void>;
}

export interface RuntimeAdapterOverrides {
  pty?: {
    level?: PtyCapabilityLevel;
    unavailableReason?: string;
  };
  fileAccess?: {
    level?: FileAccessLevel;
    unavailableReason?: string;
  };
}

function inferPtyLevel(
  platform: RuntimePlatform,
  override?: RuntimeAdapterOverrides["pty"]
): PtyCapabilityLevel {
  if (override?.level) return override.level;
  if (!platform.terminal.isSupported()) return "none";
  return platform.info.kind === "desktop" ? "native" : "proxied";
}

function inferFileAccessLevel(
  platform: RuntimePlatform,
  override?: RuntimeAdapterOverrides["fileAccess"]
): FileAccessLevel {
  if (override?.level) return override.level;
  if (platform.info.kind === "desktop") return "local";
  if (platform.info.kind === "test") return "local";
  return "proxied";
}

/**
 * Wrap a `RuntimePlatform` in the capability-aware `RuntimeAdapter` shape.
 * Adapter factories in `../adapters/*` delegate to this helper so every
 * adapter reports its capabilities in the same vocabulary.
 */
export function buildRuntimeAdapter(
  platform: RuntimePlatform,
  overrides: RuntimeAdapterOverrides = {}
): RuntimeAdapter {
  const ptyLevel = inferPtyLevel(platform, overrides.pty);
  const fileAccessLevel = inferFileAccessLevel(
    platform,
    overrides.fileAccess
  );

  const pty: PtyCapability = {
    level: ptyLevel,
    supported: ptyLevel !== "none",
    terminal: platform.terminal,
    unavailableReason:
      ptyLevel === "none"
        ? overrides.pty?.unavailableReason ??
          `PTY is unavailable in the "${platform.info.kind}" runtime.`
        : overrides.pty?.unavailableReason
  };

  const fileAccess: FileAccessCapability = {
    level: fileAccessLevel,
    supported: fileAccessLevel !== "none",
    fs: platform.fs,
    unavailableReason:
      fileAccessLevel === "none"
        ? overrides.fileAccess?.unavailableReason ??
          `Workspace file access is unavailable in the "${platform.info.kind}" runtime.`
        : overrides.fileAccess?.unavailableReason
  };

  return {
    kind: platform.info.kind,
    mode: platform.info.mode,
    adapter: platform.info.adapter,
    platform,
    capabilities: { pty, fileAccess },
    dispose: platform.dispose ? () => platform.dispose!() : undefined
  };
}

/**
 * Top-level IPC router for the Vibonitor desktop shell.
 *
 * Composes the fs and terminal main-process handlers into one registration
 * surface and owns the `webContents.send`-based event sink that pushes
 * watcher events and PTY data chunks back to every attached renderer. The
 * router is the one thing `main.ts` installs once the active BrowserWindow
 * is known; tearing the router down disposes every handler in lockstep.
 */

import type { BrowserWindow, IpcMain, WebContents } from "electron";

import { createTerminalSessionManager } from "@vibonitor/runtime/node/terminal-session-manager";

import {
  createFsHandlerRegistration,
  redactWorkspaceRoot,
  type FsEventSink
} from "./fs-handler";
import {
  createPtyHandlerRegistration,
  type PtyHandlerRegistration
} from "./pty-handler";
import {
  createTerminalHandlerRegistration,
  describeTerminalBackend,
  type TerminalEventSink
} from "./terminal-handler";
import { describeWorkspaceRoot, resolveWorkspaceRoot } from "./workspace";

/**
 * Allow-list for channels the preload is permitted to invoke or subscribe
 * to. We publish this string set so the preload (and future test harness)
 * can enforce the prefix at the narrowest possible boundary — adding a new
 * capability becomes a one-line edit here.
 */
export const DESKTOP_IPC_CHANNEL_PREFIXES = Object.freeze([
  "runtime/fs.",
  "runtime/terminal.",
  "pty:"
] as const);

export function isAllowedDesktopIpcChannel(channel: string): boolean {
  if (typeof channel !== "string") return false;
  for (const prefix of DESKTOP_IPC_CHANNEL_PREFIXES) {
    if (channel.startsWith(prefix)) return true;
  }
  return false;
}

export interface DesktopIpcRouterOptions {
  ipcMain: IpcMain;
  /**
   * Callback that returns every BrowserWindow that should receive watcher
   * / PTY events. Passing a callback (instead of a single window) lets us
   * keep working correctly if the main window is rebuilt after a reload.
   */
  getAttachedWindows(): readonly BrowserWindow[];
  /** Override the resolved workspace root. Primarily for tests. */
  workspaceRoot?: string;
}

export interface DesktopIpcRouter {
  readonly workspaceRoot: string;
  dispose(): Promise<void>;
}

interface CombinedSink extends FsEventSink, TerminalEventSink {}

function buildEventSink(
  getAttachedWindows: DesktopIpcRouterOptions["getAttachedWindows"]
): CombinedSink {
  function livingTargets(): WebContents[] {
    const out: WebContents[] = [];
    for (const win of getAttachedWindows()) {
      if (!win || win.isDestroyed()) continue;
      const contents = win.webContents;
      if (!contents || contents.isDestroyed()) continue;
      out.push(contents);
    }
    return out;
  }

  return {
    broadcast(channel, payload) {
      for (const contents of livingTargets()) {
        try {
          contents.send(channel, payload);
        } catch (err) {
          // A closing window can race the send; swallow so one dead target
          // never poisons the others.
          if (process.env.NODE_ENV !== "production") {
            // eslint-disable-next-line no-console
            console.error(
              `[vibonitor/desktop] broadcast on "${channel}" failed`,
              err
            );
          }
        }
      }
    },
    hasRenderer() {
      return livingTargets().length > 0;
    }
  };
}

/**
 * Install every main-process IPC handler the desktop shell needs and
 * return a handle whose `dispose()` tears them all down. Calling this more
 * than once on the same `ipcMain` is a programming error: handler slots
 * are global and the second install would throw at the first channel.
 */
export function createDesktopIpcRouter(
  options: DesktopIpcRouterOptions
): DesktopIpcRouter {
  const workspaceRoot = options.workspaceRoot ?? resolveWorkspaceRoot();
  const sink = buildEventSink(options.getAttachedWindows);
  const sharedManager = createTerminalSessionManager();

  const fsReg = createFsHandlerRegistration({
    workspaceRoot,
    ipcMain: options.ipcMain,
    sink
  });
  const terminalReg = createTerminalHandlerRegistration({
    workspaceRoot,
    ipcMain: options.ipcMain,
    sink,
    sessionManager: sharedManager
  });
  const ptyReg: PtyHandlerRegistration = createPtyHandlerRegistration({
    ipcMain: options.ipcMain,
    sink,
    manager: sharedManager
  });

  // Emit a single startup log so operators can confirm the bridge is live.
  // eslint-disable-next-line no-console
  console.info(
    `[vibonitor/desktop] IPC router ready — workspace=${describeWorkspaceRoot(
      workspaceRoot
    )} (safe: ${redactWorkspaceRoot(
      workspaceRoot
    )}), terminal backend=${describeTerminalBackend()}, pty bridge=on`
  );

  return {
    workspaceRoot,
    async dispose() {
      await ptyReg.dispose();
      await terminalReg.dispose();
      await fsReg.dispose();
    }
  };
}

/**
 * Barrel export for the Vibonitor desktop IPC layer.
 *
 * `main.ts` consumes the router factory; the preload only needs the
 * channel-prefix allow-list so it can reject arbitrary renderer traffic
 * before the main-process handlers are even reached.
 */

export {
  createDesktopIpcRouter,
  isAllowedDesktopIpcChannel,
  DESKTOP_IPC_CHANNEL_PREFIXES,
  type DesktopIpcRouter,
  type DesktopIpcRouterOptions
} from "./router";

export { resolveWorkspaceRoot, describeWorkspaceRoot } from "./workspace";

export {
  createPtyHandlerRegistration,
  type PtyHandlerDeps,
  type PtyHandlerRegistration,
  type PtyEventSink
} from "./pty-handler";

export {
  PtyIpcChannels,
  FsIpcChannels,
  TerminalIpcChannels
} from "./contract-channels";

export {
  resolveSafePath,
  toPosixPath,
  fromPosixPath,
  toWorkspaceRelative,
  WorkspacePathError
} from "./path-guard";

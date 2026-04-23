/**
 * Public surface of the contracts module.
 *
 * Consumers should import from `@vibonitor/runtime/contracts` (or the default
 * `@vibonitor/runtime` entry) rather than reaching into individual files, so
 * that adding a new contract does not require touching every call site.
 */

export type { Unsubscribe } from "./common";

export {
  FsIpcChannels,
  type FsIpcChannelName,
  type FsContract,
  type FsDirEntry,
  type FsPath,
  type FsReadOptions,
  type FsStatResult,
  type FsWatchEvent,
  type FsWatchEventType,
  type FsWatchOptions,
  type FsWatcherHandle,
  type FsWriteOptions
} from "./fs";

export {
  TerminalIpcChannels,
  type TerminalContract,
  type TerminalDataEvent,
  type TerminalExitEvent,
  type TerminalIpcChannelName,
  type TerminalSessionHandle,
  type TerminalSessionMeta,
  type TerminalSessionStatus,
  type TerminalSpawnOptions
} from "./terminal";

export type {
  IpcChannel,
  IpcChannelMap,
  IpcContract,
  IpcEmitFn,
  IpcEnvelope,
  IpcEventEnvelope,
  IpcHandleFn,
  IpcHandler,
  IpcMode,
  IpcRequestContext,
  IpcRequestEnvelope,
  IpcResponseEnvelope,
  IpcSubscriber
} from "./ipc";

export type {
  RuntimeInfo,
  RuntimeKind,
  RuntimeMode,
  RuntimePlatform
} from "./platform";

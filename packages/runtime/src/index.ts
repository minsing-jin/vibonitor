/**
 * @vibonitor/runtime — runtime-abstraction layer for the personal-OS +
 * vibecoding workspace. Exposes TypeScript contracts for fs / terminal /
 * IPC plus web and desktop adapters wired through a single DI container so
 * the shared Next.js UI bundle can stay runtime-agnostic.
 *
 * Consumers should prefer this top-level entry unless they are building a
 * new adapter, in which case they import from `@vibonitor/runtime/contracts`
 * directly.
 */

// Contracts (types + well-known channel name tables).
export * from "./contracts";

// Capability-oriented adapter facade + runtime-detection helper.
export {
  buildRuntimeAdapter,
  type FileAccessCapability,
  type FileAccessLevel,
  type PtyCapability,
  type PtyCapabilityLevel,
  type RuntimeAdapter,
  type RuntimeAdapterCapabilities,
  type RuntimeAdapterOverrides
} from "./adapter/types";
export {
  detectRuntime,
  detectRuntimeKind,
  type DetectedRuntime,
  type ElectronProcessKind
} from "./adapter/detect";
export {
  getRuntime,
  getLastDetection,
  hasRuntime,
  peekRuntime,
  resetRuntime,
  setRuntime,
  setRuntimeFactory,
  type GetRuntimeOptions
} from "./adapter/provider";

// Dependency-injection container.
export {
  registerRuntimePlatform,
  getRuntimePlatform,
  peekRuntimePlatform,
  hasRuntimePlatform,
  resetRuntimePlatform,
  type RuntimePlatformFactory,
  type RegisterOptions
} from "./container";

// Error surface.
export {
  RuntimeError,
  RuntimeFeatureUnavailableError,
  RuntimeNotRegisteredError,
  RuntimeAlreadyRegisteredError,
  type RuntimeErrorCode
} from "./errors";

// Shared forwarders — exposed so feature packages can compose their own
// adapter variants on top of the canonical IPC channels.
export { createFsOverIpc, type FsOverIpcOptions } from "./adapters/fs-over-ipc";
export {
  createTerminalOverIpc,
  type TerminalOverIpcOptions
} from "./adapters/terminal-over-ipc";

// In-memory IPC bus — used by the test harness and as a safe SSR fallback.
export {
  createMemoryIpcBus,
  type MemoryIpcBus,
  type MemoryIpcOptions
} from "./adapters/memory-ipc";

// Runtime-specific adapter factories. Apps import exactly one of these in
// their bootstrap module and hand the result to `registerRuntimePlatform`.
export {
  createWebRuntimePlatform,
  createFetchIpcBus,
  type WebRuntimeOptions
} from "./adapters/web";
export {
  createDesktopRuntimePlatform,
  createDesktopIpcBus,
  type DesktopRuntimeOptions,
  type VibonitorDesktopIpcBridge,
  type VibonitorDesktopWindowBridge
} from "./adapters/desktop";

// Watcher service — lifecycle-managed façade that combines the parsed-payload
// watcher with the unlink handler. Consumers call `start()` during app
// bootstrap and `stop()` (or `registerWithProcessSignals()`) during teardown.
export {
  createWatcherService,
  type WatcherServiceOptions,
  type WatcherServiceHandle,
} from "./watcher-service";

// Watcher DI container — mirrors the RuntimePlatform container pattern.
// Register a factory with `registerWatcherService()`, then await
// `getWatcherService()` to get a live, started watcher. Call
// `handle.registerWithProcessSignals()` immediately after to wire clean
// shutdown into SIGTERM + SIGINT.
export {
  registerWatcherService,
  getWatcherService,
  peekWatcherService,
  hasWatcherService,
  resetWatcherService,
  WatcherNotRegisteredError,
  WatcherAlreadyRegisteredError,
  type WatcherServiceFactory,
  type WatcherRegisterOptions,
} from "./watcher-container";

export {
  handleUnlinkEvent,
  type UnlinkHandlerRepositories,
  type UnlinkHandlerOptions,
  type UnlinkProjectIdResolver,
  type UnlinkDailyNoteDateResolver,
} from "./watcher/unlink-handler";

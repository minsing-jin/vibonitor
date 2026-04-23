/**
 * Barrel for the runtime-adapter layer. Spec files import from
 * `@e2e/adapter` (or the relative path) and pick up the shared selectors
 * alongside the factories.
 */
export * from "./types";
export * from "./selectors";
export { createWebAdapter, type CreateWebAdapterOptions } from "./web";
export {
  launchDesktopAdapter,
  resolveDesktopEntry,
  resolveDesktopTarget,
  resolvePackagedBinary,
  type CreateDesktopAdapterOptions,
  type DesktopAdapterHandle,
  type DesktopLaunchMode,
  type ResolvedDesktopTarget
} from "./desktop";

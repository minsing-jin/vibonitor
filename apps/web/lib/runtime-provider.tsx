"use client";

/**
 * Client-only component whose only job is to execute the runtime DI bootstrap
 * on first render. Rendering it in `app/layout.tsx` ensures every client
 * navigation shares one registered runtime.
 *
 * It intentionally renders `null` — feature components read the runtime via
 * `getRuntimePlatform()`, not via React context, because the runtime is a
 * process-wide singleton and passing it down a context tree would tempt
 * callers to rebuild it on every reconcile.
 */

import { ensureRuntimeBootstrapped } from "./runtime";

ensureRuntimeBootstrapped();

export function RuntimeProvider(): null {
  // No-op at render time; the side effect above happens once at module eval.
  return null;
}

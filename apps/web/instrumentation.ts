/**
 * Next.js instrumentation hook — invoked exactly once per server process.
 *
 * We use this file to kick the `.vibomonitor/*` watcher so the file
 * SSOT stays in lockstep with the SQLite projection without every
 * route handler paying the boot cost. The hook runs in the Node.js
 * runtime only; Edge / browser bundles never import it.
 *
 * A `globalThis` guard survives Next.js dev-server hot-module reloads
 * — `instrumentation.ts` is re-executed on each HMR round-trip, so
 * without the guard we would stack watchers until `EMFILE`.
 */

export async function register() {
  // `register()` is called for every runtime (nodejs, edge). Short-
  // circuit anything that isn't the Node runtime so Edge deployments
  // never try to import `chokidar` or `better-sqlite3`.
  if (process.env.NEXT_RUNTIME !== "nodejs") return;

  // Opt-out switch for packaging / smoke runs where the watcher
  // daemon isn't wanted — the e2e suite uses this to keep the
  // webServer boot fast.
  if (process.env.VIBO_DISABLE_WATCHER === "true") return;

  const g = globalThis as unknown as { __vibonitorWatcher?: { disposed: boolean } };
  if (g.__vibonitorWatcher) return; // already initialized in a prior HMR

  try {
    // The guard above already returns for non-nodejs runtimes, but
    // webpack still statically walks the import graph behind
    // `await import("./lib/db/init")` for every runtime it compiles
    // (nodejs, edge, sometimes the client HMR shell). Edge / browser
    // compiles then trip on chokidar's `fsevents.node` and on the
    // `node:crypto` scheme pulled in by `better-sqlite3` consumers.
    //
    // Next.js replaces `process.env.NEXT_RUNTIME` via DefinePlugin at
    // compile time, so an equality check against the compile-time
    // runtime becomes a constant that webpack tree-shakes. The nodejs
    // bundle keeps the real import (and the watcher spins up); the
    // edge bundle loses the import (and the function is a no-op).
    if (process.env.NEXT_RUNTIME === "nodejs") {
      const { startVibomonitorWatcher } = await import("./lib/db/init");
      const handle = await startVibomonitorWatcher();
      g.__vibonitorWatcher = handle;
    }
  } catch (err) {
    // The watcher is best-effort — if bootstrapping fails (missing
    // better-sqlite3, missing .vibomonitor/ root, unexpected FS
    // error) we log and move on so the rest of the app still serves.
    if (process.env.NODE_ENV !== "production") {
      // eslint-disable-next-line no-console
      console.warn("[vibonitor/instrumentation] watcher bootstrap failed", err);
    }
  }
}

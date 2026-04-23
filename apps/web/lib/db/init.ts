/**
 * Long-lived per-process bootstrap for the SQLite projection + the
 * `.vibomonitor/*` file watcher.
 *
 * Invoked by the Next.js `instrumentation.ts` hook exactly once per
 * process. A `globalThis` guard protects against dev-server HMR
 * cycles that would otherwise stack watchers until the OS runs out of
 * inotify handles.
 *
 * Separating this file from `registry.ts` keeps the registry lazy
 * (and tolerant of edge runtimes that can't load native sqlite) while
 * giving the long-lived daemon a single entry point to own.
 *
 * `import "server-only"` guards this module from being pulled into any
 * client bundle. Without it, `next dev` walks through instrumentation's
 * dynamic `import("./lib/db/init")` and attempts to compile the
 * chokidar / fsevents native binary graph for the browser, which
 * collapses page rendering to a 500. Production `next start` is already
 * safe thanks to `serverExternalPackages` in next.config.mjs, but the
 * directive makes the boundary explicit in both modes.
 */
import "server-only";

import path from "node:path";
import {
  createParsedWatcherBridge,
  type WatcherBridgeHandle,
} from "@vibonitor/db";
import { createVibomonitorMetafileWatcher } from "@vibonitor/runtime/watcher";
import { getRepositoryRegistry } from "./registry";

export interface StartedWatcherHandle {
  disposed: boolean;
  /** Tear down the watcher + bridge (used only in tests / graceful shutdown). */
  dispose(): Promise<void>;
}

function resolveWorkspaceRoot(): string {
  // apps/web runs from `apps/web/`. The monorepo root is two levels up.
  return path.resolve(process.cwd(), "..", "..");
}

export async function startVibomonitorWatcher(): Promise<StartedWatcherHandle> {
  const workspaceRoot = resolveWorkspaceRoot();
  const registry = await getRepositoryRegistry();

  // Use the parsed-payload watcher so `manifest.yml` events carry a
  // validated `ManifestData`, enabling the bridge to upsert the
  // scope + roadmap projection in SQLite on every create/update and
  // to clear it on delete.
  const watcher = createVibomonitorMetafileWatcher({
    workspaceRoot,
    ensureVibomonitorDir: true,
  });

  // A seed-less workspace has no tree rows yet, so the bridge treats
  // `projectTreeNodeId` as optional. When more than one project is
  // watched the bridge is stateless enough to be reused per project
  // — a future iteration can spin one per project node.
  //
  // Wiring `dailyNotes` here is what lets `today.md` create/modify/
  // delete events flow into the daily-note cache so UI surfaces
  // (daily-note page, Cmd+K, sidebar badges) read from SQLite without
  // a filesystem round-trip.
  let bridge: WatcherBridgeHandle | null = createParsedWatcherBridge({
    watcher,
    repositories: {
      appMeta: registry.appMeta,
      treeNodes: registry.treeNodes,
      manifests: registry.manifests,
      dailyNotes: registry.dailyNotes,
    },
    logger:
      process.env.NODE_ENV !== "production"
        ? (message, detail) => {
            // eslint-disable-next-line no-console
            console.warn(message, detail ?? "");
          }
        : undefined,
  });

  // Gate the logged ready state on the watcher's own readiness
  // promise — do not await here because the instrumentation hook
  // must return promptly.
  void watcher
    .ready()
    .then(() => {
      if (process.env.NODE_ENV !== "production") {
        // eslint-disable-next-line no-console
        console.info(`[vibonitor/watcher] ready at ${watcher.watchRoot}`);
      }
    })
    .catch((err) => {
      if (process.env.NODE_ENV !== "production") {
        // eslint-disable-next-line no-console
        console.warn("[vibonitor/watcher] ready promise rejected", err);
      }
    });

  const handle: StartedWatcherHandle = {
    disposed: false,
    async dispose() {
      if (handle.disposed) return;
      handle.disposed = true;
      bridge?.dispose();
      bridge = null;
      await watcher.close();
    },
  };

  return handle;
}

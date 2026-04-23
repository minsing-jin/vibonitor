/**
 * Integration smoke test — chokidar `.vibomonitor/*` watcher ↔ SQLite index.
 *
 * Unlike the sibling watcher smoke tests (which drive the parsed / raw
 * watcher in isolation) and unlike `@vibonitor/db`'s `watcher-bridge.smoke.ts`
 * (which stubs the watcher with hand-crafted events), this test wires the
 * *real* chokidar-backed `createVibomonitorMetafileWatcher` to a *real*
 * `better-sqlite3` in-memory database through the production
 * `applyWatcherEventToRepositories` bridge. It is the canonical proof that
 * editing `.vibomonitor/*` on disk keeps the SQLite projection consistent
 * end-to-end — the core "file SSOT → SQLite index" contract the pivot
 * depends on (three-layer data architecture; AC 403 / sub-AC 3).
 *
 * What we prove:
 *   1. Writing `.vibomonitor/manifest.yml` populates the manifest cache
 *      (and therefore the scope + roadmap projections) tied to the owning
 *      project node — no index drift from the file SSOT.
 *   2. Modifying the same file replaces the cached payload in place;
 *      deleting it clears the cache row and the scope / roadmap views
 *      along with it.
 *   3. Writing `.vibomonitor/today.md` seeds a daily-note row with the
 *      parsed markdown body; a subsequent modify rewrites the body in
 *      SQLite while leaving an independently-seeded briefing untouched.
 *   4. Side-file metafiles (`action-items.json`, `challenges.json`)
 *      produce `app_meta` seen-time stamps even without a dedicated
 *      repository surface — the bridge's conservative default.
 *   5. Multiple metafile writes batched together all reconcile without
 *      losing or duplicating rows — the watcher + bridge stay consistent
 *      under realistic editor-save patterns.
 *
 * Native-binding gate: `better-sqlite3` is an optional dependency (web
 * builds don't need it). If the native build is missing (CI image without
 * it) this test logs a SKIP and exits 0 — same pattern as
 * `@vibonitor/db`'s `schema-integration.smoke.ts`.
 */

import assert from "node:assert/strict";
import * as fsp from "node:fs/promises";
import { createRequire } from "node:module";
import * as os from "node:os";
import * as path from "node:path";

import {
  applyWatcherEventToRepositories,
  createRepositoryRegistry,
  migrateUp,
  migrations,
  openConnection,
  type BetterSqlite3Database,
  type ConnectionLoader,
  type DbHandle,
  type LoaderOptions,
  type RepositoryRegistry,
  type VibomonitorParsedWatchEvent,
} from "@vibonitor/db";

import {
  createVibomonitorMetafileWatcher,
  type VibomonitorMetafileChangeEvent,
  type VibomonitorMetafileWatcherHandle,
} from "../watcher";

// ─── harness helpers ──────────────────────────────────────────────────────

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitFor(
  predicate: () => boolean | Promise<boolean>,
  describe: () => string,
  timeoutMs = 3000,
  stepMs = 20
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await sleep(stepMs);
  }
  throw new Error(`waitFor timed out (${timeoutMs}ms): ${describe()}`);
}

/**
 * Build a `better-sqlite3` loader via `createRequire` so the native
 * module is resolved from this package's nearest `node_modules` tree —
 * same escape hatch `@vibonitor/db` uses for its own integration suite.
 */
function tryBuildSqliteLoader(): ConnectionLoader | undefined {
  type BetterSqliteCtor = new (
    file: string,
    options?: LoaderOptions
  ) => BetterSqlite3Database;
  try {
    const requireFromHere = createRequire(import.meta.url);
    const mod = requireFromHere("better-sqlite3") as {
      default?: BetterSqliteCtor;
    } & BetterSqliteCtor;
    const Database: BetterSqliteCtor = mod.default ?? (mod as BetterSqliteCtor);
    return (file: string, options: LoaderOptions) =>
      new Database(file, options);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.warn(
      `↳ skipping watcher-sqlite integration smoke: better-sqlite3 native binding unavailable (${message.split("\n")[0]})`
    );
    return undefined;
  }
}

async function tryOpenMemoryConnection(): Promise<DbHandle | undefined> {
  const loader = tryBuildSqliteLoader();
  if (!loader) return undefined;
  return openConnection({ path: ":memory:", loader });
}

/**
 * Per-test workspace: tmp root with `.vibomonitor/` seeded, an
 * in-memory SQLite handle with every migration applied, a repository
 * registry with one seeded project row, and a chokidar-backed parsed
 * watcher wired through the production bridge. The returned `cleanup`
 * tears the whole stack down in the correct order.
 */
interface Harness {
  root: string;
  vibo: string;
  projectId: string;
  registry: RepositoryRegistry;
  watcher: VibomonitorMetafileWatcherHandle;
  /** Resolves once every queued bridge write has settled. */
  drain(): Promise<void>;
  cleanup(): Promise<void>;
}

interface MakeHarnessOptions {
  projectId?: string;
  /**
   * Fixed clock for the bridge. Matters for `today.md` delete events —
   * the bridge resolves the row to drop via this clock when no
   * frontmatter date is available, so a test that pins the write date
   * via frontmatter must also pin the clock to the same calendar day
   * for deletes to hit.
   */
  now?: () => Date;
}

async function makeHarness(
  loader: ConnectionLoader,
  optsOrProjectId: string | MakeHarnessOptions = {}
): Promise<Harness> {
  const options: MakeHarnessOptions =
    typeof optsOrProjectId === "string"
      ? { projectId: optsOrProjectId }
      : optsOrProjectId;
  const projectId = options.projectId ?? "proj-a";
  const now = options.now;
  const root = await fsp.mkdtemp(
    path.join(os.tmpdir(), "vibo-watch-sqlite-")
  );
  const vibo = path.join(root, ".vibomonitor");
  await fsp.mkdir(vibo, { recursive: true });

  const handle = await openConnection({ path: ":memory:", loader });
  await migrateUp({ driver: handle.driver, migrations });
  const registry = createRepositoryRegistry(handle.driver);
  await registry.projects.insert({
    id: projectId,
    title: "Watcher integration",
    path: "/watcher-integration",
    position: 0,
  });

  // Track pending bridge writes so tests can deterministically wait for
  // the SQLite projection to catch up after the watcher fires. Without
  // this handle we'd have to sleep-poll every assertion, which is both
  // slow and racy.
  const pending = new Set<Promise<void>>();

  const watcher = createVibomonitorMetafileWatcher({
    workspaceRoot: root,
    debounceMs: 40,
    stabilityThresholdMs: 20,
    onChange: (event: VibomonitorMetafileChangeEvent) => {
      // Forward the parsed event straight into the production bridge.
      // The bridge's `VibomonitorParsedWatchEvent` is structurally a
      // subset (no `kind` field), so the cast is safe — the bridge only
      // looks at `basename` / `relPath` / `payload.kind`.
      const bridgeEvent: VibomonitorParsedWatchEvent = {
        type: event.type,
        absPath: event.absPath,
        relPath: event.relPath,
        basename: event.basename,
        payload: event.payload,
        parseError: event.parseError,
      };
      const write = applyWatcherEventToRepositories(bridgeEvent, {
        appMeta: registry.appMeta,
        treeNodes: registry.treeNodes,
        manifests: registry.manifests,
        dailyNotes: registry.dailyNotes,
        syncBaseSnapshots: registry.syncBaseSnapshots,
        terminalSessions: registry.terminalSessions,
      }, {
        projectTreeNodeId: projectId,
        ...(now ? { now } : {}),
      });
      pending.add(write);
      void write.finally(() => {
        pending.delete(write);
      });
    },
  });
  await watcher.ready();

  async function drain(): Promise<void> {
    // Let chokidar settle any currently-debounced raw event and fire
    // parses, then drain every parse + bridge write that resulted.
    watcher.flush();
    await watcher.waitForIdle();
    while (pending.size > 0) {
      await Promise.allSettled(Array.from(pending));
    }
  }

  async function cleanup(): Promise<void> {
    try {
      await watcher.close();
    } catch {
      // best-effort — chokidar can emit ENOENT during teardown on macOS
      // when the tmp tree has already been unlinked.
    }
    try {
      await handle.driver.close?.();
    } catch {
      // best-effort
    }
    await fsp.rm(root, { recursive: true, force: true });
  }

  return { root, vibo, projectId, registry, watcher, drain, cleanup };
}

// ─── tests ────────────────────────────────────────────────────────────────

async function testManifestLifecycleKeepsSqliteConsistent(
  loader: ConnectionLoader
): Promise<void> {
  const harness = await makeHarness(loader, "proj-manifest");
  try {
    const manifestPath = path.join(harness.vibo, "manifest.yml");

    // 1. create → scope + roadmap + manifest cache all light up.
    const initialYaml = [
      "version: 1",
      'northStar: "Reduce context-switching cost."',
      "principles:",
      '  - "Files are SSOT."',
      '  - "Pull/push are explicit."',
      'currentFocus: "Wire chokidar → SQLite."',
      'successMetric: "Index mirrors file SSOT."',
      "milestones:",
      '  - { id: "m-1", title: "Bridge", status: "doing" }',
      '  - { id: "m-2", title: "Hydration", status: "todo" }',
      "",
    ].join("\n");
    await fsp.writeFile(manifestPath, initialYaml);

    await waitFor(
      async () =>
        !!(await harness.registry.manifests.findByProject(harness.projectId)),
      () => "manifest.yml create did not propagate to the manifests cache"
    );
    await harness.drain();

    const cached = await harness.registry.manifests.findByProject(
      harness.projectId
    );
    assert.ok(cached, "manifest cache row should exist after create");
    assert.equal(
      cached?.data.northStar,
      "Reduce context-switching cost.",
      "manifest cache must reflect the file body verbatim"
    );
    assert.deepEqual(cached?.data.principles, [
      "Files are SSOT.",
      "Pull/push are explicit.",
    ]);

    const scope = await harness.registry.projectScope.findByProject(
      harness.projectId
    );
    assert.equal(
      scope?.data.currentFocus,
      "Wire chokidar → SQLite.",
      "scope view must mirror the manifest cache"
    );
    const roadmap = await harness.registry.roadmapMilestones.listByProject(
      harness.projectId
    );
    assert.deepEqual(
      roadmap.map((m) => `${m.id}:${m.status}`),
      ["m-1:doing", "m-2:todo"],
      "roadmap view must enumerate milestones from the cached manifest"
    );

    const stamp = await harness.registry.appMeta.get("watcher:manifest.yml");
    assert.ok(
      stamp,
      "app_meta should record a per-basename stamp for manifest.yml"
    );

    // 2. modify → cache is replaced, not appended.
    const nextYaml = [
      "version: 1",
      'northStar: "Rewritten north star."',
      "principles:",
      '  - "Readability first."',
      'currentFocus: "Durability."',
      'successMetric: "Feel."',
      "milestones:",
      '  - { id: "m-1", title: "Bridge", status: "done" }',
      '  - { id: "m-3", title: "Scope hydration", status: "doing" }',
      "",
    ].join("\n");
    await fsp.writeFile(manifestPath, nextYaml);

    await waitFor(
      async () => {
        const row = await harness.registry.manifests.findByProject(
          harness.projectId
        );
        return row?.data.northStar === "Rewritten north star.";
      },
      () => "manifest.yml modify did not replace the cache payload"
    );
    await harness.drain();

    const postModify = await harness.registry.manifests.findByProject(
      harness.projectId
    );
    assert.equal(postModify?.data.currentFocus, "Durability.");
    const postModifyRoadmap = await harness.registry.roadmapMilestones.listByProject(
      harness.projectId
    );
    assert.deepEqual(
      postModifyRoadmap.map((m) => `${m.id}:${m.status}`),
      ["m-1:done", "m-3:doing"],
      "roadmap view must reflect the replacement payload, not the union"
    );

    // 3. delete → cache + composed views all vanish.
    await fsp.rm(manifestPath);
    await waitFor(
      async () =>
        (await harness.registry.manifests.findByProject(harness.projectId)) ===
        undefined,
      () => "manifest.yml delete did not clear the cache row"
    );
    await harness.drain();

    assert.equal(
      await harness.registry.projectScope.findByProject(harness.projectId),
      undefined,
      "scope view must be empty after manifest.yml delete"
    );
    assert.deepEqual(
      await harness.registry.roadmapMilestones.listByProject(harness.projectId),
      [],
      "roadmap view must be empty after manifest.yml delete"
    );
  } finally {
    await harness.cleanup();
  }
}

async function testTodayMarkdownRoundtripsThroughSqlite(
  loader: ConnectionLoader
): Promise<void> {
  // Pin the clock so today.md delete (which falls back to the clock when
  // no frontmatter is readable) targets the same date the create pinned
  // via frontmatter. Without this, a delete would try to clear a row
  // under the real-world date and the seeded row would survive.
  const harness = await makeHarness(loader, {
    projectId: "proj-today",
    now: () => new Date("2030-06-15T00:00:00.000Z"),
  });
  try {
    const todayPath = path.join(harness.vibo, "today.md");

    // Pin the date via frontmatter so the test is independent of the
    // host clock / timezone — the bridge respects the frontmatter date
    // whenever one is present.
    const initial = [
      "---",
      'date: "2030-06-15"',
      "---",
      "# Today",
      "",
      "- wire chokidar → sqlite",
      "- verify index consistency",
      "",
    ].join("\n");
    await fsp.writeFile(todayPath, initial);

    await waitFor(
      async () =>
        !!(await harness.registry.dailyNotes.findByDate("2030-06-15")),
      () => "today.md create did not seed a daily-note row"
    );
    await harness.drain();

    const first = await harness.registry.dailyNotes.findByDate("2030-06-15");
    assert.ok(first, "daily-note row should exist after today.md create");
    assert.ok(
      first?.markdown.includes("- wire chokidar"),
      "cached markdown must include the body written to disk"
    );
    assert.equal(
      first?.briefing,
      null,
      "fresh daily-note row should have no briefing yet"
    );

    // Seed a briefing the way the AI path would — the subsequent modify
    // must not silently clobber it.
    await harness.registry.dailyNotes.update("2030-06-15", {
      briefing: "Ship the watcher bridge.",
    });

    const modified = [
      "---",
      'date: "2030-06-15"',
      "---",
      "# Today (rev 2)",
      "",
      "- rewrote body",
      "",
    ].join("\n");
    await fsp.writeFile(todayPath, modified);

    await waitFor(
      async () => {
        const row = await harness.registry.dailyNotes.findByDate("2030-06-15");
        return row?.markdown.includes("(rev 2)") ?? false;
      },
      () => "today.md modify did not replace the cached markdown"
    );
    await harness.drain();

    const afterModify = await harness.registry.dailyNotes.findByDate(
      "2030-06-15"
    );
    assert.ok(
      afterModify?.markdown.includes("- rewrote body"),
      "modify must persist the new body"
    );
    assert.equal(
      afterModify?.briefing,
      "Ship the watcher bridge.",
      "briefing must survive a body-only modify (independently-writable field)"
    );

    // Delete drops the row entirely.
    await fsp.rm(todayPath);
    await waitFor(
      async () =>
        (await harness.registry.dailyNotes.findByDate("2030-06-15")) ===
        undefined,
      () => "today.md delete did not clear the daily-note row"
    );
    await harness.drain();
  } finally {
    await harness.cleanup();
  }
}

async function testSideFilesStampAppMeta(
  loader: ConnectionLoader
): Promise<void> {
  const harness = await makeHarness(loader, "proj-side");
  try {
    const now = "2030-06-15T00:00:00.000Z";
    const actionItems = [
      {
        id: "a-1",
        text: "first",
        done: false,
        createdAt: now,
        updatedAt: now,
      },
    ];
    await fsp.writeFile(
      path.join(harness.vibo, "action-items.json"),
      JSON.stringify(actionItems)
    );
    await fsp.writeFile(
      path.join(harness.vibo, "challenges.json"),
      JSON.stringify({ items: [] })
    );

    await waitFor(
      async () =>
        !!(await harness.registry.appMeta.get("watcher:action-items.json")) &&
        !!(await harness.registry.appMeta.get("watcher:challenges.json")),
      () => "side metafile writes did not stamp app_meta"
    );
    await harness.drain();

    const itemsStamp = await harness.registry.appMeta.get(
      "watcher:action-items.json"
    );
    const challengesStamp = await harness.registry.appMeta.get(
      "watcher:challenges.json"
    );
    assert.ok(
      itemsStamp?.value.includes('"basename":"action-items.json"'),
      "action-items.json stamp must embed the event basename"
    );
    assert.ok(
      challengesStamp?.value.includes('"basename":"challenges.json"'),
      "challenges.json stamp must embed the event basename"
    );
  } finally {
    await harness.cleanup();
  }
}

async function testParallelWritesAllReconcile(
  loader: ConnectionLoader
): Promise<void> {
  const harness = await makeHarness(loader, {
    projectId: "proj-parallel",
    now: () => new Date("2031-01-01T00:00:00.000Z"),
  });
  try {
    const manifestPath = path.join(harness.vibo, "manifest.yml");
    const todayPath = path.join(harness.vibo, "today.md");
    const actionPath = path.join(harness.vibo, "action-items.json");

    // All three writes fire together, mimicking an editor saving a set
    // of related files. Each goes through its own bridge branch but
    // shares the single chokidar watcher.
    await Promise.all([
      fsp.writeFile(
        manifestPath,
        [
          "version: 1",
          'northStar: "Batch consistency."',
          "principles: []",
          'currentFocus: "Parallel watcher saves."',
          'successMetric: "No row drift."',
          "milestones: []",
          "",
        ].join("\n")
      ),
      fsp.writeFile(
        todayPath,
        [
          "---",
          'date: "2031-01-01"',
          "---",
          "# Parallel",
          "",
          "- one",
          "",
        ].join("\n")
      ),
      fsp.writeFile(
        actionPath,
        JSON.stringify([
          {
            id: "p-1",
            text: "parallel",
            done: false,
            createdAt: "2031-01-01T00:00:00.000Z",
            updatedAt: "2031-01-01T00:00:00.000Z",
          },
        ])
      ),
    ]);

    await waitFor(
      async () => {
        const manifest = await harness.registry.manifests.findByProject(
          harness.projectId
        );
        const note = await harness.registry.dailyNotes.findByDate("2031-01-01");
        const actionStamp = await harness.registry.appMeta.get(
          "watcher:action-items.json"
        );
        return !!manifest && !!note && !!actionStamp;
      },
      () => "parallel writes did not all reconcile into SQLite"
    );
    await harness.drain();

    const manifest = await harness.registry.manifests.findByProject(
      harness.projectId
    );
    assert.equal(manifest?.data.currentFocus, "Parallel watcher saves.");

    const note = await harness.registry.dailyNotes.findByDate("2031-01-01");
    assert.ok(
      note?.markdown.includes("# Parallel"),
      "daily-note cache must reflect the parallel today.md write"
    );

    const stamp = await harness.registry.appMeta.get(
      "watcher:action-items.json"
    );
    assert.ok(stamp, "action-items.json must stamp app_meta alongside the rest");

    // One more assertion: deleting one file must not cascade across the
    // others. The index must remain internally consistent under partial
    // cleanup — a common reality in git checkouts.
    await fsp.rm(actionPath);
    await waitFor(
      async () => {
        // `delete` events re-stamp app_meta; look at the embedded type.
        const after = await harness.registry.appMeta.get(
          "watcher:action-items.json"
        );
        return after?.value.includes('"event":"delete"') ?? false;
      },
      () => "action-items.json delete did not update app_meta"
    );
    await harness.drain();

    // Manifest + today rows must still be present after the side-file
    // delete — proving the bridge branches are isolated per basename.
    assert.ok(
      await harness.registry.manifests.findByProject(harness.projectId),
      "manifest cache must survive an unrelated side-file delete"
    );
    assert.ok(
      await harness.registry.dailyNotes.findByDate("2031-01-01"),
      "daily-note cache must survive an unrelated side-file delete"
    );
  } finally {
    await harness.cleanup();
  }
}

async function testRoadmapYmlCachesEntriesInAppMeta(
  loader: ConnectionLoader
): Promise<void> {
  const harness = await makeHarness(loader, "proj-roadmap");
  try {
    const roadmapPath = path.join(harness.vibo, "roadmap.yml");

    const roadmapYaml = [
      "version: 1",
      "entries:",
      "  - id: ng-1",
      "    title: Real-time multi-user collaboration",
      "    rationale_for_deferral: Scope too large for MVP",
      "  - id: ng-2",
      "    title: Plugin API",
      "    rationale_for_deferral: Needs marketplace design first",
      "",
    ].join("\n");
    await fsp.writeFile(roadmapPath, roadmapYaml);

    await waitFor(
      async () => !!(await harness.registry.appMeta.get("watcher:roadmap.yml")),
      () => "roadmap.yml create did not stamp app_meta"
    );
    await harness.drain();

    const stamp = await harness.registry.appMeta.get("watcher:roadmap.yml");
    assert.ok(
      stamp?.value.includes('"basename":"roadmap.yml"'),
      "app_meta stamp must embed the event basename"
    );

    const entriesRow = await harness.registry.appMeta.get(
      "watcher:roadmap.yml:entries"
    );
    assert.ok(
      entriesRow,
      "roadmap.yml create must cache entries in app_meta under watcher:roadmap.yml:entries"
    );
    const cached = JSON.parse(entriesRow.value) as {
      version: number;
      entries: Array<{ id: string; title: string }>;
    };
    assert.equal(cached.version, 1);
    assert.equal(cached.entries.length, 2);
    assert.equal(cached.entries[0]?.id, "ng-1");
    assert.equal(
      cached.entries[0]?.title,
      "Real-time multi-user collaboration"
    );
    assert.equal(cached.entries[1]?.id, "ng-2");

    // Delete should clear the entries cache row.
    await fsp.rm(roadmapPath);
    await waitFor(
      async () => {
        const after = await harness.registry.appMeta.get(
          "watcher:roadmap.yml"
        );
        return after?.value.includes('"event":"delete"') ?? false;
      },
      () => "roadmap.yml delete did not update app_meta stamp"
    );
    await harness.drain();

    const afterDelete = await harness.registry.appMeta.get(
      "watcher:roadmap.yml:entries"
    );
    assert.equal(
      afterDelete,
      undefined,
      "roadmap.yml delete must clear the entries cache row"
    );
  } finally {
    await harness.cleanup();
  }
}

// ─── runner ───────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  const probe = await tryOpenMemoryConnection();
  if (!probe) {
    // Match the `schema-integration.smoke.ts` behaviour: exit 0 so CI
    // without the native binding stays green. The warn was already
    // printed inside `tryBuildSqliteLoader`.
    process.stdout.write(
      "watcher-sqlite-integration smoke: SKIPPED (native binding missing)\n"
    );
    return;
  }
  // We re-open a fresh connection per test inside `makeHarness`, so
  // close the probe handle — its only job was to confirm the binding.
  await probe.driver.close?.();

  const loader = tryBuildSqliteLoader();
  if (!loader) {
    throw new Error(
      "internal: probe succeeded but loader build failed on retry"
    );
  }

  const cases: Array<{
    name: string;
    fn: (loader: ConnectionLoader) => Promise<void>;
  }> = [
    {
      name: "manifest.yml lifecycle keeps SQLite consistent",
      fn: testManifestLifecycleKeepsSqliteConsistent,
    },
    {
      name: "today.md round-trips through the daily_note cache",
      fn: testTodayMarkdownRoundtripsThroughSqlite,
    },
    {
      name: "side metafiles stamp app_meta",
      fn: testSideFilesStampAppMeta,
    },
    {
      name: "parallel writes all reconcile into SQLite",
      fn: testParallelWritesAllReconcile,
    },
    {
      name: "roadmap.yml caches entries in app_meta",
      fn: testRoadmapYmlCachesEntriesInAppMeta,
    },
  ];
  for (const entry of cases) {
    await entry.fn(loader);
    process.stdout.write(`  ok  ${entry.name}\n`);
  }
  process.stdout.write(
    `\nwatcher-sqlite-integration smoke: ${cases.length} passed\n`
  );
}

main().catch((err) => {
  process.stderr.write(
    `watcher-sqlite-integration smoke failed: ${err?.stack ?? err}\n`
  );
  process.exit(1);
});

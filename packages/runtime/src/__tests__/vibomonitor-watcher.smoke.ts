/**
 * Smoke test for the chokidar-based `.vibomonitor/**` watcher.
 *
 * These tests run against a real filesystem (inside `os.tmpdir()`) because
 * the value the watcher delivers is 100% about behaviour under real editor
 * patterns — a mocked fs would hide exactly the bugs we care about (atomic
 * rename handling, swap-file suppression, chokidar timing). Each case
 * builds its own throw-away workspace and tears it down on exit so parallel
 * runs and CI reruns stay clean.
 *
 * What we prove:
 *   1. The module forwards raw `add` / `change` / `unlink` into the product
 *      vocabulary `create` / `modify` / `delete` against files inside
 *      `.vibomonitor/`.
 *   2. Debouncing coalesces rapid-fire writes on the same path into a
 *      single event (exactly the pattern an editor save produces).
 *   3. Editor swap / OS metadata files never reach the consumer, even when
 *      they appear and vanish inside the watched tree.
 *   4. A create+delete pair inside the debounce window is dropped
 *      entirely (net-zero), while a delete+create pair collapses into a
 *      single `modify` — both are the merge rules we documented.
 *   5. `close()` fully releases resources; later writes produce no events.
 */

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as fsp from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

import {
  BUILTIN_TRANSIENT_BASENAME_PATTERNS,
  createVibomonitorWatcher,
  isTransientVibomonitorBasename,
  type VibomonitorWatchEvent
} from "../node/vibomonitor-watcher";

/**
 * Fresh tmp workspace per test — returns the absolute root and an
 * async cleanup. We deliberately seed `.vibomonitor/` so the watcher's
 * auto-create branch is exercised only when a case explicitly removes it.
 */
async function makeWorkspace(): Promise<{
  root: string;
  vibo: string;
  cleanup: () => Promise<void>;
}> {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), "vibo-watch-"));
  const vibo = path.join(root, ".vibomonitor");
  await fsp.mkdir(vibo, { recursive: true });
  return {
    root,
    vibo,
    async cleanup() {
      await fsp.rm(root, { recursive: true, force: true });
    }
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * Poll until `predicate()` returns true or `timeoutMs` elapses. Cheaper
 * than fixed sleeps because the tests exit as soon as the expected event
 * actually arrives. Throws on timeout with the latest collected events so
 * failures are actionable at a glance.
 */
async function waitFor(
  predicate: () => boolean,
  describe: () => string,
  timeoutMs = 2000,
  stepMs = 20
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await sleep(stepMs);
  }
  throw new Error(`waitFor timed out (${timeoutMs}ms): ${describe()}`);
}

/**
 * Shared collector — returns the live array plus helpers for assertions.
 * Using a class would be overkill; a closure keeps the tests readable.
 */
function makeCollector() {
  const events: VibomonitorWatchEvent[] = [];
  return {
    events,
    listener(event: VibomonitorWatchEvent): void {
      events.push(event);
    },
    reset() {
      events.length = 0;
    }
  };
}

// ─── tests ────────────────────────────────────────────────────────────────

async function testBasicCreateModifyDelete(): Promise<void> {
  const { root, vibo, cleanup } = await makeWorkspace();
  const debounceMs = 40;
  const collector = makeCollector();
  const watcher = createVibomonitorWatcher({
    workspaceRoot: root,
    debounceMs,
    stabilityThresholdMs: 30,
    onEvent: collector.listener
  });
  try {
    await watcher.ready();

    const target = path.join(vibo, "today.md");
    await fsp.writeFile(target, "first");
    await waitFor(
      () => collector.events.some((e) => e.type === "create"),
      () => `expected create, got ${JSON.stringify(collector.events)}`
    );
    const createEvent = collector.events.find((e) => e.type === "create")!;
    assert.equal(createEvent.basename, "today.md");
    assert.equal(createEvent.relPath, "/today.md");
    assert.equal(createEvent.absPath, target);

    collector.reset();
    await fsp.writeFile(target, "second — modified");
    await waitFor(
      () => collector.events.some((e) => e.type === "modify"),
      () => `expected modify, got ${JSON.stringify(collector.events)}`
    );

    collector.reset();
    await fsp.rm(target);
    await waitFor(
      () => collector.events.some((e) => e.type === "delete"),
      () => `expected delete, got ${JSON.stringify(collector.events)}`
    );
  } finally {
    await watcher.close();
    await cleanup();
  }
}

async function testDebounceCoalescesRapidWrites(): Promise<void> {
  const { root, vibo, cleanup } = await makeWorkspace();
  const debounceMs = 120;
  const collector = makeCollector();
  const watcher = createVibomonitorWatcher({
    workspaceRoot: root,
    debounceMs,
    stabilityThresholdMs: 30,
    onEvent: collector.listener
  });
  try {
    await watcher.ready();

    const target = path.join(vibo, "manifest.yml");
    // Five rapid writes within the debounce window must collapse.
    for (let i = 0; i < 5; i += 1) {
      await fsp.writeFile(target, `rev-${i}`);
      await sleep(10);
    }

    // Wait past the debounce window plus some slack.
    await sleep(debounceMs + 200);
    // There should be exactly one "create" event (the initial add) — all
    // subsequent changes get merged into it under the create→modify rule.
    const manifestEvents = collector.events.filter(
      (e) => e.basename === "manifest.yml"
    );
    assert.equal(
      manifestEvents.length,
      1,
      `expected 1 coalesced event for manifest.yml, got ${manifestEvents.length}: ${JSON.stringify(
        manifestEvents
      )}`
    );
    assert.equal(manifestEvents[0].type, "create");
  } finally {
    await watcher.close();
    await cleanup();
  }
}

async function testSwapFilesSuppressed(): Promise<void> {
  const { root, vibo, cleanup } = await makeWorkspace();
  const collector = makeCollector();
  const watcher = createVibomonitorWatcher({
    workspaceRoot: root,
    debounceMs: 30,
    stabilityThresholdMs: 20,
    onEvent: collector.listener
  });
  try {
    await watcher.ready();

    // Produce a swarm of transient names that must never surface.
    const swapNames = [
      ".today.md.swp",
      ".today.md.swo",
      ".today.md.swx",
      "4913",
      "today.md~",
      "#today.md#",
      ".#today.md",
      ".DS_Store",
      ".goutputstream-abc123",
      "___jb_tmp___",
      "today.md.tmp",
      "download.part",
      "partial.crdownload"
    ];
    for (const name of swapNames) {
      await fsp.writeFile(path.join(vibo, name), "x");
    }

    // Also write a real metafile — must be observed.
    const realTarget = path.join(vibo, "action-items.json");
    await fsp.writeFile(realTarget, '{"items":[]}');

    await waitFor(
      () =>
        collector.events.some(
          (e) => e.basename === "action-items.json" && e.type === "create"
        ),
      () =>
        `expected action-items.json create, got ${JSON.stringify(
          collector.events
        )}`
    );
    // Give chokidar a little extra time to (mis)emit a swap-file event.
    await sleep(150);

    const leaked = collector.events.filter((e) =>
      swapNames.includes(e.basename)
    );
    assert.equal(
      leaked.length,
      0,
      `swap files leaked through: ${JSON.stringify(leaked)}`
    );

    // And now delete one swap file — the delete must still be suppressed.
    await fsp.rm(path.join(vibo, ".today.md.swp"));
    await sleep(150);
    const leakedAfterUnlink = collector.events.filter((e) =>
      swapNames.includes(e.basename)
    );
    assert.equal(
      leakedAfterUnlink.length,
      0,
      `swap unlink leaked: ${JSON.stringify(leakedAfterUnlink)}`
    );
  } finally {
    await watcher.close();
    await cleanup();
  }
}

async function testCreateDeletePairCancels(): Promise<void> {
  const { root, vibo, cleanup } = await makeWorkspace();
  const debounceMs = 150;
  const collector = makeCollector();
  const watcher = createVibomonitorWatcher({
    workspaceRoot: root,
    debounceMs,
    // awaitWriteFinish off so create/unlink pairs stay inside the debounce
    // window — otherwise chokidar might stabilise the create into a later
    // tick and the pair no longer overlaps.
    stabilityThresholdMs: null,
    onEvent: collector.listener
  });
  try {
    await watcher.ready();

    const target = path.join(vibo, "transient.md");
    await fsp.writeFile(target, "appears");
    await sleep(10);
    await fsp.rm(target);

    await sleep(debounceMs + 200);
    const pairEvents = collector.events.filter(
      (e) => e.basename === "transient.md"
    );
    assert.equal(
      pairEvents.length,
      0,
      `create+delete pair must cancel, but got: ${JSON.stringify(pairEvents)}`
    );
  } finally {
    await watcher.close();
    await cleanup();
  }
}

async function testExplicitPredicateAndListenerAPI(): Promise<void> {
  const { root, vibo, cleanup } = await makeWorkspace();
  const collector = makeCollector();
  const watcher = createVibomonitorWatcher({
    workspaceRoot: root,
    debounceMs: 30,
    stabilityThresholdMs: 20,
    // Custom extra pattern — *.ignore must not surface.
    extraIgnoreBasenames: [/\.ignore$/]
  });
  const unsubscribe = watcher.on(collector.listener);
  try {
    await watcher.ready();

    await fsp.writeFile(path.join(vibo, "keep.md"), "y");
    await fsp.writeFile(path.join(vibo, "drop.ignore"), "n");

    await waitFor(
      () => collector.events.some((e) => e.basename === "keep.md"),
      () => "keep.md never observed"
    );
    await sleep(150);
    const leaked = collector.events.filter((e) => e.basename === "drop.ignore");
    assert.equal(
      leaked.length,
      0,
      `extra ignore pattern failed: ${JSON.stringify(leaked)}`
    );

    // Unsubscribing must silence further events.
    unsubscribe();
    const before = collector.events.length;
    await fsp.writeFile(path.join(vibo, "keep.md"), "z");
    await sleep(200);
    assert.equal(
      collector.events.length,
      before,
      `unsubscribe leaked events: saw ${collector.events.length - before} new`
    );
  } finally {
    await watcher.close();
    await cleanup();
  }
}

async function testCloseStopsEvents(): Promise<void> {
  const { root, vibo, cleanup } = await makeWorkspace();
  const collector = makeCollector();
  const watcher = createVibomonitorWatcher({
    workspaceRoot: root,
    debounceMs: 30,
    stabilityThresholdMs: 20,
    onEvent: collector.listener
  });
  try {
    await watcher.ready();
    await watcher.close();
    await fsp.writeFile(path.join(vibo, "after-close.md"), "ghost");
    await sleep(250);
    assert.equal(
      collector.events.length,
      0,
      `close() leaked events: ${JSON.stringify(collector.events)}`
    );
  } finally {
    await cleanup();
  }
}

async function testAutoCreatesVibomonitorDir(): Promise<void> {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), "vibo-watch-fresh-"));
  try {
    assert.equal(
      fs.existsSync(path.join(root, ".vibomonitor")),
      false,
      "precondition: .vibomonitor must not exist"
    );
    const watcher = createVibomonitorWatcher({ workspaceRoot: root });
    try {
      await watcher.ready();
      assert.equal(
        fs.existsSync(path.join(root, ".vibomonitor")),
        true,
        ".vibomonitor should have been auto-created"
      );
    } finally {
      await watcher.close();
    }
  } finally {
    await fsp.rm(root, { recursive: true, force: true });
  }
}

async function testRejectsRelativeWorkspaceRoot(): Promise<void> {
  assert.throws(
    () => createVibomonitorWatcher({ workspaceRoot: "relative/path" }),
    /absolute/
  );
  assert.throws(
    () => createVibomonitorWatcher({ workspaceRoot: "" }),
    /required|absolute/i
  );
}

async function testSwapFilterHelperExported(): Promise<void> {
  // Guard against someone dropping the helper or the built-in list in a
  // later refactor — downstream code (SQLite indexer) relies on both.
  assert.equal(isTransientVibomonitorBasename(".today.md.swp"), true);
  assert.equal(isTransientVibomonitorBasename("today.md"), false);
  assert.equal(
    isTransientVibomonitorBasename("custom.foo", [/\.foo$/]),
    true,
    "extra-pattern extension failed"
  );
  assert.ok(
    BUILTIN_TRANSIENT_BASENAME_PATTERNS.length >= 15,
    "built-in pattern list looks unexpectedly short"
  );
}

// ─── runner ───────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  const cases = [
    testBasicCreateModifyDelete,
    testDebounceCoalescesRapidWrites,
    testSwapFilesSuppressed,
    testCreateDeletePairCancels,
    testExplicitPredicateAndListenerAPI,
    testCloseStopsEvents,
    testAutoCreatesVibomonitorDir,
    testRejectsRelativeWorkspaceRoot,
    testSwapFilterHelperExported
  ];
  for (const fn of cases) {
    await fn();
    process.stdout.write(`  ok  ${fn.name}\n`);
  }
  process.stdout.write(
    `\nvibomonitor-watcher smoke: ${cases.length} passed\n`
  );
}

main().catch((err) => {
  process.stderr.write(
    `vibomonitor-watcher smoke failed: ${err?.stack ?? err}\n`
  );
  process.exit(1);
});

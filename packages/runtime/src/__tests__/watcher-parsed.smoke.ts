/**
 * Smoke test for the parsed-payload `.vibomonitor/*` watcher.
 *
 * Like the raw-watcher smoke test, we run against a real filesystem inside
 * `os.tmpdir()` because every bug we care about (YAML corner cases, YAML
 * frontmatter splitting, Zod validation under racey mid-write reads,
 * session-path extraction) only manifests end-to-end. Each test owns its
 * own workspace and cleans up on exit so reruns and parallelism stay
 * green.
 *
 * What we prove:
 *   1. `classifyVibomonitorPath` covers every branch of the kind union.
 *   2. A `manifest.yml` write surfaces a parsed `Manifest` payload.
 *   3. `action-items.json` parses in both raw-array and `{items: []}`
 *      shapes.
 *   4. Invalid JSON / YAML surfaces a structured `parseError`, never
 *      throws, and `payload` is `null`.
 *   5. A `delete` event carries `payload: null` and `parseError: null`.
 *   6. A briefing filename extracts its `date` from the basename.
 *   7. `today.md` frontmatter is split: with and without `---` block.
 *   8. `includeUnknown: false` suppresses unknown-kind events.
 */

import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

import {
  classifyVibomonitorPath,
  createVibomonitorMetafileWatcher,
  extractBriefingDate,
  extractSessionIdFromRelPath,
  extractSyncBaseEntityId,
  type VibomonitorMetafileChangeEvent,
} from "../watcher";

async function makeWorkspace(): Promise<{
  root: string;
  vibo: string;
  cleanup: () => Promise<void>;
}> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "vibo-parsed-"));
  const vibo = path.join(root, ".vibomonitor");
  await fs.mkdir(vibo, { recursive: true });
  return {
    root,
    vibo,
    async cleanup() {
      await fs.rm(root, { recursive: true, force: true });
    },
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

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

function makeCollector() {
  const events: VibomonitorMetafileChangeEvent[] = [];
  return {
    events,
    listener(event: VibomonitorMetafileChangeEvent): void {
      events.push(event);
    },
    reset() {
      events.length = 0;
    },
  };
}

// ─── tests ────────────────────────────────────────────────────────────────

async function testClassifyAllKinds(): Promise<void> {
  assert.equal(
    classifyVibomonitorPath("/manifest.yml", "manifest.yml"),
    "manifest"
  );
  assert.equal(classifyVibomonitorPath("/today.md", "today.md"), "today");
  assert.equal(
    classifyVibomonitorPath("/action-items.json", "action-items.json"),
    "action_items"
  );
  assert.equal(
    classifyVibomonitorPath("/challenges.json", "challenges.json"),
    "challenges"
  );
  assert.equal(
    classifyVibomonitorPath("/roadmap.yml", "roadmap.yml"),
    "roadmap"
  );
  assert.equal(
    classifyVibomonitorPath("/briefings/2026-04-22.md", "2026-04-22.md"),
    "briefing"
  );
  assert.equal(
    classifyVibomonitorPath("/.sync/issue-42.base.md", "issue-42.base.md"),
    "sync_base"
  );
  assert.equal(
    classifyVibomonitorPath("/.sessions/abc/scrollback.log", "scrollback.log"),
    "session"
  );
  assert.equal(classifyVibomonitorPath("/weird.foo", "weird.foo"), "unknown");

  // Leading slash tolerated either way.
  assert.equal(
    classifyVibomonitorPath("briefings/2026-04-22.md", "2026-04-22.md"),
    "briefing"
  );

  // Entity id extraction.
  assert.equal(
    extractSyncBaseEntityId("issue-42.base.md"),
    "issue-42",
    "sync base entity id stripping failed"
  );
  assert.equal(extractSyncBaseEntityId("no-suffix.md"), "no-suffix.md");

  // Session id extraction.
  assert.equal(
    extractSessionIdFromRelPath("/.sessions/term-42/history.txt"),
    "term-42"
  );
  assert.equal(extractSessionIdFromRelPath("/.sessions/"), null);
  assert.equal(extractSessionIdFromRelPath("/today.md"), null);

  // Briefing date helper.
  assert.equal(extractBriefingDate("2026-04-22.md"), "2026-04-22");
  assert.equal(extractBriefingDate("not-a-date.md"), "");
}

async function testManifestCreateParses(): Promise<void> {
  const { root, vibo, cleanup } = await makeWorkspace();
  const collector = makeCollector();
  const watcher = createVibomonitorMetafileWatcher({
    workspaceRoot: root,
    debounceMs: 40,
    stabilityThresholdMs: 30,
    onChange: collector.listener,
  });
  try {
    await watcher.ready();
    const manifest = [
      "version: 1",
      'northStar: "Ship MVP"',
      "principles:",
      '  - "Readability first"',
      'currentFocus: "Watcher"',
      'successMetric: "feel"',
      "milestones: []",
      "",
    ].join("\n");
    await fs.writeFile(path.join(vibo, "manifest.yml"), manifest);

    await waitFor(
      () =>
        collector.events.some(
          (e) => e.kind === "manifest" && e.type === "create"
        ),
      () => `no manifest event: ${JSON.stringify(collector.events)}`
    );
    await watcher.waitForIdle();

    const event = collector.events.find((e) => e.kind === "manifest")!;
    assert.equal(event.parseError, null, "manifest parse error should be null");
    assert.ok(event.payload, "manifest payload should be set");
    assert.equal(event.payload!.kind, "manifest");
    if (event.payload!.kind === "manifest") {
      assert.equal(event.payload!.data.northStar, "Ship MVP");
      assert.deepEqual(event.payload!.data.principles, ["Readability first"]);
      assert.equal(event.payload!.data.currentFocus, "Watcher");
    }
  } finally {
    await watcher.close();
    await cleanup();
  }
}

async function testActionItemsArrayAndObjectShapes(): Promise<void> {
  const { root, vibo, cleanup } = await makeWorkspace();
  const collector = makeCollector();
  const watcher = createVibomonitorMetafileWatcher({
    workspaceRoot: root,
    debounceMs: 40,
    stabilityThresholdMs: 30,
    onChange: collector.listener,
  });
  try {
    await watcher.ready();

    const now = "2026-04-22T00:00:00.000Z";
    const itemA = {
      id: "a",
      text: "first",
      done: false,
      createdAt: now,
      updatedAt: now,
    };
    const itemB = {
      id: "b",
      text: "second",
      done: true,
      createdAt: now,
      updatedAt: now,
    };

    // Raw-array shape.
    await fs.writeFile(
      path.join(vibo, "action-items.json"),
      JSON.stringify([itemA])
    );
    await waitFor(
      () => collector.events.some((e) => e.kind === "action_items"),
      () => "no action_items create event"
    );
    await watcher.waitForIdle();
    let event = collector.events.find((e) => e.kind === "action_items")!;
    assert.equal(event.parseError, null);
    if (event.payload?.kind === "action_items") {
      assert.equal(event.payload.items.length, 1);
      assert.equal(event.payload.items[0].id, "a");
    } else {
      assert.fail("expected action_items payload");
    }

    collector.reset();
    // `{ items: [...] }` shape — modify.
    await fs.writeFile(
      path.join(vibo, "action-items.json"),
      JSON.stringify({ items: [itemA, itemB] })
    );
    await waitFor(
      () =>
        collector.events.some(
          (e) => e.kind === "action_items" && e.type === "modify"
        ),
      () => `no action_items modify event: ${JSON.stringify(collector.events)}`
    );
    await watcher.waitForIdle();
    event = collector.events.find(
      (e) => e.kind === "action_items" && e.type === "modify"
    )!;
    assert.equal(event.parseError, null);
    if (event.payload?.kind === "action_items") {
      assert.equal(event.payload.items.length, 2);
      assert.equal(event.payload.items[1].id, "b");
    } else {
      assert.fail("expected action_items payload on modify");
    }
  } finally {
    await watcher.close();
    await cleanup();
  }
}

async function testInvalidJsonProducesParseError(): Promise<void> {
  const { root, vibo, cleanup } = await makeWorkspace();
  const collector = makeCollector();
  const watcher = createVibomonitorMetafileWatcher({
    workspaceRoot: root,
    debounceMs: 40,
    stabilityThresholdMs: 30,
    onChange: collector.listener,
  });
  try {
    await watcher.ready();
    await fs.writeFile(
      path.join(vibo, "challenges.json"),
      "{this is not valid JSON"
    );
    await waitFor(
      () => collector.events.some((e) => e.kind === "challenges"),
      () => "no challenges event"
    );
    await watcher.waitForIdle();
    const event = collector.events.find((e) => e.kind === "challenges")!;
    assert.equal(event.payload, null, "payload must be null on parse error");
    assert.ok(event.parseError, "parseError must be populated");
    assert.ok(
      typeof event.parseError!.message === "string" &&
        event.parseError!.message.length > 0,
      "parseError.message must be a non-empty string"
    );
  } finally {
    await watcher.close();
    await cleanup();
  }
}

async function testDeleteCarriesNullPayload(): Promise<void> {
  const { root, vibo, cleanup } = await makeWorkspace();
  const collector = makeCollector();
  const watcher = createVibomonitorMetafileWatcher({
    workspaceRoot: root,
    debounceMs: 40,
    // awaitWriteFinish off so create+delete don't merge inside the debounce
    // window — we want to observe BOTH events sequentially, not a
    // collapsed pair.
    stabilityThresholdMs: null,
    onChange: collector.listener,
  });
  try {
    await watcher.ready();
    const target = path.join(vibo, "today.md");
    await fs.writeFile(target, "# hi");
    await waitFor(
      () => collector.events.some((e) => e.kind === "today" && e.type === "create"),
      () => "no today create event"
    );
    await watcher.waitForIdle();
    collector.reset();

    await fs.rm(target);
    await waitFor(
      () => collector.events.some((e) => e.type === "delete"),
      () => `no delete event: ${JSON.stringify(collector.events)}`
    );
    await watcher.waitForIdle();
    const del = collector.events.find((e) => e.type === "delete")!;
    assert.equal(del.kind, "today");
    assert.equal(del.payload, null, "delete payload must be null");
    assert.equal(del.parseError, null, "delete parseError must be null");
  } finally {
    await watcher.close();
    await cleanup();
  }
}

async function testBriefingDateExtraction(): Promise<void> {
  const { root, vibo, cleanup } = await makeWorkspace();
  await fs.mkdir(path.join(vibo, "briefings"), { recursive: true });
  const collector = makeCollector();
  const watcher = createVibomonitorMetafileWatcher({
    workspaceRoot: root,
    debounceMs: 40,
    stabilityThresholdMs: 30,
    onChange: collector.listener,
  });
  try {
    await watcher.ready();
    await fs.writeFile(
      path.join(vibo, "briefings", "2026-04-22.md"),
      "- line one\n- line two\n- line three\n"
    );
    await waitFor(
      () => collector.events.some((e) => e.kind === "briefing"),
      () => "no briefing event"
    );
    await watcher.waitForIdle();
    const event = collector.events.find((e) => e.kind === "briefing")!;
    assert.equal(event.parseError, null);
    if (event.payload?.kind === "briefing") {
      assert.equal(event.payload.date, "2026-04-22");
      assert.ok(
        event.payload.markdown.includes("line one"),
        "briefing markdown must contain original content"
      );
    } else {
      assert.fail("expected briefing payload");
    }
  } finally {
    await watcher.close();
    await cleanup();
  }
}

async function testTodayMarkdownFrontmatter(): Promise<void> {
  const { root, vibo, cleanup } = await makeWorkspace();
  const collector = makeCollector();
  const watcher = createVibomonitorMetafileWatcher({
    workspaceRoot: root,
    debounceMs: 40,
    stabilityThresholdMs: 30,
    onChange: collector.listener,
  });
  try {
    await watcher.ready();

    // With frontmatter.
    const target = path.join(vibo, "today.md");
    const withFm = [
      "---",
      'date: "2026-04-22"',
      "tags:",
      "  - focus",
      "  - watcher",
      "---",
      "Body line one",
      "Body line two",
      "",
    ].join("\n");
    await fs.writeFile(target, withFm);
    await waitFor(
      () => collector.events.some((e) => e.kind === "today"),
      () => "no today event (with frontmatter)"
    );
    await watcher.waitForIdle();
    let event = collector.events.find((e) => e.kind === "today")!;
    assert.equal(event.parseError, null);
    if (event.payload?.kind === "today") {
      assert.ok(event.payload.frontmatter, "frontmatter must be populated");
      assert.equal(event.payload.frontmatter!.date, "2026-04-22");
      assert.deepEqual(event.payload.frontmatter!.tags, ["focus", "watcher"]);
      assert.ok(event.payload.markdown.startsWith("Body line one"));
    } else {
      assert.fail("expected today payload");
    }

    collector.reset();
    // Without frontmatter.
    const withoutFm = "# Plain markdown\n\nNo front-matter here.\n";
    await fs.writeFile(target, withoutFm);
    await waitFor(
      () =>
        collector.events.some(
          (e) => e.kind === "today" && e.type === "modify"
        ),
      () => `no today modify event: ${JSON.stringify(collector.events)}`
    );
    await watcher.waitForIdle();
    event = collector.events.find(
      (e) => e.kind === "today" && e.type === "modify"
    )!;
    if (event.payload?.kind === "today") {
      assert.equal(
        event.payload.frontmatter,
        null,
        "frontmatter must be null when none exists"
      );
      assert.equal(event.payload.markdown, withoutFm);
    } else {
      assert.fail("expected today payload on modify");
    }
  } finally {
    await watcher.close();
    await cleanup();
  }
}

async function testUnknownSuppressed(): Promise<void> {
  {
    const { root, vibo, cleanup } = await makeWorkspace();
    const collector = makeCollector();
    const watcher = createVibomonitorMetafileWatcher({
      workspaceRoot: root,
      debounceMs: 30,
      stabilityThresholdMs: 20,
      includeUnknown: false,
      onChange: collector.listener,
    });
    try {
      await watcher.ready();
      await fs.writeFile(path.join(vibo, "weird.foo"), "hello");
      await sleep(200);
      await watcher.waitForIdle();
      const leaked = collector.events.filter((e) => e.kind === "unknown");
      assert.equal(
        leaked.length,
        0,
        `unknown must be suppressed: ${JSON.stringify(leaked)}`
      );
    } finally {
      await watcher.close();
      await cleanup();
    }
  }

  {
    const { root, vibo, cleanup } = await makeWorkspace();
    const collector = makeCollector();
    const watcher = createVibomonitorMetafileWatcher({
      workspaceRoot: root,
      debounceMs: 30,
      stabilityThresholdMs: 20,
      // includeUnknown defaults to true.
      onChange: collector.listener,
    });
    try {
      await watcher.ready();
      await fs.writeFile(path.join(vibo, "weird.foo"), "hello");
      await waitFor(
        () => collector.events.some((e) => e.kind === "unknown"),
        () => "default-on unknown never observed"
      );
      await watcher.waitForIdle();
      const event = collector.events.find((e) => e.kind === "unknown")!;
      assert.equal(event.parseError, null);
      if (event.payload?.kind === "unknown") {
        assert.equal(event.payload.raw, "hello");
      } else {
        assert.fail("expected unknown payload");
      }
    } finally {
      await watcher.close();
      await cleanup();
    }
  }
}

// ─── runner ───────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  const cases = [
    testClassifyAllKinds,
    testManifestCreateParses,
    testActionItemsArrayAndObjectShapes,
    testInvalidJsonProducesParseError,
    testDeleteCarriesNullPayload,
    testBriefingDateExtraction,
    testTodayMarkdownFrontmatter,
    testUnknownSuppressed,
  ];
  for (const fn of cases) {
    await fn();
    process.stdout.write(`  ok  ${fn.name}\n`);
  }
  process.stdout.write(
    `\nwatcher-parsed smoke: ${cases.length} passed\n`
  );
}

main().catch((err) => {
  process.stderr.write(
    `watcher-parsed smoke failed: ${err?.stack ?? err}\n`
  );
  process.exit(1);
});

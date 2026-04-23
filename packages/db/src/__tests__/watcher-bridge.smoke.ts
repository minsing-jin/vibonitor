/**
 * Smoke tests for the watcher → repository bridge.
 *
 * Run with: `pnpm --filter @vibonitor/db test`
 *
 * These tests drive `applyWatcherEventToRepositories` and
 * `createParsedWatcherBridge` against the shared in-memory fake
 * driver so we exercise the exact SQL the repositories emit on a
 * `.vibomonitor/manifest.yml` life-cycle (create / modify / delete)
 * without standing up a real filesystem or chokidar instance.
 */

import assert from "node:assert/strict";

import { createSqliteFakeDriver } from "./_sqlite-fake";
import {
  applyWatcherEventToRepositories,
  createParsedWatcherBridge,
  createRepositoryRegistry,
  migrateUp,
  migrations,
  type ManifestData,
  type RepositoryClock,
  type VibomonitorParsedWatchEvent,
  type VibomonitorParsedWatcherHandle,
  type VibomonitorWatchEvent,
} from "../index";

function makeManifestData(overrides: Partial<ManifestData> = {}): ManifestData {
  return {
    version: 1,
    northStar: "Reduce vibecoding context-switching cost.",
    principles: ["Files are SSOT.", "Pull/push are explicit."],
    currentFocus: "Wire manifest events into SQLite.",
    successMetric: "Scope and roadmap mirror file SSOT.",
    milestones: [
      { id: "m-1", title: "Watcher bridge", status: "doing" },
      { id: "m-2", title: "UI refresh hooks", status: "todo" },
    ],
    ...overrides,
  };
}

function manifestEvent(
  type: "create" | "modify" | "delete",
  payload: ManifestData | null
): VibomonitorParsedWatchEvent {
  return {
    type,
    absPath: "/tmp/workspace/.vibomonitor/manifest.yml",
    relPath: "/manifest.yml",
    basename: "manifest.yml",
    payload: payload ? { kind: "manifest", data: payload } : null,
    parseError: null,
  };
}

async function createCtx(now?: RepositoryClock) {
  const driver = createSqliteFakeDriver();
  await migrateUp({ driver, migrations });
  const registry = createRepositoryRegistry(
    driver,
    now ? { now } : undefined
  );

  await registry.projects.insert({
    id: "proj-a",
    title: "Project A",
    path: "/proj-a",
    position: 0,
  });

  return { driver, registry };
}

async function testManifestCreateUpsertsCacheAndStampsTreeNode(): Promise<void> {
  const { registry } = await createCtx(() => "2040-01-01T00:00:00.000Z");
  const data = makeManifestData();

  await applyWatcherEventToRepositories(
    manifestEvent("create", data),
    {
      appMeta: registry.appMeta,
      treeNodes: registry.treeNodes,
      manifests: registry.manifests,
    },
    { projectTreeNodeId: "proj-a" }
  );

  const cached = await registry.manifests.findByProject("proj-a");
  assert.ok(cached, "manifest cache row should exist after create");
  assert.equal(cached?.data.northStar, data.northStar);
  assert.deepEqual(cached?.data.principles, data.principles);
  assert.equal(cached?.data.milestones.length, 2);

  // Scope + roadmap views should see the composed projection.
  const scope = await registry.projectScope.findByProject("proj-a");
  assert.equal(scope?.data.currentFocus, data.currentFocus);

  const roadmap = await registry.roadmapMilestones.listByProject("proj-a");
  assert.deepEqual(
    roadmap.map((m) => m.id),
    ["m-1", "m-2"]
  );

  // Tree-node stamp should have advanced.
  const project = await registry.projects.findById("proj-a");
  assert.ok(project);
  assert.notEqual(project?.updated_at, "");

  // Diagnostic `app_meta` row should carry the event payload.
  const meta = await registry.appMeta.get("watcher:manifest.yml");
  assert.ok(meta, "app_meta timestamp should be recorded");
}

async function testManifestModifyReplacesCache(): Promise<void> {
  const { registry } = await createCtx();

  // Seed with an initial payload.
  await applyWatcherEventToRepositories(
    manifestEvent("create", makeManifestData()),
    {
      appMeta: registry.appMeta,
      treeNodes: registry.treeNodes,
      manifests: registry.manifests,
    },
    { projectTreeNodeId: "proj-a" }
  );

  // Modify with a new payload.
  const next = makeManifestData({
    northStar: "Modified north star.",
    milestones: [
      { id: "m-1", title: "Watcher bridge", status: "done" },
      { id: "m-3", title: "Scope hydration", status: "doing" },
    ],
  });
  await applyWatcherEventToRepositories(
    manifestEvent("modify", next),
    {
      appMeta: registry.appMeta,
      treeNodes: registry.treeNodes,
      manifests: registry.manifests,
    },
    { projectTreeNodeId: "proj-a" }
  );

  const cached = await registry.manifests.findByProject("proj-a");
  assert.equal(cached?.data.northStar, "Modified north star.");
  assert.deepEqual(
    cached?.data.milestones.map((m) => m.id),
    ["m-1", "m-3"]
  );

  const roadmap = await registry.roadmapMilestones.listByProject("proj-a");
  assert.deepEqual(
    roadmap.map((m) => `${m.id}:${m.status}`),
    ["m-1:done", "m-3:doing"]
  );
}

async function testManifestDeleteClearsCache(): Promise<void> {
  const { registry } = await createCtx();

  await applyWatcherEventToRepositories(
    manifestEvent("create", makeManifestData()),
    {
      appMeta: registry.appMeta,
      treeNodes: registry.treeNodes,
      manifests: registry.manifests,
    },
    { projectTreeNodeId: "proj-a" }
  );
  assert.ok(await registry.manifests.findByProject("proj-a"));

  await applyWatcherEventToRepositories(
    manifestEvent("delete", null),
    {
      appMeta: registry.appMeta,
      treeNodes: registry.treeNodes,
      manifests: registry.manifests,
    },
    { projectTreeNodeId: "proj-a" }
  );

  assert.equal(
    await registry.manifests.findByProject("proj-a"),
    undefined,
    "delete event must clear the cached manifest row"
  );
  assert.equal(
    await registry.projectScope.findByProject("proj-a"),
    undefined,
    "scope view should be empty after manifest delete"
  );
  assert.deepEqual(
    await registry.roadmapMilestones.listByProject("proj-a"),
    [],
    "roadmap view should be empty after manifest delete"
  );
}

async function testParseErrorLeavesCacheIntact(): Promise<void> {
  const { registry } = await createCtx();

  await applyWatcherEventToRepositories(
    manifestEvent("create", makeManifestData()),
    {
      appMeta: registry.appMeta,
      treeNodes: registry.treeNodes,
      manifests: registry.manifests,
    },
    { projectTreeNodeId: "proj-a" }
  );

  const logs: string[] = [];
  const event: VibomonitorParsedWatchEvent = {
    type: "modify",
    absPath: "/tmp/workspace/.vibomonitor/manifest.yml",
    relPath: "/manifest.yml",
    basename: "manifest.yml",
    payload: null,
    parseError: { message: "bad yaml", cause: new Error("bad yaml") },
  };

  await applyWatcherEventToRepositories(
    event,
    {
      appMeta: registry.appMeta,
      treeNodes: registry.treeNodes,
      manifests: registry.manifests,
    },
    {
      projectTreeNodeId: "proj-a",
      logger: (msg) => logs.push(msg),
    }
  );

  const cached = await registry.manifests.findByProject("proj-a");
  assert.ok(cached, "parse-error events must not clobber the cache");
  assert.equal(cached?.data.currentFocus, makeManifestData().currentFocus);
  assert.ok(
    logs.some((msg) => msg.includes("parse error")),
    "parse-error events should be logged"
  );
}

async function testResolverTakesPrecedenceOverDefault(): Promise<void> {
  const { registry } = await createCtx();

  await registry.projects.insert({
    id: "proj-b",
    title: "Project B",
    path: "/proj-b",
    position: 1,
  });

  await applyWatcherEventToRepositories(
    {
      type: "create",
      absPath: "/tmp/workspace/b/.vibomonitor/manifest.yml",
      relPath: "/manifest.yml",
      basename: "manifest.yml",
      payload: { kind: "manifest", data: makeManifestData() },
      parseError: null,
    },
    {
      appMeta: registry.appMeta,
      treeNodes: registry.treeNodes,
      manifests: registry.manifests,
    },
    {
      projectTreeNodeId: "proj-a", // fallback — should be overridden
      resolveProjectId: () => "proj-b",
    }
  );

  assert.equal(
    await registry.manifests.findByProject("proj-a"),
    undefined,
    "fallback project must be skipped when resolver returns a different id"
  );
  const cached = await registry.manifests.findByProject("proj-b");
  assert.ok(cached, "resolver-picked project should own the cache row");
}

async function testCreateParsedWatcherBridgeForwardsEvents(): Promise<void> {
  const { registry } = await createCtx();

  type Listener = (event: VibomonitorParsedWatchEvent) => void;
  const listeners = new Set<Listener>();
  const fakeWatcher: VibomonitorParsedWatcherHandle = {
    on(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };

  const handle = createParsedWatcherBridge({
    watcher: fakeWatcher,
    repositories: {
      appMeta: registry.appMeta,
      treeNodes: registry.treeNodes,
      manifests: registry.manifests,
    },
    projectTreeNodeId: "proj-a",
  });

  // Emit an event and let the bridge's fire-and-forget work settle.
  for (const listener of listeners) {
    listener(manifestEvent("create", makeManifestData()));
  }
  await new Promise((resolve) => setImmediate(resolve));

  const cached = await registry.manifests.findByProject("proj-a");
  assert.ok(cached, "bridge should have persisted the emitted event");

  handle.dispose();
  assert.equal(listeners.size, 0, "dispose should unsubscribe the bridge");
}

function todayEvent(
  type: "create" | "modify" | "delete",
  body: { markdown?: string; frontmatter?: Record<string, unknown> | null } | null
): VibomonitorParsedWatchEvent {
  return {
    type,
    absPath: "/tmp/workspace/.vibomonitor/today.md",
    relPath: "/today.md",
    basename: "today.md",
    payload:
      body == null
        ? null
        : {
            kind: "today",
            markdown: body.markdown ?? "",
            frontmatter: body.frontmatter ?? null,
          },
    parseError: null,
  };
}

async function testTodayMdCreateUpsertsDailyNoteByClockDate(): Promise<void> {
  const { registry } = await createCtx(() => "2040-04-22T09:12:34.000Z");
  const clock = () => new Date("2040-04-22T09:12:34.000Z");

  await applyWatcherEventToRepositories(
    todayEvent("create", { markdown: "# Today\n- wire watcher\n" }),
    {
      appMeta: registry.appMeta,
      treeNodes: registry.treeNodes,
      dailyNotes: registry.dailyNotes,
    },
    { now: clock }
  );

  const note = await registry.dailyNotes.findByDate("2040-04-22");
  assert.ok(note, "today.md create should seed a daily-note cache row");
  assert.equal(note?.markdown, "# Today\n- wire watcher\n");
  assert.equal(note?.briefing, null);

  // Legacy app_meta timestamp path must still stamp today.md seen-time.
  const meta = await registry.appMeta.get("watcher:today.md");
  assert.ok(meta, "app_meta timestamp should be recorded for today.md");
}

async function testTodayMdModifyReplacesMarkdownButPreservesBriefing(): Promise<void> {
  const { registry } = await createCtx();
  const clock = () => new Date("2040-04-22T00:00:00.000Z");

  // Seed an existing briefing via the direct repo surface so we can prove
  // the watcher does not clobber it when the body is modified.
  await registry.dailyNotes.upsert({
    date: "2040-04-22",
    markdown: "# Old body\n",
    briefing: "Ship watcher bridge.",
  });

  await applyWatcherEventToRepositories(
    todayEvent("modify", { markdown: "# New body\n- reorg\n" }),
    {
      appMeta: registry.appMeta,
      treeNodes: registry.treeNodes,
      dailyNotes: registry.dailyNotes,
    },
    { now: clock }
  );

  const note = await registry.dailyNotes.findByDate("2040-04-22");
  assert.equal(note?.markdown, "# New body\n- reorg\n");
  assert.equal(
    note?.briefing,
    "Ship watcher bridge.",
    "briefing must survive a markdown-body modify"
  );
}

async function testTodayMdDeleteClearsDailyNote(): Promise<void> {
  const { registry } = await createCtx();
  const clock = () => new Date("2040-04-22T00:00:00.000Z");

  await registry.dailyNotes.upsert({
    date: "2040-04-22",
    markdown: "# Body\n",
    briefing: null,
  });

  await applyWatcherEventToRepositories(
    todayEvent("delete", null),
    {
      appMeta: registry.appMeta,
      treeNodes: registry.treeNodes,
      dailyNotes: registry.dailyNotes,
    },
    { now: clock }
  );

  assert.equal(
    await registry.dailyNotes.findByDate("2040-04-22"),
    undefined,
    "today.md delete should clear the daily-note cache row"
  );
}

async function testTodayMdFrontmatterDateOverridesClock(): Promise<void> {
  const { registry } = await createCtx();
  // Clock is on 2040-04-22; the frontmatter pins a different date — we
  // expect the frontmatter to win so archived/rolled-over today.md
  // files land in the correct cache slot.
  const clock = () => new Date("2040-04-22T00:00:00.000Z");

  await applyWatcherEventToRepositories(
    todayEvent("create", {
      markdown: "# Archived\n",
      frontmatter: { date: "2040-04-21" },
    }),
    {
      appMeta: registry.appMeta,
      treeNodes: registry.treeNodes,
      dailyNotes: registry.dailyNotes,
    },
    { now: clock }
  );

  assert.ok(
    await registry.dailyNotes.findByDate("2040-04-21"),
    "frontmatter date should key the cache row"
  );
  assert.equal(
    await registry.dailyNotes.findByDate("2040-04-22"),
    undefined,
    "clock date must be skipped when frontmatter supplied one"
  );
}

async function testTodayMdDateResolverTakesPrecedence(): Promise<void> {
  const { registry } = await createCtx();
  const clock = () => new Date("2040-04-22T00:00:00.000Z");

  await applyWatcherEventToRepositories(
    todayEvent("create", {
      markdown: "# Resolver-picked\n",
      frontmatter: { date: "2040-04-21" },
    }),
    {
      appMeta: registry.appMeta,
      treeNodes: registry.treeNodes,
      dailyNotes: registry.dailyNotes,
    },
    {
      now: clock,
      resolveDailyNoteDate: () => "2040-04-20",
    }
  );

  assert.ok(
    await registry.dailyNotes.findByDate("2040-04-20"),
    "resolver should win over frontmatter + clock"
  );
  assert.equal(
    await registry.dailyNotes.findByDate("2040-04-21"),
    undefined,
    "frontmatter fallback must be skipped when resolver returns a date"
  );
}

async function testTodayMdParseErrorLeavesCacheIntact(): Promise<void> {
  const { registry } = await createCtx();
  const clock = () => new Date("2040-04-22T00:00:00.000Z");

  await registry.dailyNotes.upsert({
    date: "2040-04-22",
    markdown: "# Original\n",
    briefing: "keep me",
  });

  const logs: string[] = [];
  const event: VibomonitorParsedWatchEvent = {
    type: "modify",
    absPath: "/tmp/workspace/.vibomonitor/today.md",
    relPath: "/today.md",
    basename: "today.md",
    payload: null,
    parseError: { message: "bad frontmatter", cause: new Error("bad frontmatter") },
  };

  await applyWatcherEventToRepositories(
    event,
    {
      appMeta: registry.appMeta,
      treeNodes: registry.treeNodes,
      dailyNotes: registry.dailyNotes,
    },
    { now: clock, logger: (msg) => logs.push(msg) }
  );

  const note = await registry.dailyNotes.findByDate("2040-04-22");
  assert.equal(note?.markdown, "# Original\n");
  assert.equal(note?.briefing, "keep me");
  assert.ok(
    logs.some((msg) => msg.includes("parse error")),
    "parse errors on today.md should be logged"
  );
}

async function testTodayMdRawEventKeepsOnlyAppMetaStamp(): Promise<void> {
  const { registry } = await createCtx();
  const clock = () => new Date("2040-04-22T00:00:00.000Z");

  const rawEvent: VibomonitorWatchEvent = {
    type: "modify",
    absPath: "/tmp/workspace/.vibomonitor/today.md",
    relPath: "/today.md",
    basename: "today.md",
  };

  await applyWatcherEventToRepositories(
    rawEvent,
    {
      appMeta: registry.appMeta,
      treeNodes: registry.treeNodes,
      dailyNotes: registry.dailyNotes,
    },
    { now: clock }
  );

  assert.equal(
    await registry.dailyNotes.findByDate("2040-04-22"),
    undefined,
    "raw (unparsed) today.md modify must not seed a daily-note row"
  );
  const meta = await registry.appMeta.get("watcher:today.md");
  assert.ok(meta, "app_meta timestamp should still record the raw event");
}

function sessionEvent(
  type: "create" | "modify" | "delete",
  basename: string,
  sessionId: string,
  raw: string | null
): VibomonitorParsedWatchEvent {
  return {
    type,
    absPath: `/tmp/workspace/.vibomonitor/.sessions/${sessionId}/${basename}`,
    relPath: `/.sessions/${sessionId}/${basename}`,
    basename,
    payload:
      raw == null
        ? null
        : {
            kind: "session",
            sessionId,
            raw,
          },
    parseError: null,
  };
}

async function seedSessionRow(
  registry: Awaited<ReturnType<typeof createCtx>>["registry"],
  sessionId: string
): Promise<void> {
  await registry.terminalSessions.insert({
    id: sessionId,
    tree_node_id: "proj-a",
    title: "seed",
    shell: "/bin/zsh",
    cwd: "/tmp/workspace",
    env: {},
    command_history: [],
    scrollback_buffer: "",
    scrollback_cursor: 0,
    status: "active",
  });
}

async function testSessionScrollbackUpdatesRow(): Promise<void> {
  const { registry } = await createCtx();
  const sessionId = "t-scroll-1";
  await seedSessionRow(registry, sessionId);

  await applyWatcherEventToRepositories(
    sessionEvent(
      "modify",
      "scrollback.raw",
      sessionId,
      "line one\nline two\n"
    ),
    {
      appMeta: registry.appMeta,
      treeNodes: registry.treeNodes,
      terminalSessions: registry.terminalSessions,
    }
  );

  const row = await registry.terminalSessions.findById(sessionId);
  assert.ok(row);
  assert.equal(row?.scrollback_buffer, "line one\nline two\n");
  assert.equal(row?.scrollback_cursor, "line one\nline two\n".length);

  // app_meta stamp must be keyed per-session so two sessions do not collide.
  const meta = await registry.appMeta.get(
    `watcher:.sessions/${sessionId}/scrollback.raw`
  );
  assert.ok(meta, "per-session app_meta stamp should exist");
}

async function testSessionHistoryUpdatesCommandList(): Promise<void> {
  const { registry } = await createCtx();
  const sessionId = "t-hist-1";
  await seedSessionRow(registry, sessionId);

  await applyWatcherEventToRepositories(
    sessionEvent(
      "modify",
      "history.json",
      sessionId,
      JSON.stringify(["pnpm test", "git status", "ls"])
    ),
    {
      appMeta: registry.appMeta,
      treeNodes: registry.treeNodes,
      terminalSessions: registry.terminalSessions,
    }
  );

  const row = await registry.terminalSessions.findById(sessionId);
  assert.deepEqual(row?.command_history, ["pnpm test", "git status", "ls"]);
}

async function testSessionHistoryBadJsonIsIgnored(): Promise<void> {
  const { registry } = await createCtx();
  const sessionId = "t-hist-bad";
  await seedSessionRow(registry, sessionId);

  const logs: string[] = [];
  await applyWatcherEventToRepositories(
    sessionEvent("modify", "history.json", sessionId, "{not json"),
    {
      appMeta: registry.appMeta,
      treeNodes: registry.treeNodes,
      terminalSessions: registry.terminalSessions,
    },
    { logger: (msg) => logs.push(msg) }
  );

  const row = await registry.terminalSessions.findById(sessionId);
  assert.deepEqual(
    row?.command_history,
    [],
    "invalid history.json must not clobber the command list"
  );
  assert.ok(
    logs.some((msg) => msg.includes("history.json")),
    "invalid history.json should produce a log entry"
  );
}

async function testScrollbackDeleteRemovesRow(): Promise<void> {
  const { registry } = await createCtx();
  const sessionId = "t-del-1";
  await seedSessionRow(registry, sessionId);

  await applyWatcherEventToRepositories(
    sessionEvent("delete", "scrollback.raw", sessionId, null),
    {
      appMeta: registry.appMeta,
      treeNodes: registry.treeNodes,
      terminalSessions: registry.terminalSessions,
    }
  );

  assert.equal(
    await registry.terminalSessions.findById(sessionId),
    undefined,
    "scrollback.raw delete should remove the terminal_sessions row"
  );
}

async function testHistoryDeleteLeavesRow(): Promise<void> {
  const { registry } = await createCtx();
  const sessionId = "t-hist-del";
  await seedSessionRow(registry, sessionId);

  await applyWatcherEventToRepositories(
    sessionEvent("delete", "history.json", sessionId, null),
    {
      appMeta: registry.appMeta,
      treeNodes: registry.treeNodes,
      terminalSessions: registry.terminalSessions,
    }
  );

  assert.ok(
    await registry.terminalSessions.findById(sessionId),
    "history.json delete alone must NOT drop the session row"
  );
}

async function testScrollbackForUnknownSessionIsSkipped(): Promise<void> {
  const { registry } = await createCtx();
  const logs: string[] = [];

  await applyWatcherEventToRepositories(
    sessionEvent("create", "scrollback.raw", "unknown-session", "text"),
    {
      appMeta: registry.appMeta,
      treeNodes: registry.treeNodes,
      terminalSessions: registry.terminalSessions,
    },
    { logger: (msg) => logs.push(msg) }
  );

  assert.equal(
    await registry.terminalSessions.findById("unknown-session"),
    undefined,
    "bridge must not materialize a row from scrollback alone (owner unknown)"
  );
  assert.ok(
    logs.some((msg) => msg.includes("unknown session")),
    "unknown-session scrollback should be logged"
  );
}

async function testMetaJsonInsertsRowWhenOwnerPresent(): Promise<void> {
  const { registry } = await createCtx();
  const sessionId = "t-meta-1";
  const meta = {
    tree_node_id: "proj-a",
    kanban_issue_id: null,
    title: "build",
    shell: "/bin/zsh",
    cwd: "/tmp/workspace",
    env: { FOO: "bar" },
    status: "suspended",
    pid: null,
    exit_code: null,
  };

  await applyWatcherEventToRepositories(
    sessionEvent("create", "meta.json", sessionId, JSON.stringify(meta)),
    {
      appMeta: registry.appMeta,
      treeNodes: registry.treeNodes,
      terminalSessions: registry.terminalSessions,
    }
  );

  const row = await registry.terminalSessions.findById(sessionId);
  assert.ok(row, "meta.json with owner should insert a new row");
  assert.equal(row?.tree_node_id, "proj-a");
  assert.equal(row?.title, "build");
  assert.equal(row?.shell, "/bin/zsh");
  assert.equal(row?.cwd, "/tmp/workspace");
  assert.deepEqual(row?.env, { FOO: "bar" });
  assert.equal(row?.status, "suspended");
}

async function testMetaJsonWithoutOwnerIsSkipped(): Promise<void> {
  const { registry } = await createCtx();
  const sessionId = "t-meta-noowner";
  const logs: string[] = [];

  await applyWatcherEventToRepositories(
    sessionEvent(
      "create",
      "meta.json",
      sessionId,
      JSON.stringify({ title: "orphan", shell: "/bin/bash", cwd: "/tmp" })
    ),
    {
      appMeta: registry.appMeta,
      treeNodes: registry.treeNodes,
      terminalSessions: registry.terminalSessions,
    },
    { logger: (msg) => logs.push(msg) }
  );

  assert.equal(
    await registry.terminalSessions.findById(sessionId),
    undefined,
    "meta.json without owner must not insert a row"
  );
  assert.ok(
    logs.some((msg) => msg.includes("missing owner")),
    "missing-owner meta.json should be logged"
  );
}

async function testMetaJsonUpdatesExistingRow(): Promise<void> {
  const { registry } = await createCtx();
  const sessionId = "t-meta-update";
  await seedSessionRow(registry, sessionId);

  await applyWatcherEventToRepositories(
    sessionEvent(
      "modify",
      "meta.json",
      sessionId,
      JSON.stringify({
        tree_node_id: "proj-a",
        status: "exited",
        exit_code: 0,
        pid: null,
        last_active_at: "2040-05-01T12:00:00.000Z",
      })
    ),
    {
      appMeta: registry.appMeta,
      treeNodes: registry.treeNodes,
      terminalSessions: registry.terminalSessions,
    }
  );

  const row = await registry.terminalSessions.findById(sessionId);
  assert.equal(row?.status, "exited");
  assert.equal(row?.exit_code, 0);
  assert.equal(row?.last_active_at, "2040-05-01T12:00:00.000Z");
}

async function testSessionEventsAreIgnoredWhenRepoOmitted(): Promise<void> {
  const { registry } = await createCtx();
  const sessionId = "t-no-repo";
  await seedSessionRow(registry, sessionId);

  // Call without `terminalSessions` — the bridge should still stamp
  // app_meta but leave the existing row untouched.
  await applyWatcherEventToRepositories(
    sessionEvent(
      "delete",
      "scrollback.raw",
      sessionId,
      null
    ),
    {
      appMeta: registry.appMeta,
      treeNodes: registry.treeNodes,
    }
  );

  assert.ok(
    await registry.terminalSessions.findById(sessionId),
    "omitting terminalSessions repo should be a no-op for the row"
  );
  const meta = await registry.appMeta.get(
    `watcher:.sessions/${sessionId}/scrollback.raw`
  );
  assert.ok(meta, "per-session app_meta stamp should still be recorded");
}

async function testSessionFileWithUnknownBasenameIsIgnored(): Promise<void> {
  const { registry } = await createCtx();
  const sessionId = "t-unknown-file";
  await seedSessionRow(registry, sessionId);

  // `cwd.txt` is not in HANDLED_SESSION_BASENAMES — short-circuit before
  // any repo write so nothing changes.
  await applyWatcherEventToRepositories(
    {
      type: "modify",
      absPath: `/tmp/workspace/.vibomonitor/.sessions/${sessionId}/cwd.txt`,
      relPath: `/.sessions/${sessionId}/cwd.txt`,
      basename: "cwd.txt",
      payload: { kind: "session", sessionId, raw: "/tmp/elsewhere" },
      parseError: null,
    },
    {
      appMeta: registry.appMeta,
      treeNodes: registry.treeNodes,
      terminalSessions: registry.terminalSessions,
    }
  );

  const row = await registry.terminalSessions.findById(sessionId);
  assert.equal(row?.cwd, "/tmp/workspace", "unknown session file must not touch the row");
  const meta = await registry.appMeta.get(
    `watcher:.sessions/${sessionId}/cwd.txt`
  );
  assert.equal(
    meta,
    undefined,
    "unknown session basenames should not even produce an app_meta stamp"
  );
}

function syncBaseEvent(
  type: "create" | "modify" | "delete",
  entityId: string,
  markdown: string | null
): VibomonitorParsedWatchEvent {
  const basename = `${entityId}.base.md`;
  return {
    type,
    absPath: `/tmp/workspace/.vibomonitor/.sync/${basename}`,
    relPath: `/.sync/${basename}`,
    basename,
    payload:
      markdown == null
        ? null
        : {
            kind: "sync_base",
            entityId,
            markdown,
          },
    parseError: null,
  };
}

async function testSyncBaseCreateUpsertsSnapshot(): Promise<void> {
  const { registry } = await createCtx(() => "2040-05-01T00:00:00.000Z");
  const entityId = "issue-42";
  const body = "# Issue 42\n\nOriginal body.\n";

  await applyWatcherEventToRepositories(
    syncBaseEvent("create", entityId, body),
    {
      appMeta: registry.appMeta,
      treeNodes: registry.treeNodes,
      syncBaseSnapshots: registry.syncBaseSnapshots,
    }
  );

  const row = await registry.syncBaseSnapshots.findByEntityId(entityId);
  assert.ok(row, "sync_base create should upsert a snapshot row");
  assert.equal(row?.content, body);
  assert.equal(row?.base_path, `.vibomonitor/.sync/${entityId}.base.md`);
  assert.ok(
    row?.content_hash && row.content_hash.length === 64,
    "content_hash must be a sha256 hex digest"
  );
  assert.equal(row?.byte_size, Buffer.byteLength(body, "utf8"));

  const meta = await registry.appMeta.get(
    `watcher:.sync/${entityId}.base.md`
  );
  assert.ok(meta, "per-entity app_meta stamp should be recorded");
}

async function testSyncBaseModifyReplacesContentAndHash(): Promise<void> {
  const { registry } = await createCtx();
  const entityId = "issue-77";

  await applyWatcherEventToRepositories(
    syncBaseEvent("create", entityId, "# Before\n"),
    {
      appMeta: registry.appMeta,
      treeNodes: registry.treeNodes,
      syncBaseSnapshots: registry.syncBaseSnapshots,
    }
  );
  const before = await registry.syncBaseSnapshots.findByEntityId(entityId);
  assert.ok(before);

  const nextBody = "# After\n- rewritten body\n";
  await applyWatcherEventToRepositories(
    syncBaseEvent("modify", entityId, nextBody),
    {
      appMeta: registry.appMeta,
      treeNodes: registry.treeNodes,
      syncBaseSnapshots: registry.syncBaseSnapshots,
    }
  );

  const after = await registry.syncBaseSnapshots.findByEntityId(entityId);
  assert.equal(after?.content, nextBody);
  assert.notEqual(
    after?.content_hash,
    before?.content_hash,
    "modify should refresh the content hash"
  );
  assert.equal(after?.byte_size, Buffer.byteLength(nextBody, "utf8"));
}

async function testSyncBaseDeleteRemovesRow(): Promise<void> {
  const { registry } = await createCtx();
  const entityId = "issue-del";

  await applyWatcherEventToRepositories(
    syncBaseEvent("create", entityId, "# Doomed\n"),
    {
      appMeta: registry.appMeta,
      treeNodes: registry.treeNodes,
      syncBaseSnapshots: registry.syncBaseSnapshots,
    }
  );
  assert.ok(await registry.syncBaseSnapshots.findByEntityId(entityId));

  await applyWatcherEventToRepositories(
    syncBaseEvent("delete", entityId, null),
    {
      appMeta: registry.appMeta,
      treeNodes: registry.treeNodes,
      syncBaseSnapshots: registry.syncBaseSnapshots,
    }
  );

  assert.equal(
    await registry.syncBaseSnapshots.findByEntityId(entityId),
    undefined,
    "sync_base delete should remove the snapshot row"
  );
}

async function testSyncBaseParseErrorLeavesRowIntact(): Promise<void> {
  const { registry } = await createCtx();
  const entityId = "issue-bad";
  const original = "# Original\n";

  await applyWatcherEventToRepositories(
    syncBaseEvent("create", entityId, original),
    {
      appMeta: registry.appMeta,
      treeNodes: registry.treeNodes,
      syncBaseSnapshots: registry.syncBaseSnapshots,
    }
  );

  const logs: string[] = [];
  const event: VibomonitorParsedWatchEvent = {
    type: "modify",
    absPath: `/tmp/workspace/.vibomonitor/.sync/${entityId}.base.md`,
    relPath: `/.sync/${entityId}.base.md`,
    basename: `${entityId}.base.md`,
    payload: null,
    parseError: { message: "read failed", cause: new Error("EIO") },
  };

  await applyWatcherEventToRepositories(
    event,
    {
      appMeta: registry.appMeta,
      treeNodes: registry.treeNodes,
      syncBaseSnapshots: registry.syncBaseSnapshots,
    },
    { logger: (msg) => logs.push(msg) }
  );

  const row = await registry.syncBaseSnapshots.findByEntityId(entityId);
  assert.equal(
    row?.content,
    original,
    "parse-error modify must not clobber the existing snapshot"
  );
  assert.ok(
    logs.some((msg) => msg.includes("parse error")),
    "parse errors on sync_base should be logged"
  );
}

async function testSyncBaseRawEventKeepsOnlyAppMetaStamp(): Promise<void> {
  const { registry } = await createCtx();
  const entityId = "issue-raw";
  const basename = `${entityId}.base.md`;

  const rawEvent: VibomonitorWatchEvent = {
    type: "modify",
    absPath: `/tmp/workspace/.vibomonitor/.sync/${basename}`,
    relPath: `/.sync/${basename}`,
    basename,
  };

  await applyWatcherEventToRepositories(rawEvent, {
    appMeta: registry.appMeta,
    treeNodes: registry.treeNodes,
    syncBaseSnapshots: registry.syncBaseSnapshots,
  });

  assert.equal(
    await registry.syncBaseSnapshots.findByEntityId(entityId),
    undefined,
    "raw sync_base modify must not seed a snapshot row"
  );
  const meta = await registry.appMeta.get(`watcher:.sync/${basename}`);
  assert.ok(meta, "app_meta timestamp should still record the raw event");
}

async function testSyncBaseEventsNoOpWhenRepoOmitted(): Promise<void> {
  const { registry } = await createCtx();
  const entityId = "issue-no-repo";
  const basename = `${entityId}.base.md`;

  await applyWatcherEventToRepositories(
    syncBaseEvent("create", entityId, "# anything\n"),
    {
      appMeta: registry.appMeta,
      treeNodes: registry.treeNodes,
      // syncBaseSnapshots deliberately omitted
    }
  );

  assert.equal(
    await registry.syncBaseSnapshots.findByEntityId(entityId),
    undefined,
    "omitting syncBaseSnapshots must leave the snapshot table empty"
  );
  const meta = await registry.appMeta.get(`watcher:.sync/${basename}`);
  assert.ok(meta, "per-entity app_meta stamp should still be recorded");
}

async function testSyncBaseNonBaseFileIsIgnored(): Promise<void> {
  const { registry } = await createCtx();

  // A file inside `.sync/` that does NOT carry the `.base.md` suffix —
  // e.g. a stray `.keep` placeholder. Should be short-circuited before
  // any repo write.
  await applyWatcherEventToRepositories(
    {
      type: "modify",
      absPath: `/tmp/workspace/.vibomonitor/.sync/.keep`,
      relPath: `/.sync/.keep`,
      basename: ".keep",
    },
    {
      appMeta: registry.appMeta,
      treeNodes: registry.treeNodes,
      syncBaseSnapshots: registry.syncBaseSnapshots,
    }
  );

  const all = await registry.syncBaseSnapshots.list();
  assert.equal(
    all.length,
    0,
    "non-`.base.md` files under .sync/ must not create snapshot rows"
  );
  const meta = await registry.appMeta.get("watcher:.sync/.keep");
  assert.equal(
    meta,
    undefined,
    "non-base-snapshot files should not even stamp app_meta"
  );
}

async function main(): Promise<void> {
  console.log("→ manifest.yml create upserts cache + stamps tree node");
  await testManifestCreateUpsertsCacheAndStampsTreeNode();
  console.log("→ manifest.yml modify replaces cache payload");
  await testManifestModifyReplacesCache();
  console.log("→ manifest.yml delete clears cache");
  await testManifestDeleteClearsCache();
  console.log("→ parse-error events leave cache intact and log");
  await testParseErrorLeavesCacheIntact();
  console.log("→ project id resolver overrides default");
  await testResolverTakesPrecedenceOverDefault();
  console.log("→ createParsedWatcherBridge forwards events + dispose works");
  await testCreateParsedWatcherBridgeForwardsEvents();
  console.log("→ today.md create seeds daily_note keyed by clock date");
  await testTodayMdCreateUpsertsDailyNoteByClockDate();
  console.log("→ today.md modify replaces markdown while preserving briefing");
  await testTodayMdModifyReplacesMarkdownButPreservesBriefing();
  console.log("→ today.md delete clears daily_note cache");
  await testTodayMdDeleteClearsDailyNote();
  console.log("→ today.md frontmatter date overrides clock");
  await testTodayMdFrontmatterDateOverridesClock();
  console.log("→ today.md resolver wins over frontmatter + clock");
  await testTodayMdDateResolverTakesPrecedence();
  console.log("→ today.md parse error leaves daily_note cache intact");
  await testTodayMdParseErrorLeavesCacheIntact();
  console.log("→ today.md raw event keeps only app_meta stamp");
  await testTodayMdRawEventKeepsOnlyAppMetaStamp();
  console.log("→ .sessions/<id>/scrollback.raw modify updates row + per-session stamp");
  await testSessionScrollbackUpdatesRow();
  console.log("→ .sessions/<id>/history.json modify updates command list");
  await testSessionHistoryUpdatesCommandList();
  console.log("→ .sessions/<id>/history.json with bad JSON is ignored");
  await testSessionHistoryBadJsonIsIgnored();
  console.log("→ .sessions/<id>/scrollback.raw delete removes the row");
  await testScrollbackDeleteRemovesRow();
  console.log("→ .sessions/<id>/history.json delete alone leaves the row");
  await testHistoryDeleteLeavesRow();
  console.log("→ .sessions/<id>/scrollback.raw for unknown session is skipped");
  await testScrollbackForUnknownSessionIsSkipped();
  console.log("→ .sessions/<id>/meta.json with owner inserts a new row");
  await testMetaJsonInsertsRowWhenOwnerPresent();
  console.log("→ .sessions/<id>/meta.json without owner is skipped");
  await testMetaJsonWithoutOwnerIsSkipped();
  console.log("→ .sessions/<id>/meta.json patches an existing row");
  await testMetaJsonUpdatesExistingRow();
  console.log("→ session events are no-ops when terminalSessions repo omitted");
  await testSessionEventsAreIgnoredWhenRepoOmitted();
  console.log("→ session files with unknown basenames are fully ignored");
  await testSessionFileWithUnknownBasenameIsIgnored();
  console.log("→ .sync/<id>.base.md create upserts snapshot row");
  await testSyncBaseCreateUpsertsSnapshot();
  console.log("→ .sync/<id>.base.md modify replaces content + refreshes hash");
  await testSyncBaseModifyReplacesContentAndHash();
  console.log("→ .sync/<id>.base.md delete removes snapshot row");
  await testSyncBaseDeleteRemovesRow();
  console.log("→ .sync/<id>.base.md parse error leaves snapshot intact");
  await testSyncBaseParseErrorLeavesRowIntact();
  console.log("→ .sync/<id>.base.md raw event keeps only app_meta stamp");
  await testSyncBaseRawEventKeepsOnlyAppMetaStamp();
  console.log("→ .sync/ events no-op when syncBaseSnapshots repo omitted");
  await testSyncBaseEventsNoOpWhenRepoOmitted();
  console.log("→ non-`.base.md` files under .sync/ are fully ignored");
  await testSyncBaseNonBaseFileIsIgnored();
  console.log("✓ @vibonitor/db watcher-bridge smoke tests passed");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

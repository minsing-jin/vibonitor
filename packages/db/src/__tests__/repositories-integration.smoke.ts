/**
 * Integration smoke test — repository CRUD round-trips against real SQLite.
 *
 * The companion file `repositories.smoke.ts` exercises the full edge-case
 * matrix of each repository against the `_sqlite-fake.ts` executor. That
 * gives us fast, dependency-free coverage of the SQL emitted by every
 * repository method, but it deliberately short-circuits the native
 * `better-sqlite3` binding — including PRAGMAs, foreign-key enforcement,
 * and the WAL journal behaviour the production runtime relies on.
 *
 * This file complements that by running the real registry through a
 * freshly-migrated `:memory:` `better-sqlite3` database and walking every
 * core entity repository through a full create → read → update → delete
 * round-trip. The intent is narrower than the fake-driver suite — one
 * happy-path round-trip per repository — but every step hits the native
 * driver and the same pragmas the desktop/web runtimes open with, so a
 * regression in the repository ↔ migration ↔ native driver boundary
 * surfaces here even when the fake driver still passes.
 *
 * Native-binding gate: the `better-sqlite3` binding is an optional
 * dependency (see `packages/db/package.json`). When it is not installed
 * (CI image without the native build), the test logs a SKIP and exits 0,
 * matching the pattern used by `schema-integration.smoke.ts` and the
 * `apps/e2e` unseeded blocks.
 */

import assert from "node:assert/strict";
import { createRequire } from "node:module";

import {
  __resetConnectionCacheForTests,
  createRepositoryRegistry,
  migrateUp,
  migrations,
  openConnection,
  TerminalSessionOwnershipError,
  type BetterSqlite3Database,
  type ConnectionLoader,
  type DbHandle,
  type LoaderOptions,
  type RepositoryClock,
  type RepositoryRegistry,
} from "../index";

/**
 * Monotonic clock factory used across the suite.
 *
 * Each invocation hands out a fresh deterministic clock that advances by
 * one second per tick so we can assert on `created_at` < `updated_at`
 * without reading the wall clock. `start` is keyed per repository so the
 * rows from one section do not collide with those from another.
 */
function createMonotonicClock(startIso: string): RepositoryClock {
  let current = Date.parse(startIso);
  if (Number.isNaN(current)) {
    throw new Error(`Invalid startIso for monotonic clock: ${startIso}`);
  }
  return () => {
    const stamp = new Date(current).toISOString();
    current += 1000;
    return stamp;
  };
}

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
    return (file: string, options: LoaderOptions) => new Database(file, options);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.warn(
      `↳ skipping repository integration smoke test: better-sqlite3 native binding unavailable (${message.split("\n")[0]})`
    );
    return undefined;
  }
}

async function tryOpenMemoryConnection(): Promise<DbHandle | undefined> {
  const loader = tryBuildSqliteLoader();
  if (!loader) return undefined;
  return openConnection({ path: ":memory:", loader });
}

interface SectionContext {
  readonly registry: RepositoryRegistry;
  readonly handle: DbHandle;
}

async function withFreshRegistry(
  handle: DbHandle,
  startIso: string,
  fn: (context: SectionContext) => Promise<void>
): Promise<void> {
  const registry = createRepositoryRegistry(handle.driver, {
    now: createMonotonicClock(startIso),
  });
  await fn({ registry, handle });
}

async function testAppMetaRoundTrip(ctx: SectionContext): Promise<void> {
  const { appMeta } = ctx.registry;

  const inserted = await appMeta.set("integration:probe", "hello");
  assert.equal(inserted.key, "integration:probe");
  assert.equal(inserted.value, "hello");

  const fetched = await appMeta.get("integration:probe");
  assert.deepEqual(fetched, inserted);

  const upserted = await appMeta.set("integration:probe", "hello-2");
  assert.equal(upserted.value, "hello-2");
  assert.notEqual(upserted.updated_at, inserted.updated_at);

  const listed = await appMeta.listAll();
  assert.ok(
    listed.some((row) => row.key === "integration:probe"),
    "listAll should surface the upserted row"
  );

  assert.equal(await appMeta.delete("integration:probe"), true);
  assert.equal(await appMeta.get("integration:probe"), undefined);
}

async function testTreeNodesRoundTrip(ctx: SectionContext): Promise<void> {
  const { treeNodes } = ctx.registry;

  const root = await treeNodes.insert({
    id: "it-tree-root",
    kind: "project",
    title: "Root",
    path: "/it-tree-root",
    position: 0,
  });
  assert.equal(root.id, "it-tree-root");

  const child = await treeNodes.insert({
    id: "it-tree-child",
    parent_id: root.id,
    kind: "file",
    title: "child.md",
    path: "/it-tree-root/child.md",
    position: 0,
  });
  assert.equal(child.parent_id, "it-tree-root");

  const fetched = await treeNodes.findById(root.id);
  assert.equal(fetched?.title, "Root");

  const children = await treeNodes.listChildren(root.id);
  assert.deepEqual(
    children.map((node) => node.id),
    ["it-tree-child"]
  );

  const renamed = await treeNodes.update(root.id, { title: "Renamed" });
  assert.equal(renamed?.title, "Renamed");
  assert.notEqual(renamed?.updated_at, root.updated_at);

  // Delete the child explicitly first so we exercise the non-cascade path
  // (separate section verifies the FK cascade deletes rows below).
  assert.equal(await treeNodes.delete(child.id), true);
  assert.equal(await treeNodes.delete(root.id), true);
  assert.equal(await treeNodes.findById(root.id), undefined);
}

async function testProjectFolderFileRoundTrip(
  ctx: SectionContext
): Promise<void> {
  const { projects, folders, fileNodes, treeNodes } = ctx.registry;

  const project = await projects.insert({
    id: "it-proj",
    title: "Integration Project",
    path: "/it-proj",
    position: 0,
  });
  assert.equal(project.kind, "project");

  const folder = await folders.insert({
    id: "it-folder",
    parent_id: project.id,
    title: "docs",
    path: "/it-proj/docs",
    position: 0,
  });
  assert.equal(folder.kind, "folder");

  const file = await fileNodes.insert({
    id: "it-file",
    parent_id: folder.id,
    title: "readme.md",
    path: "/it-proj/docs/readme.md",
    position: 0,
  });
  assert.equal(file.kind, "file");

  // Kind-scoped reads must filter out the other two kinds.
  const projectRoots = await projects.listRoots();
  assert.ok(
    projectRoots.some((row) => row.id === project.id),
    "listRoots should surface our integration project"
  );
  assert.equal(
    await projects.findById(folder.id),
    undefined,
    "project repo must never return a folder row"
  );
  assert.equal(
    await folders.findById(file.id),
    undefined,
    "folder repo must never return a file row"
  );
  assert.equal(
    await fileNodes.findById(project.id),
    undefined,
    "file repo must never return a project row"
  );

  const patchedProject = await projects.update(project.id, {
    title: "Renamed Project",
  });
  assert.equal(patchedProject?.title, "Renamed Project");

  const patchedFolder = await folders.update(folder.id, { position: 5 });
  assert.equal(patchedFolder?.position, 5);

  const patchedFile = await fileNodes.update(file.id, {
    path: "/it-proj/docs/README.md",
    title: "README.md",
  });
  assert.equal(patchedFile?.path, "/it-proj/docs/README.md");
  assert.equal(patchedFile?.title, "README.md");

  assert.equal(await fileNodes.delete(file.id), true);
  assert.equal(await folders.delete(folder.id), true);

  // Still reachable through the generic tree repo until the project goes.
  assert.ok(await treeNodes.findById(project.id));

  assert.equal(await projects.delete(project.id), true);
  assert.equal(await projects.findById(project.id), undefined);
}

async function testKanbanIssueRoundTrip(ctx: SectionContext): Promise<void> {
  const { projects, kanbanIssues } = ctx.registry;

  const project = await projects.insert({
    id: "it-kb-proj",
    title: "Kanban Project",
    path: "/it-kb-proj",
    position: 0,
  });

  const issue = await kanbanIssues.insert({
    id: "it-issue-1",
    tree_node_id: project.id,
    title: "Ship integration test",
    status: "todo",
    column_position: 0,
    labels: ["qa", "p1"],
    assignees: ["alice"],
    pr_links: ["https://example.com/pr/1"],
    body: "Body",
  });
  assert.deepEqual(issue.labels, ["qa", "p1"]);
  assert.deepEqual(issue.assignees, ["alice"]);
  assert.deepEqual(issue.pr_links, ["https://example.com/pr/1"]);

  const fetched = await kanbanIssues.findById(issue.id);
  assert.equal(fetched?.title, "Ship integration test");
  assert.deepEqual(fetched?.labels, ["qa", "p1"]);

  const byTree = await kanbanIssues.listByTreeNode(project.id);
  assert.deepEqual(
    byTree.map((row) => row.id),
    [issue.id]
  );

  const patched = await kanbanIssues.update(issue.id, {
    status: "doing",
    labels: ["qa", "p1", "in-review"],
  });
  assert.equal(patched?.status, "doing");
  assert.deepEqual(patched?.labels, ["qa", "p1", "in-review"]);

  assert.equal(await kanbanIssues.delete(issue.id), true);
  assert.equal(await kanbanIssues.findById(issue.id), undefined);

  // Cleanup the owning project so the next section starts clean.
  assert.equal(await projects.delete(project.id), true);
}

async function testTerminalSessionRoundTrip(
  ctx: SectionContext
): Promise<void> {
  const { projects, kanbanIssues, terminalSessions } = ctx.registry;

  const project = await projects.insert({
    id: "it-term-proj",
    title: "Terminal Project",
    path: "/it-term-proj",
    position: 0,
  });
  const issue = await kanbanIssues.insert({
    id: "it-term-issue",
    tree_node_id: project.id,
    title: "Terminal Issue",
    status: "todo",
  });

  const projectSession = await terminalSessions.insert({
    id: "it-term-project",
    tree_node_id: project.id,
    title: "Project Shell",
    shell: "/bin/zsh",
    cwd: "/tmp/it-term-proj",
    status: "active",
    env: { NODE_ENV: "development" },
    command_history: ["pnpm install"],
  });
  assert.deepEqual(projectSession.env, { NODE_ENV: "development" });
  assert.deepEqual(projectSession.command_history, ["pnpm install"]);

  const issueSession = await terminalSessions.insert({
    id: "it-term-issue-session",
    kanban_issue_id: issue.id,
    title: "Issue Shell",
    shell: "/bin/zsh",
    cwd: "/tmp/it-term-proj/issue",
    status: "active",
  });

  await assert.rejects(
    terminalSessions.insert({
      id: "it-term-ownerless",
      title: "Ownerless",
      shell: "/bin/zsh",
      cwd: "/tmp",
      status: "active",
    }),
    (error: unknown) => error instanceof TerminalSessionOwnershipError,
    "ownerless terminal sessions must be rejected by the real driver too"
  );

  const byProject = await terminalSessions.listByTreeNode(project.id);
  assert.deepEqual(
    byProject.map((row) => row.id),
    [projectSession.id]
  );

  const byIssue = await terminalSessions.listByKanbanIssue(issue.id);
  assert.deepEqual(
    byIssue.map((row) => row.id),
    [issueSession.id]
  );

  const patched = await terminalSessions.update(projectSession.id, {
    status: "suspended",
    command_history: ["pnpm install", "pnpm dev"],
  });
  assert.equal(patched?.status, "suspended");
  assert.deepEqual(patched?.command_history, ["pnpm install", "pnpm dev"]);

  assert.equal(await terminalSessions.delete(projectSession.id), true);
  assert.equal(await terminalSessions.delete(issueSession.id), true);
  assert.equal(await terminalSessions.findById(projectSession.id), undefined);

  assert.equal(await kanbanIssues.delete(issue.id), true);
  assert.equal(await projects.delete(project.id), true);
}

async function testSyncStateRoundTrip(ctx: SectionContext): Promise<void> {
  const { projects, kanbanIssues, syncState } = ctx.registry;

  const project = await projects.insert({
    id: "it-sync-proj",
    title: "Sync Project",
    path: "/it-sync-proj",
    position: 0,
  });
  const issue = await kanbanIssues.insert({
    id: "it-sync-issue",
    tree_node_id: project.id,
    title: "Sync me",
    status: "todo",
  });

  const first = await syncState.upsertByEntity({
    id: "it-sync-row",
    entity_type: "kanban_issue",
    entity_id: issue.id,
    tree_node_id: project.id,
    remote_id: "gid://issue/integration",
    status: "idle",
  });
  assert.equal(first.entity_id, issue.id);
  assert.equal(first.status, "idle");

  const second = await syncState.upsertByEntity({
    id: "it-sync-row-should-be-ignored",
    entity_type: "kanban_issue",
    entity_id: issue.id,
    tree_node_id: project.id,
    remote_id: "gid://issue/integration",
    status: "conflict",
    direction: "both",
    retry_count: 3,
  });
  assert.equal(
    second.id,
    first.id,
    "upsertByEntity must keep the original primary key"
  );
  assert.equal(second.status, "conflict");
  assert.equal(second.direction, "both");
  assert.equal(second.retry_count, 3);

  const byEntity = await syncState.findByEntity("kanban_issue", issue.id);
  assert.equal(byEntity?.id, first.id);

  const byRemote = await syncState.findByRemoteId("gid://issue/integration");
  assert.equal(byRemote?.id, first.id);

  const patched = await syncState.update(first.id, {
    status: "idle",
    retry_count: 0,
    last_synced_at: "2037-01-01T00:00:00.000Z",
  });
  assert.equal(patched?.status, "idle");
  assert.equal(patched?.retry_count, 0);
  assert.equal(patched?.last_synced_at, "2037-01-01T00:00:00.000Z");

  assert.equal(await syncState.delete(first.id), true);
  assert.equal(await syncState.findById(first.id), undefined);

  assert.equal(await kanbanIssues.delete(issue.id), true);
  assert.equal(await projects.delete(project.id), true);
}

async function testSyncBaseSnapshotRoundTrip(
  ctx: SectionContext
): Promise<void> {
  const { syncBaseSnapshots } = ctx.registry;

  const inserted = await syncBaseSnapshots.insert({
    entity_id: "it-base-1",
    base_path: ".vibomonitor/.sync/it-base-1.base.md",
    content: "# Base\nline\n",
  });
  assert.equal(inserted.entity_id, "it-base-1");
  assert.equal(inserted.entity_type, "kanban_issue");
  assert.ok(
    inserted.content_hash.length === 64,
    "content_hash should be a sha256 hex digest"
  );
  assert.equal(inserted.byte_size, Buffer.byteLength(inserted.content, "utf8"));

  const fetched = await syncBaseSnapshots.findByEntityId("it-base-1");
  assert.equal(fetched?.content, inserted.content);

  const patched = await syncBaseSnapshots.update("it-base-1", {
    content: "# Base v2\nline\n",
  });
  assert.equal(patched?.content, "# Base v2\nline\n");
  assert.notEqual(
    patched?.content_hash,
    inserted.content_hash,
    "content change must refresh the hash"
  );

  const upserted = await syncBaseSnapshots.upsert({
    entity_id: "it-base-1",
    base_path: ".vibomonitor/.sync/it-base-1.base.md",
    content: "# Base v3\n",
  });
  assert.equal(upserted.content, "# Base v3\n");

  assert.equal(await syncBaseSnapshots.delete("it-base-1"), true);
  assert.equal(await syncBaseSnapshots.findByEntityId("it-base-1"), undefined);
}

async function testManifestAndScopeAndRoadmapRoundTrip(
  ctx: SectionContext
): Promise<void> {
  const { projects, manifests, projectScope, roadmapMilestones } = ctx.registry;

  const project = await projects.insert({
    id: "it-manifest-proj",
    title: "Manifest Project",
    path: "/it-manifest-proj",
    position: 0,
  });

  const manifest = await manifests.upsert({
    project_tree_node_id: project.id,
    data: {
      version: 1,
      northStar: "Reduce context switching.",
      principles: ["Files are SSOT."],
      currentFocus: "Ship integration smoke.",
      successMetric: "All repos round-trip.",
      milestones: [{ id: "m-1", title: "Baseline", status: "doing" }],
    },
  });
  assert.equal(manifest.data.northStar, "Reduce context switching.");
  assert.equal(manifest.data.milestones.length, 1);

  const patchedManifest = await manifests.update(project.id, {
    data: {
      ...manifest.data,
      currentFocus: "Finish integration smoke.",
    },
  });
  assert.equal(patchedManifest?.data.currentFocus, "Finish integration smoke.");

  // Scope writes compose on top of the manifest cache without trampling
  // the existing milestones array. The manifest row was just written by
  // `manifests.upsert` above, so scope goes through the `update` path
  // (which merges scope fields into the existing manifest).
  const scopePatched = await projectScope.update(project.id, {
    principles: ["Files are SSOT.", "Pull/push are explicit."],
    currentFocus: "Integration sign-off.",
  });
  assert.deepEqual(scopePatched?.data.principles, [
    "Files are SSOT.",
    "Pull/push are explicit.",
  ]);
  assert.equal(scopePatched?.data.currentFocus, "Integration sign-off.");

  const scopeFetched = await projectScope.findByProject(project.id);
  assert.equal(scopeFetched?.data.currentFocus, "Integration sign-off.");

  const manifestAfterScope = await manifests.findByProject(project.id);
  assert.equal(
    manifestAfterScope?.data.milestones.length,
    1,
    "scope writes must not drop milestones",
  );

  // Roadmap milestone CRUD against the same manifest.
  const milestone = await roadmapMilestones.upsert({
    project_tree_node_id: project.id,
    id: "m-2",
    title: "Integration pass",
    status: "todo",
  });
  assert.equal(milestone.id, "m-2");

  const milestonePatched = await roadmapMilestones.update(
    { project_tree_node_id: project.id, id: "m-2" },
    { status: "done", notes: "Shipped." },
  );
  assert.equal(milestonePatched?.status, "done");
  assert.equal(milestonePatched?.notes, "Shipped.");

  const byProject = await roadmapMilestones.listByProject(project.id);
  assert.deepEqual(
    byProject.map((row) => row.id),
    ["m-1", "m-2"],
    "both the initial milestone and the upserted one must persist",
  );

  assert.equal(
    await roadmapMilestones.delete({
      project_tree_node_id: project.id,
      id: "m-2",
    }),
    true,
  );

  assert.equal(await projectScope.delete(project.id), true);
  const scopeAfterDelete = await projectScope.findByProject(project.id);
  assert.equal(
    scopeAfterDelete?.data.northStar,
    "",
    "scope delete should clear the scope fields but leave the manifest row",
  );

  assert.equal(await manifests.delete(project.id), true);
  assert.equal(await manifests.findByProject(project.id), undefined);

  assert.equal(await projects.delete(project.id), true);
}

async function testDailyNoteRoundTrip(ctx: SectionContext): Promise<void> {
  const { dailyNotes } = ctx.registry;

  const inserted = await dailyNotes.insert({
    date: "2036-04-22",
    markdown: "# Today\n- integration test\n",
    briefing: "Ship the integration smoke.",
  });
  assert.equal(inserted.date, "2036-04-22");

  const fetched = await dailyNotes.findByDate("2036-04-22");
  assert.equal(fetched?.markdown, "# Today\n- integration test\n");
  assert.equal(fetched?.briefing, "Ship the integration smoke.");

  const upserted = await dailyNotes.upsert({
    date: "2036-04-22",
    markdown: "# Today (edited)\n",
    briefing: null,
  });
  assert.equal(upserted.markdown, "# Today (edited)\n");
  assert.equal(upserted.briefing, null);

  const patched = await dailyNotes.update("2036-04-22", {
    briefing: "Integration smoke green.",
  });
  assert.equal(patched?.briefing, "Integration smoke green.");
  assert.equal(patched?.markdown, "# Today (edited)\n");

  assert.equal(await dailyNotes.delete("2036-04-22"), true);
  assert.equal(await dailyNotes.findByDate("2036-04-22"), undefined);
}

async function testForeignKeyCascadeViaRepositories(
  ctx: SectionContext
): Promise<void> {
  const { projects, kanbanIssues, terminalSessions, syncState, treeNodes } =
    ctx.registry;

  const project = await projects.insert({
    id: "it-cascade-proj",
    title: "Cascade Project",
    path: "/it-cascade-proj",
    position: 0,
  });
  const issue = await kanbanIssues.insert({
    id: "it-cascade-issue",
    tree_node_id: project.id,
    title: "Cascade me",
    status: "todo",
  });
  await terminalSessions.insert({
    id: "it-cascade-term",
    tree_node_id: project.id,
    title: "Cascade Shell",
    shell: "/bin/zsh",
    cwd: "/tmp/cascade",
    status: "active",
  });
  await syncState.upsertByEntity({
    id: "it-cascade-sync",
    entity_type: "kanban_issue",
    entity_id: issue.id,
    tree_node_id: project.id,
    remote_id: "gid://issue/cascade",
    status: "idle",
  });

  // Deleting the project through the generic tree repo triggers the
  // FK cascade at the SQLite layer (which the fake driver cannot model).
  assert.equal(await treeNodes.delete(project.id), true);

  assert.equal(
    await kanbanIssues.findById(issue.id),
    undefined,
    "kanban_issues must cascade-delete when the owning project is removed",
  );
  assert.equal(
    await terminalSessions.findById("it-cascade-term"),
    undefined,
    "terminal_sessions must cascade-delete when the owning project is removed",
  );
  assert.equal(
    await syncState.findById("it-cascade-sync"),
    undefined,
    "sync_state must cascade-delete when the owning project is removed",
  );
}

async function testTransactionalRollback(ctx: SectionContext): Promise<void> {
  const { registry } = ctx;

  await assert.rejects(
    registry.transaction(async (tx) => {
      await tx.projects.insert({
        id: "it-rollback-proj",
        title: "Rolled back",
        path: "/it-rollback-proj",
        position: 0,
      });
      throw new Error("rollback-please");
    }),
    /rollback-please/,
  );

  assert.equal(
    await registry.projects.findById("it-rollback-proj"),
    undefined,
    "failed transactions must not leave rows behind",
  );
}

async function main(): Promise<void> {
  __resetConnectionCacheForTests();
  const handle = await tryOpenMemoryConnection();
  if (!handle) {
    console.log(
      "✓ @vibonitor/db repository integration smoke test SKIPPED (no native binding)"
    );
    return;
  }

  try {
    await migrateUp({ driver: handle.driver, migrations });

    console.log("1. app_meta round-trip");
    await withFreshRegistry(handle, "2036-01-01T00:00:00.000Z", testAppMetaRoundTrip);
    console.log("2. tree_nodes round-trip");
    await withFreshRegistry(handle, "2036-01-02T00:00:00.000Z", testTreeNodesRoundTrip);
    console.log("3. project/folder/file round-trip");
    await withFreshRegistry(
      handle,
      "2036-01-03T00:00:00.000Z",
      testProjectFolderFileRoundTrip,
    );
    console.log("4. kanban_issues round-trip");
    await withFreshRegistry(
      handle,
      "2036-01-04T00:00:00.000Z",
      testKanbanIssueRoundTrip,
    );
    console.log("5. terminal_sessions round-trip");
    await withFreshRegistry(
      handle,
      "2036-01-05T00:00:00.000Z",
      testTerminalSessionRoundTrip,
    );
    console.log("6. sync_state round-trip");
    await withFreshRegistry(
      handle,
      "2036-01-06T00:00:00.000Z",
      testSyncStateRoundTrip,
    );
    console.log("7. sync_base_snapshots round-trip");
    await withFreshRegistry(
      handle,
      "2036-01-07T00:00:00.000Z",
      testSyncBaseSnapshotRoundTrip,
    );
    console.log("8. manifest + scope + roadmap round-trip");
    await withFreshRegistry(
      handle,
      "2036-01-08T00:00:00.000Z",
      testManifestAndScopeAndRoadmapRoundTrip,
    );
    console.log("9. daily_note round-trip");
    await withFreshRegistry(
      handle,
      "2036-01-09T00:00:00.000Z",
      testDailyNoteRoundTrip,
    );
    console.log("10. FK cascade via repositories");
    await withFreshRegistry(
      handle,
      "2036-01-10T00:00:00.000Z",
      testForeignKeyCascadeViaRepositories,
    );
    console.log("11. transactional rollback");
    await withFreshRegistry(
      handle,
      "2036-01-11T00:00:00.000Z",
      testTransactionalRollback,
    );

    console.log("✓ @vibonitor/db repository integration smoke test passed");
  } finally {
    await handle.close();
    __resetConnectionCacheForTests();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

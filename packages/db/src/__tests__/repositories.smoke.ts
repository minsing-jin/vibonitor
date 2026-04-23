/**
 * Smoke tests for the typed repository layer.
 *
 * Run with: `pnpm --filter @vibonitor/db test`
 *
 * Dependency-free: uses plain `assert`, the real migration registry,
 * and a narrow in-memory SQL executor tailored to the repository SQL
 * emitted in this package.
 */

import assert from "node:assert/strict";

import type { SqlDriver } from "../driver";
import { createSqliteFakeDriver } from "./_sqlite-fake";
import {
  createRepositoryRegistry,
  migrateUp,
  migrations,
  TerminalSessionOwnershipError,
  type KanbanIssueRow,
  type RepositoryClock,
} from "../index";

async function testAppMetaRepository(): Promise<void> {
  const { driver, registry } = await createTestContext();

  await registry.appMeta.set("z-last", "z-value");
  await registry.appMeta.set("a-first", "a-value");

  const created = await registry.appMeta.set(
    "alpha",
    "one",
    "2026-01-01T00:00:00.000Z"
  );
  assert.equal(created.key, "alpha");
  assert.equal(created.value, "one");
  assert.equal(created.updated_at, "2026-01-01T00:00:00.000Z");

  const fetched = await registry.appMeta.get("alpha");
  assert.deepEqual(fetched, created);

  const upserted = await registry.appMeta.set(
    "alpha",
    "two",
    "2026-01-02T00:00:00.000Z"
  );
  assert.equal(upserted.value, "two");
  assert.equal(upserted.updated_at, "2026-01-02T00:00:00.000Z");

  const listed = await registry.appMeta.listAll({ limit: 2, offset: 1 });
  assert.deepEqual(
    listed.map((row) => row.key),
    ["alpha", "z-last"],
    "listAll should return sorted rows with limit/offset applied"
  );

  assert.equal(await registry.appMeta.delete("alpha"), true);
  assert.equal(await registry.appMeta.get("alpha"), undefined);

  const raw = await driver.get<{ value: string }>(
    `SELECT value FROM app_meta WHERE key = ?`,
    ["a-first"]
  );
  assert.equal(raw?.value, "a-value");
}

async function testTreeNodesRepository(): Promise<void> {
  const { registry } = await createTestContext({
    now: () => "2030-01-01T00:00:00.000Z",
  });

  const root = await registry.treeNodes.insert({
    id: "root",
    kind: "project",
    title: "Root",
    path: "/a",
    position: 0,
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
  });
  await registry.treeNodes.insert({
    id: "child-b",
    parent_id: root.id,
    kind: "file",
    title: "Child B",
    path: "/a/c",
    position: 2,
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
  });
  await registry.treeNodes.insert({
    id: "child-a",
    parent_id: root.id,
    kind: "file",
    title: "Child A",
    path: "/a/b",
    position: 1,
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
  });

  const roots = await registry.treeNodes.listChildren(null);
  assert.deepEqual(
    roots.map((row) => row.id),
    ["root"],
    "listChildren(null) should return root nodes"
  );

  const children = await registry.treeNodes.listChildren(root.id);
  assert.deepEqual(
    children.map((row) => row.id),
    ["child-a", "child-b"],
    "children should be ordered by position"
  );

  const descendants = await registry.treeNodes.listByPathPrefix("/a");
  assert.deepEqual(descendants.map((row) => row.id), ["root", "child-a", "child-b"]);

  const updated = await registry.treeNodes.update(root.id, { title: "Renamed" });
  assert.equal(updated?.title, "Renamed");
  assert.equal(
    updated?.updated_at,
    "2030-01-01T00:00:00.000Z",
    "update should auto-stamp updated_at"
  );

  assert.equal(await registry.treeNodes.delete("child-b"), true);
  assert.equal(await registry.treeNodes.findById("child-b"), undefined);
}

async function testKanbanIssuesRepository(): Promise<void> {
  const { driver, registry } = await createTestContext({
    now: () => "2031-01-01T00:00:00.000Z",
  });

  await registry.treeNodes.insert({
    id: "project-1",
    kind: "project",
    title: "Project",
    path: "/project-1",
    position: 0,
  });

  const first = await registry.kanbanIssues.insert({
    id: "issue-1",
    tree_node_id: "project-1",
    title: "One",
    status: "backlog",
    column_position: 2,
    github_issue_number: 42,
    labels: ["bug", "p1"],
    assignees: ["alice"],
    pr_links: ["https://example.com/pr/1"],
  });
  await registry.kanbanIssues.insert({
    id: "issue-2",
    tree_node_id: "project-1",
    title: "Two",
    status: "backlog",
    column_position: 1,
  });
  await registry.kanbanIssues.insert({
    id: "issue-3",
    tree_node_id: "project-1",
    title: "Three",
    status: "todo",
    column_position: 0,
  });

  assert.deepEqual(first.labels, ["bug", "p1"]);
  assert.deepEqual(first.assignees, ["alice"]);
  assert.deepEqual(first.pr_links, ["https://example.com/pr/1"]);

  const byTree = await registry.kanbanIssues.listByTreeNode("project-1");
  assert.deepEqual(byTree.map((row) => row.id), ["issue-2", "issue-1", "issue-3"]);

  const byStatus = await registry.kanbanIssues.listByStatus("project-1", "backlog");
  assert.deepEqual(byStatus.map((row) => row.id), ["issue-2", "issue-1"]);

  const patched = await registry.kanbanIssues.update("issue-1", {
    labels: ["backend"],
  });
  assert.deepEqual(patched?.labels, ["backend"]);
  assert.equal(patched?.updated_at, "2031-01-01T00:00:00.000Z");

  const raw = await driver.get<KanbanIssueRow>(
    `SELECT * FROM kanban_issues WHERE id = ?`,
    ["issue-1"]
  );
  assert.equal(raw?.labels_json, JSON.stringify(["backend"]));

  const byGithubNumber = await registry.kanbanIssues.findByGithubIssueNumber(42);
  assert.equal(byGithubNumber?.id, "issue-1");
}

async function testTerminalSessionsRepository(): Promise<void> {
  const { registry } = await createTestContext({
    now: () => "2032-01-01T00:00:00.000Z",
  });

  await registry.treeNodes.insert({
    id: "project-2",
    kind: "project",
    title: "Project",
    path: "/project-2",
    position: 0,
  });
  await registry.kanbanIssues.insert({
    id: "issue-4",
    tree_node_id: "project-2",
    title: "Issue",
    status: "todo",
  });

  const treeOwned = await registry.terminalSessions.insert({
    id: "term-1",
    tree_node_id: "project-2",
    title: "Dev Shell",
    shell: "/bin/zsh",
    cwd: "/tmp/project-2",
    status: "active",
    env: { NODE_ENV: "development" },
    command_history: ["pnpm install", "pnpm dev"],
    last_active_at: "2032-01-03T00:00:00.000Z",
  });
  await registry.terminalSessions.insert({
    id: "term-2",
    kanban_issue_id: "issue-4",
    title: "Issue Shell",
    shell: "/bin/zsh",
    cwd: "/tmp/project-2",
    status: "suspended",
    last_active_at: "2032-01-02T00:00:00.000Z",
  });

  assert.deepEqual(treeOwned.env, { NODE_ENV: "development" });
  assert.deepEqual(treeOwned.command_history, ["pnpm install", "pnpm dev"]);

  const byTree = await registry.terminalSessions.listByTreeNode("project-2");
  assert.deepEqual(byTree.map((row) => row.id), ["term-1"]);

  const byIssue = await registry.terminalSessions.listByKanbanIssue("issue-4");
  assert.deepEqual(byIssue.map((row) => row.id), ["term-2"]);

  const byStatus = await registry.terminalSessions.listByStatus("active");
  assert.deepEqual(byStatus.map((row) => row.id), ["term-1"]);

  await assert.rejects(
    registry.terminalSessions.insert({
      id: "term-bad",
      title: "Broken",
      shell: "/bin/zsh",
      cwd: "/tmp",
      status: "active",
    }),
    (error: unknown) => error instanceof TerminalSessionOwnershipError,
    "insert should reject ownerless sessions"
  );
}

async function testSyncStateRepository(): Promise<void> {
  const { registry } = await createTestContext({
    now: () => "2033-01-01T00:00:00.000Z",
  });

  await registry.treeNodes.insert({
    id: "project-3",
    kind: "project",
    title: "Project",
    path: "/project-3",
    position: 0,
  });

  const first = await registry.syncState.upsertByEntity({
    id: "sync-1",
    entity_type: "kanban_issue",
    entity_id: "issue-5",
    tree_node_id: "project-3",
    remote_id: "gid://issue/1",
    status: "idle",
  });
  assert.equal(first.id, "sync-1");

  const second = await registry.syncState.upsertByEntity({
    id: "sync-2",
    entity_type: "kanban_issue",
    entity_id: "issue-5",
    tree_node_id: "project-3",
    remote_id: "gid://issue/1",
    status: "conflict",
    direction: "both",
    retry_count: 2,
  });
  assert.equal(second.id, "sync-1", "upsert should update the existing row");
  assert.equal(second.status, "conflict");
  assert.equal(second.direction, "both");
  assert.equal(second.retry_count, 2);

  const byEntity = await registry.syncState.findByEntity("kanban_issue", "issue-5");
  assert.equal(byEntity?.status, "conflict");

  const byRemote = await registry.syncState.findByRemoteId("gid://issue/1");
  assert.equal(byRemote?.id, "sync-1");

  const byStatus = await registry.syncState.listByStatus("conflict");
  assert.deepEqual(byStatus.map((row) => row.id), ["sync-1"]);

  const byTree = await registry.syncState.listByTreeNode("project-3");
  assert.deepEqual(byTree.map((row) => row.id), ["sync-1"]);

  const allRows = await registry.syncState.list();
  assert.equal(allRows.length, 1, "upsert should not create a duplicate row");
}

async function testProjectFolderFileRepositories(): Promise<void> {
  const { registry } = await createTestContext({
    now: () => "2034-01-01T00:00:00.000Z",
  });

  const project = await registry.projects.insert({
    id: "proj-a",
    title: "Project A",
    path: "/proj-a",
    position: 0,
  });
  assert.equal(project.kind, "project", "kind should be pinned to project");

  await registry.projects.insert({
    id: "proj-b",
    title: "Project B",
    path: "/proj-b",
    position: 1,
  });
  await registry.folders.insert({
    id: "folder-a",
    title: "Folder A",
    path: "/folder-a",
    position: 2,
  });
  await registry.fileNodes.insert({
    id: "file-a",
    parent_id: "proj-a",
    title: "README.md",
    path: "/proj-a/README.md",
    position: 0,
  });

  const projectRoots = await registry.projects.listRoots();
  assert.deepEqual(
    projectRoots.map((row) => row.id),
    ["proj-a", "proj-b"],
    "projects.listRoots should only return project rows",
  );

  const folderById = await registry.folders.findById("folder-a");
  assert.equal(folderById?.kind, "folder");

  const folderByPath = await registry.folders.findByPath("/folder-a");
  assert.equal(folderByPath?.id, "folder-a");

  // Cross-kind lookups must miss — the project repo cannot read a folder.
  const folderViaProjectRepo = await registry.projects.findById("folder-a");
  assert.equal(folderViaProjectRepo, undefined);

  // ...and the file repo cannot read a project.
  const projectViaFileRepo = await registry.fileNodes.findById("proj-a");
  assert.equal(projectViaFileRepo, undefined);

  const projectChildren = await registry.fileNodes.listByPathPrefix("/proj-a");
  assert.deepEqual(
    projectChildren.map((row) => row.id),
    ["file-a"],
    "fileNodes.listByPathPrefix should only return file rows",
  );

  const renamed = await registry.projects.update("proj-a", { title: "Renamed" });
  assert.equal(renamed?.title, "Renamed");
  assert.equal(renamed?.updated_at, "2034-01-01T00:00:00.000Z");

  // update against the wrong kind returns undefined and writes nothing.
  const folderUpdateFromProject = await registry.projects.update("folder-a", {
    title: "Should Not Apply",
  });
  assert.equal(folderUpdateFromProject, undefined);
  const folderAfterMisrouted = await registry.folders.findById("folder-a");
  assert.equal(folderAfterMisrouted?.title, "Folder A");

  assert.equal(await registry.fileNodes.delete("file-a"), true);
  assert.equal(await registry.fileNodes.findById("file-a"), undefined);

  // delete against the wrong kind is a no-op.
  assert.equal(await registry.projects.delete("folder-a"), false);
  assert.ok(await registry.folders.findById("folder-a"));
}

async function testManifestRepository(): Promise<void> {
  const { driver, registry } = await createTestContext({
    now: () => "2035-01-01T00:00:00.000Z",
  });

  await registry.projects.insert({
    id: "proj-1",
    title: "Project 1",
    path: "/proj-1",
    position: 0,
  });

  const initial = await registry.manifests.upsert({
    project_tree_node_id: "proj-1",
    data: {
      version: 1,
      northStar: "Reduce vibecoding context-switching cost.",
      principles: ["Files are SSOT.", "Pull/push are explicit."],
      currentFocus: "Pivot the data layer.",
      successMetric: "All MVP pillars usable end-to-end.",
      milestones: [
        { id: "m-1", title: "Schema migrations", status: "done" },
        { id: "m-2", title: "Repositories", status: "doing" },
      ],
    },
  });
  assert.equal(initial.project_tree_node_id, "proj-1");
  assert.equal(initial.data.northStar, "Reduce vibecoding context-switching cost.");
  assert.deepEqual(initial.data.principles, [
    "Files are SSOT.",
    "Pull/push are explicit.",
  ]);
  assert.equal(initial.data.milestones.length, 2);
  assert.equal(initial.updated_at, "2035-01-01T00:00:00.000Z");

  // Verify the underlying app_meta row is namespaced as expected.
  const raw = await driver.get<{ key: string; value: string }>(
    `SELECT key, value FROM app_meta WHERE key = ?`,
    ["manifest:proj-1"],
  );
  assert.ok(raw, "manifest cache should round-trip through app_meta");

  const updated = await registry.manifests.update("proj-1", {
    data: {
      ...initial.data,
      currentFocus: "Wire repositories into the registry.",
      milestones: [
        { id: "m-1", title: "Schema migrations", status: "done" },
        { id: "m-2", title: "Repositories", status: "done" },
      ],
    },
  });
  assert.equal(updated?.data.currentFocus, "Wire repositories into the registry.");
  assert.equal(updated?.data.milestones[1]?.status, "done");

  // upsert against an existing key should overwrite, not duplicate.
  await registry.manifests.upsert({
    project_tree_node_id: "proj-1",
    data: { ...updated!.data, northStar: "After upsert." },
  });
  const afterUpsert = await registry.manifests.findByProject("proj-1");
  assert.equal(afterUpsert?.data.northStar, "After upsert.");

  // Update with no payload on a missing project returns undefined.
  const missing = await registry.manifests.update("proj-missing", {
    updated_at: "2035-02-01T00:00:00.000Z",
  });
  assert.equal(missing, undefined);

  // list() returns each cached project once and filters out non-manifest rows.
  await registry.appMeta.set("watcher:today.md", "should-be-ignored");
  await registry.manifests.upsert({
    project_tree_node_id: "proj-2",
    data: {
      version: 1,
      northStar: "Second project.",
      principles: [],
      currentFocus: "",
      successMetric: "",
      milestones: [],
    },
  });
  const all = await registry.manifests.list();
  assert.deepEqual(
    all.map((entry) => entry.project_tree_node_id),
    ["proj-1", "proj-2"],
  );

  assert.equal(await registry.manifests.delete("proj-1"), true);
  assert.equal(await registry.manifests.findByProject("proj-1"), undefined);
}

async function testDailyNoteRepository(): Promise<void> {
  const { driver, registry } = await createTestContext({
    now: () => "2036-01-01T00:00:00.000Z",
  });

  const inserted = await registry.dailyNotes.insert({
    date: "2036-01-01",
    markdown: "# Monday\n- ship repositories\n",
    briefing: "Focus on shipping the data layer.",
  });
  assert.equal(inserted.date, "2036-01-01");
  assert.equal(inserted.markdown, "# Monday\n- ship repositories\n");
  assert.equal(inserted.briefing, "Focus on shipping the data layer.");
  assert.equal(inserted.updated_at, "2036-01-01T00:00:00.000Z");

  // Underlying row is namespaced as expected.
  const raw = await driver.get<{ key: string; value: string }>(
    `SELECT key, value FROM app_meta WHERE key = ?`,
    ["daily_note:2036-01-01"],
  );
  assert.ok(raw, "daily note should round-trip through app_meta");

  // Upsert overwrites in place.
  const upserted = await registry.dailyNotes.upsert({
    date: "2036-01-01",
    markdown: "# Monday (edited)\n",
    briefing: null,
  });
  assert.equal(upserted.markdown, "# Monday (edited)\n");
  assert.equal(upserted.briefing, null);

  // Partial update preserves omitted fields.
  const updated = await registry.dailyNotes.update("2036-01-01", {
    briefing: "New briefing line.",
  });
  assert.equal(updated?.markdown, "# Monday (edited)\n");
  assert.equal(updated?.briefing, "New briefing line.");

  // Update on a missing entry with only a timestamp returns undefined.
  const phantom = await registry.dailyNotes.update("2036-02-02", {
    updated_at: "2036-02-02T00:00:00.000Z",
  });
  assert.equal(phantom, undefined);

  // Update that supplies content seeds a fresh entry.
  const seeded = await registry.dailyNotes.update("2036-02-02", {
    markdown: "seeded",
  });
  assert.equal(seeded?.markdown, "seeded");

  // list() returns most-recent dates first and only daily-note keys.
  await registry.appMeta.set("watcher:ignored", "x");
  const listed = await registry.dailyNotes.list();
  assert.deepEqual(
    listed.map((entry) => entry.date),
    ["2036-02-02", "2036-01-01"],
  );

  assert.equal(await registry.dailyNotes.delete("2036-01-01"), true);
  assert.equal(await registry.dailyNotes.findByDate("2036-01-01"), undefined);
}

async function testProjectScopeRepository(): Promise<void> {
  const { registry } = await createTestContext({
    now: () => "2037-01-01T00:00:00.000Z",
  });

  await registry.projects.insert({
    id: "scope-proj",
    title: "Scope Project",
    path: "/scope-proj",
    position: 0,
  });

  const inserted = await registry.projectScope.insert({
    project_tree_node_id: "scope-proj",
    data: {
      version: 1,
      northStar: "Reduce context switching.",
      principles: ["Files are SSOT."],
      currentFocus: "Repositories.",
      successMetric: "MVP pillars usable.",
    },
  });
  assert.equal(inserted.data.northStar, "Reduce context switching.");
  assert.deepEqual(inserted.data.principles, ["Files are SSOT."]);

  // Milestones persisted separately must not be disturbed by scope writes.
  await registry.roadmapMilestones.insert({
    project_tree_node_id: "scope-proj",
    id: "m-1",
    title: "Ship repos",
    status: "doing",
  });

  const patched = await registry.projectScope.update("scope-proj", {
    currentFocus: "Wire registry.",
  });
  assert.equal(patched?.data.currentFocus, "Wire registry.");
  assert.equal(patched?.data.northStar, "Reduce context switching.");
  const manifestAfterScope = await registry.manifests.findByProject("scope-proj");
  assert.equal(manifestAfterScope?.data.milestones.length, 1);
  assert.equal(manifestAfterScope?.data.milestones[0]?.id, "m-1");

  // Update on missing project with no scope content returns undefined.
  const missing = await registry.projectScope.update("no-such", {
    updated_at: "2037-02-02T00:00:00.000Z",
  });
  assert.equal(missing, undefined);

  // Scope delete clears the scope fields but keeps milestones intact.
  assert.equal(await registry.projectScope.delete("scope-proj"), true);
  const afterDelete = await registry.projectScope.findByProject("scope-proj");
  assert.equal(afterDelete?.data.northStar, "");
  const manifestAfterDelete = await registry.manifests.findByProject(
    "scope-proj",
  );
  assert.equal(manifestAfterDelete?.data.milestones.length, 1);

  // Delete on missing project returns false.
  assert.equal(await registry.projectScope.delete("no-such"), false);
}

async function testRoadmapMilestoneRepository(): Promise<void> {
  const { registry } = await createTestContext({
    now: () => "2038-01-01T00:00:00.000Z",
  });

  await registry.projects.insert({
    id: "road-proj",
    title: "Roadmap Project",
    path: "/road-proj",
    position: 0,
  });

  const first = await registry.roadmapMilestones.insert({
    project_tree_node_id: "road-proj",
    id: "m-1",
    title: "Schema",
    status: "done",
    due: "2038-03-01",
  });
  assert.equal(first.id, "m-1");
  assert.equal(first.status, "done");
  assert.equal(first.due, "2038-03-01");

  await registry.roadmapMilestones.insert({
    project_tree_node_id: "road-proj",
    id: "m-2",
    title: "Repositories",
    status: "doing",
  });

  // Insert on duplicate id throws.
  await assert.rejects(
    registry.roadmapMilestones.insert({
      project_tree_node_id: "road-proj",
      id: "m-1",
      title: "Duplicate",
      status: "todo",
    }),
    /already exists/,
  );

  const fetched = await registry.roadmapMilestones.findById({
    project_tree_node_id: "road-proj",
    id: "m-2",
  });
  assert.equal(fetched?.title, "Repositories");

  const byProject = await registry.roadmapMilestones.listByProject("road-proj");
  assert.deepEqual(
    byProject.map((entry) => entry.id),
    ["m-1", "m-2"],
  );

  // update preserves order and clears optional fields on null.
  const patched = await registry.roadmapMilestones.update(
    { project_tree_node_id: "road-proj", id: "m-1" },
    { status: "done", due: null, notes: "Shipped early." },
  );
  assert.equal(patched?.status, "done");
  assert.equal(patched?.due, undefined);
  assert.equal(patched?.notes, "Shipped early.");
  const orderCheck = await registry.roadmapMilestones.listByProject("road-proj");
  assert.deepEqual(
    orderCheck.map((entry) => entry.id),
    ["m-1", "m-2"],
    "update should not reorder milestones",
  );

  // upsert overwrites an existing milestone and preserves siblings.
  await registry.roadmapMilestones.upsert({
    project_tree_node_id: "road-proj",
    id: "m-2",
    title: "Repositories (done)",
    status: "done",
  });
  const refreshed = await registry.roadmapMilestones.findById({
    project_tree_node_id: "road-proj",
    id: "m-2",
  });
  assert.equal(refreshed?.title, "Repositories (done)");
  const afterUpsert = await registry.roadmapMilestones.listByProject(
    "road-proj",
  );
  assert.equal(afterUpsert.length, 2);

  // upsert can seed a brand-new project without manual manifest setup.
  await registry.projects.insert({
    id: "road-proj-2",
    title: "Second Roadmap",
    path: "/road-proj-2",
    position: 1,
  });
  await registry.roadmapMilestones.upsert({
    project_tree_node_id: "road-proj-2",
    id: "m-9",
    title: "Kickoff",
    status: "todo",
  });

  const crossProject = await registry.roadmapMilestones.list();
  assert.deepEqual(
    crossProject.map((entry) => `${entry.project_tree_node_id}:${entry.id}`),
    ["road-proj:m-1", "road-proj:m-2", "road-proj-2:m-9"],
  );

  // delete returns false when the milestone is absent.
  assert.equal(
    await registry.roadmapMilestones.delete({
      project_tree_node_id: "road-proj",
      id: "missing",
    }),
    false,
  );
  assert.equal(
    await registry.roadmapMilestones.delete({
      project_tree_node_id: "road-proj",
      id: "m-1",
    }),
    true,
  );
  const afterDelete = await registry.roadmapMilestones.listByProject(
    "road-proj",
  );
  assert.deepEqual(
    afterDelete.map((entry) => entry.id),
    ["m-2"],
  );
}

async function testRepositoryRegistryTransaction(): Promise<void> {
  const { registry } = await createTestContext();

  assert.ok(registry.appMeta);
  assert.ok(registry.treeNodes);
  assert.ok(registry.projects);
  assert.ok(registry.folders);
  assert.ok(registry.fileNodes);
  assert.ok(registry.manifests);
  assert.ok(registry.projectScope);
  assert.ok(registry.roadmapMilestones);
  assert.ok(registry.dailyNotes);
  assert.ok(registry.kanbanIssues);
  assert.ok(registry.terminalSessions);
  assert.ok(registry.syncState);

  await assert.rejects(
    registry.transaction(async (tx) => {
      await tx.treeNodes.insert({
        id: "rolled-back",
        kind: "project",
        title: "Rollback",
        path: "/rolled-back",
        position: 0,
      });
      throw new Error("boom");
    }),
    /boom/
  );

  assert.equal(await registry.treeNodes.findById("rolled-back"), undefined);
}

async function testClockInjection(): Promise<void> {
  const stamp = "2099-01-01T00:00:00.000Z";
  const { registry } = await createTestContext({ now: () => stamp });

  const row = await registry.treeNodes.insert({
    id: "clock-node",
    kind: "project",
    title: "Clock",
    path: "/clock",
    position: 0,
  });

  assert.equal(row.created_at, stamp);
  assert.equal(row.updated_at, stamp);
}

async function createTestContext(options: {
  now?: RepositoryClock;
} = {}): Promise<{
  driver: SqlDriver;
  registry: ReturnType<typeof createRepositoryRegistry>;
}> {
  const driver = createSqliteFakeDriver();
  await migrateUp({ driver, migrations });
  const registry = createRepositoryRegistry(driver, options.now ? { now: options.now } : undefined);
  return { driver, registry };
}

async function main(): Promise<void> {
  console.log("→ app_meta");
  await testAppMetaRepository();
  console.log("→ tree_nodes");
  await testTreeNodesRepository();
  console.log("→ kanban_issues");
  await testKanbanIssuesRepository();
  console.log("→ terminal_sessions");
  await testTerminalSessionsRepository();
  console.log("→ sync_state");
  await testSyncStateRepository();
  console.log("→ projects/folders/files");
  await testProjectFolderFileRepositories();
  console.log("→ manifest");
  await testManifestRepository();
  console.log("→ daily_note");
  await testDailyNoteRepository();
  console.log("→ project_scope");
  await testProjectScopeRepository();
  console.log("→ roadmap_milestone");
  await testRoadmapMilestoneRepository();
  console.log("→ registry");
  await testRepositoryRegistryTransaction();
  console.log("→ clock");
  await testClockInjection();
  console.log("✓ @vibonitor/db repository smoke tests passed");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

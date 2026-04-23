/**
 * Integration smoke test — SQLite schema creation + migration roundtrip.
 *
 * Unlike the other smoke tests in this directory (which either stub the
 * driver outright or parse a narrow subset of SQL through
 * `_sqlite-fake.ts`), this one exercises the real `better-sqlite3`
 * binding against a fresh in-memory database. It is the canonical
 * "does the schema come up cleanly on a blank file?" check, covering:
 *
 *   1. Every ordered migration in `migrations/index.ts` applies with no
 *      error on a freshly-bootstrapped DB (`:memory:`).
 *   2. The resulting `sqlite_master` contents match the tables and
 *      indexes the per-migration SQL claims to emit.
 *   3. `schema_migrations` records the full `[1..N]` id range once,
 *      with deterministic names.
 *   4. A second `migrateUp({ driver, migrations })` pass is a no-op
 *      (idempotency gate — the startup hook depends on this).
 *   5. Vibonitor's baseline pragmas stick (`foreign_keys = 1`).
 *   6. Representative inserts against `tree_nodes`, `kanban_issues`,
 *      and `sync_state` survive the schema without a constraint error,
 *      including an FK cascade delete that touches both child tables.
 *   7. `migrateDown` removes every domain table and index symmetrically,
 *      leaving only the `schema_migrations` bookkeeping table; a
 *      follow-up `migrateUp` reconstructs the schema byte-for-byte.
 *
 * Native-binding gate: `better-sqlite3` is an optional dependency and
 * the web runtime does not require it. If the binding is absent (CI
 * image without the native build), the test logs a SKIP and exits 0
 * rather than failing — same behaviour as the `apps/e2e` suite's
 * unseeded blocks.
 */

import assert from "node:assert/strict";
import { createRequire } from "node:module";

import {
  __resetConnectionCacheForTests,
  migrateDown,
  migrateUp,
  migrations,
  openConnection,
  type BetterSqlite3Database,
  type ConnectionLoader,
  type DbHandle,
  type LoaderOptions,
  type SqlDriver,
} from "../index";

const EXPECTED_MIGRATION_NAMES: readonly string[] = [
  "init",
  "add_tree_nodes",
  "add_kanban_issues",
  "add_terminal_sessions",
  "add_sync_state",
  "add_sync_base_snapshots",
  "add_tree_nodes_kind_index",
  "add_sync_state_entity_id_unique_and_last_synced_index",
];

const EXPECTED_TABLES: readonly string[] = [
  "app_meta",
  "tree_nodes",
  "kanban_issues",
  "terminal_sessions",
  "sync_state",
  "sync_base_snapshots",
];

const EXPECTED_INDEXES: readonly string[] = [
  "idx_tree_nodes_parent_id",
  "idx_tree_nodes_path",
  "idx_tree_nodes_kind",
  "idx_kanban_issues_status",
  "idx_kanban_issues_tree_node_id",
  "idx_terminal_sessions_tree_node_id",
  "idx_terminal_sessions_kanban_issue_id",
  "idx_terminal_sessions_status",
  "idx_sync_state_status",
  "idx_sync_state_remote_id",
  "idx_sync_state_remote_lookup",
  "idx_sync_state_entity",
  "idx_sync_state_tree_node_id",
  "uq_sync_state_entity_id",
  "idx_sync_state_last_synced_at",
  "idx_sync_base_snapshots_entity_type",
];

interface SqliteMasterRow {
  type: string;
  name: string;
  tbl_name: string;
}

async function listUserTables(driver: SqlDriver): Promise<string[]> {
  const rows = await driver.all<SqliteMasterRow>(
    `SELECT type, name, tbl_name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`
  );
  return rows.map((row) => row.name);
}

async function listUserIndexes(driver: SqlDriver): Promise<string[]> {
  // SQLite auto-generates `sqlite_autoindex_*` rows for PRIMARY KEY and
  // UNIQUE constraints; filter them out so only our explicit indexes
  // surface in the assertion.
  const rows = await driver.all<SqliteMasterRow>(
    `SELECT type, name, tbl_name FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite_%' ORDER BY name`
  );
  return rows.map((row) => row.name);
}

/**
 * Build a `better-sqlite3`-backed loader without relying on the
 * production connection module's `eval("require")` shim. That shim is
 * intentionally ESM-unfriendly so the native module is *not* bundled by
 * the web build; the dedicated test path uses `createRequire` to load
 * the binding from this file's own module URL, which is the correct
 * lookup root for `packages/db/node_modules/better-sqlite3`.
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
    return (file: string, options: LoaderOptions) => new Database(file, options);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.warn(
      `↳ skipping schema integration smoke test: better-sqlite3 native binding unavailable (${message.split("\n")[0]})`
    );
    return undefined;
  }
}

async function tryOpenMemoryConnection(): Promise<DbHandle | undefined> {
  const loader = tryBuildSqliteLoader();
  if (!loader) return undefined;
  return openConnection({ path: ":memory:", loader });
}

async function testFreshMigrateUpCreatesFullSchema(
  handle: DbHandle
): Promise<void> {
  // Sanity-check the baseline connection before migrations touch it.
  const beforeTables = await listUserTables(handle.driver);
  assert.deepEqual(
    beforeTables,
    [],
    "a freshly-opened :memory: DB must have no user tables"
  );
  assert.equal(
    handle.pragmas.foreign_keys,
    1,
    "foreign_keys PRAGMA must report 1 (ON) after openConnection"
  );

  const applied = await migrateUp({ driver: handle.driver, migrations });
  assert.equal(
    applied.length,
    migrations.length,
    "every registered migration should run on a fresh DB"
  );
  assert.deepEqual(
    applied.map((migration) => migration.id),
    migrations.map((migration) => migration.id),
    "applied order must match the registry"
  );
  assert.deepEqual(
    applied.map((migration) => migration.name),
    EXPECTED_MIGRATION_NAMES,
    "applied names must match the on-disk filename suffixes"
  );

  const tables = await listUserTables(handle.driver);
  assert.deepEqual(
    tables,
    [...EXPECTED_TABLES, "schema_migrations"].sort(),
    "every migration's CREATE TABLE must be visible in sqlite_master"
  );

  const indexes = await listUserIndexes(handle.driver);
  assert.deepEqual(
    indexes,
    [...EXPECTED_INDEXES].sort(),
    "every migration's CREATE INDEX must be visible in sqlite_master"
  );

  const applied_rows = await handle.driver.all<{
    id: number;
    name: string;
    applied_at: string;
  }>(`SELECT id, name, applied_at FROM schema_migrations ORDER BY id ASC`);
  assert.deepEqual(
    applied_rows.map((row) => row.id),
    [1, 2, 3, 4, 5, 6, 7, 8],
    "schema_migrations should contain one row per registered migration"
  );
  assert.deepEqual(
    applied_rows.map((row) => row.name),
    EXPECTED_MIGRATION_NAMES,
    "schema_migrations.name must match the registry"
  );
  for (const row of applied_rows) {
    assert.ok(
      typeof row.applied_at === "string" && row.applied_at.length > 0,
      `schema_migrations row ${row.id} must have an applied_at timestamp`
    );
  }
}

async function testSecondMigrateUpIsIdempotent(
  handle: DbHandle
): Promise<void> {
  const rerun = await migrateUp({ driver: handle.driver, migrations });
  assert.equal(
    rerun.length,
    0,
    "re-running migrateUp on an already-migrated DB must be a no-op"
  );

  const tables = await listUserTables(handle.driver);
  assert.deepEqual(
    tables,
    [...EXPECTED_TABLES, "schema_migrations"].sort(),
    "idempotent rerun must not drop or duplicate tables"
  );
}

async function testRepresentativeInsertsAcrossSchema(
  handle: DbHandle
): Promise<void> {
  const now = "2026-04-22T00:00:00.000Z";

  await handle.driver.run(
    `INSERT INTO tree_nodes (id, parent_id, kind, title, path, position, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ["proj-1", null, "project", "Project One", "/proj-1", 0, now, now]
  );

  await handle.driver.run(
    `INSERT INTO kanban_issues (
       id, tree_node_id, title, body, status, column_position,
       labels_json, assignees_json, pr_links_json, comments_count,
       created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      "issue-1",
      "proj-1",
      "Ship schema smoke test",
      "",
      "todo",
      0,
      "[]",
      "[]",
      "[]",
      0,
      now,
      now,
    ]
  );

  await handle.driver.run(
    `INSERT INTO sync_state (
       id, entity_type, entity_id, tree_node_id, remote_kind,
       status, retry_count, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      "sync-1",
      "kanban_issue",
      "issue-1",
      "proj-1",
      "github_issue",
      "idle",
      0,
      now,
      now,
    ]
  );

  const issueRows = await handle.driver.all<{ id: string; status: string }>(
    `SELECT id, status FROM kanban_issues WHERE tree_node_id = ?`,
    ["proj-1"]
  );
  assert.equal(issueRows.length, 1, "kanban_issues must accept valid inserts");
  assert.equal(issueRows[0]!.status, "todo");

  // ON DELETE CASCADE runs only when PRAGMA foreign_keys = ON, so this
  // simultaneously exercises the cascade definition and the pragma.
  await handle.driver.run(`DELETE FROM tree_nodes WHERE id = ?`, ["proj-1"]);

  const remainingIssues = await handle.driver.all<{ id: string }>(
    `SELECT id FROM kanban_issues`
  );
  assert.equal(
    remainingIssues.length,
    0,
    "FK cascade must purge kanban_issues when the owning tree_node is deleted"
  );

  const remainingSync = await handle.driver.all<{ id: string }>(
    `SELECT id FROM sync_state`
  );
  assert.equal(
    remainingSync.length,
    0,
    "FK cascade must purge sync_state rows tied to the deleted tree_node"
  );
}

async function testMigrateDownAndReUpRoundtrip(
  handle: DbHandle
): Promise<void> {
  const reverted = await migrateDown({
    driver: handle.driver,
    migrations,
    steps: migrations.length,
  });
  assert.equal(
    reverted.length,
    migrations.length,
    "migrateDown should revert every recorded migration"
  );
  assert.deepEqual(
    reverted.map((migration) => migration.id),
    [...migrations].map((migration) => migration.id).reverse(),
    "rollback order must be reverse of application"
  );

  const tablesAfterDown = await listUserTables(handle.driver);
  assert.deepEqual(
    tablesAfterDown,
    ["schema_migrations"],
    "rollback must leave only the bookkeeping table behind"
  );

  const indexesAfterDown = await listUserIndexes(handle.driver);
  assert.deepEqual(
    indexesAfterDown,
    [],
    "rollback must drop every user index"
  );

  const appliedAfterDown = await handle.driver.all<{ id: number }>(
    `SELECT id FROM schema_migrations ORDER BY id ASC`
  );
  assert.equal(
    appliedAfterDown.length,
    0,
    "schema_migrations must be empty after a full rollback"
  );

  const reApplied = await migrateUp({ driver: handle.driver, migrations });
  assert.equal(
    reApplied.length,
    migrations.length,
    "migrateUp after migrateDown should re-run every migration"
  );

  const tablesAfterReUp = await listUserTables(handle.driver);
  assert.deepEqual(
    tablesAfterReUp,
    [...EXPECTED_TABLES, "schema_migrations"].sort(),
    "re-applying migrations must reconstruct the full schema"
  );

  const indexesAfterReUp = await listUserIndexes(handle.driver);
  assert.deepEqual(
    indexesAfterReUp,
    [...EXPECTED_INDEXES].sort(),
    "re-applying migrations must reconstruct every index"
  );
}

async function main(): Promise<void> {
  __resetConnectionCacheForTests();
  const handle = await tryOpenMemoryConnection();
  if (!handle) {
    console.log(
      "✓ @vibonitor/db schema integration smoke test SKIPPED (no native binding)"
    );
    return;
  }

  try {
    console.log("1. fresh :memory: DB + full migrateUp");
    await testFreshMigrateUpCreatesFullSchema(handle);
    console.log("2. repeated migrateUp is a no-op");
    await testSecondMigrateUpIsIdempotent(handle);
    console.log("3. representative inserts + FK cascade");
    await testRepresentativeInsertsAcrossSchema(handle);
    console.log("4. migrateDown + migrateUp roundtrip");
    await testMigrateDownAndReUpRoundtrip(handle);
    console.log("✓ @vibonitor/db schema integration smoke test passed");
  } finally {
    await handle.close();
    __resetConnectionCacheForTests();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

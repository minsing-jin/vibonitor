/**
 * Smoke tests for migration discovery and the startup hook.
 *
 * These checks keep the hand-curated registry honest against the
 * migration files on disk, and they verify that the startup helper can
 * safely run on every process boot without depending on a real native
 * SQLite binding during scaffolding.
 */

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import {
  __resetConnectionCacheForTests,
  assertRegistryMatchesDiscovery,
  closeDbHandle,
  discoverMigrations,
  migrations,
  openConnection,
  runMigrationsOnStartup,
  type ConnectionLoader,
} from "../index";
import type {
  BetterSqlite3Database,
  BetterSqlite3Statement,
} from "../adapters/better-sqlite3";

interface FakeAppliedMigrationRow {
  id: number;
  name: string;
  applied_at: string;
}

interface FakeDbState {
  execLog: string[];
  pragmas: Record<string, string | number>;
  appliedMigrations: FakeAppliedMigrationRow[];
  readonly closed: boolean;
  db: BetterSqlite3Database;
}

function createFakeDb(): FakeDbState {
  const execLog: string[] = [];
  const pragmas: Record<string, string | number> = {};
  const appliedMigrations: FakeAppliedMigrationRow[] = [];
  let closed = false;

  const prepare = (sql: string): BetterSqlite3Statement => {
    const pragmaGet = sql.match(/^\s*PRAGMA\s+(\w+)\s*$/i);
    const selectApplied = /\bSELECT\s+id,\s*name,\s*applied_at\s+FROM\s+schema_migrations\b/i.test(
      sql
    );
    const insertApplied = /\bINSERT\s+INTO\s+schema_migrations\b/i.test(sql);
    const deleteApplied = /\bDELETE\s+FROM\s+schema_migrations\s+WHERE\s+id\s*=\s*\?/i.test(
      sql
    );

    return {
      run: (...params: unknown[]) => {
        if (insertApplied) {
          const [idValue, nameValue, appliedAtValue] = params;
          const id = Number(idValue);
          const row = {
            id,
            name: String(nameValue),
            applied_at: String(appliedAtValue),
          };
          const existingIndex = appliedMigrations.findIndex(
            (entry) => entry.id === id
          );
          if (existingIndex >= 0) {
            appliedMigrations.splice(existingIndex, 1, row);
          } else {
            appliedMigrations.push(row);
            appliedMigrations.sort((left, right) => left.id - right.id);
          }
          return { changes: 1, lastInsertRowid: id };
        }

        if (deleteApplied) {
          const [idValue] = params;
          const id = Number(idValue);
          const index = appliedMigrations.findIndex((entry) => entry.id === id);
          if (index >= 0) {
            appliedMigrations.splice(index, 1);
            return { changes: 1, lastInsertRowid: 0 };
          }
          return { changes: 0, lastInsertRowid: 0 };
        }

        return { changes: 0, lastInsertRowid: 0 };
      },
      all: () => {
        if (selectApplied) {
          return appliedMigrations.map((row) => ({ ...row }));
        }
        return [];
      },
      get: () => {
        if (pragmaGet) {
          const key = pragmaGet[1].toLowerCase();
          if (key in pragmas) return { [key]: pragmas[key] };
        }
        return undefined;
      },
    };
  };

  const db: BetterSqlite3Database = {
    exec(sql: string) {
      if (closed) throw new Error("fake db is closed");
      execLog.push(sql);
      const assign = sql.match(/^\s*PRAGMA\s+(\w+)\s*=\s*(.+?)\s*;?\s*$/i);
      if (assign) {
        const [, key, rawValue] = assign;
        const normalized = rawValue.trim();
        const asNumber = Number(normalized);
        pragmas[key.toLowerCase()] =
          Number.isFinite(asNumber) && /^-?\d+$/.test(normalized)
            ? asNumber
            : normalized;
      }
    },
    prepare,
    close() {
      closed = true;
    },
  };

  return {
    execLog,
    pragmas,
    appliedMigrations,
    get closed() {
      return closed;
    },
    db,
  };
}

function makeLoader(state: FakeDbState): ConnectionLoader {
  return async () => state.db;
}

async function testDiscoverBuiltInMigrations(): Promise<void> {
  const discovered = await discoverMigrations();
  const expectedNames = [
    "init",
    "add_tree_nodes",
    "add_kanban_issues",
    "add_terminal_sessions",
    "add_sync_state",
    "add_sync_base_snapshots",
    "add_tree_nodes_kind_index",
    "add_sync_state_entity_id_unique_and_last_synced_index",
  ];

  assert.equal(discovered.length, 8, "should discover the built-in migrations");
  assert.deepEqual(
    discovered.map((entry) => entry.id),
    [1, 2, 3, 4, 5, 6, 7, 8]
  );
  assert.deepEqual(
    discovered.map((entry) => entry.name),
    expectedNames
  );
  for (const entry of discovered) {
    assert.ok(path.isAbsolute(entry.file), "discovered file path should be absolute");
    assert.equal(entry.migration.id, entry.id);
    assert.equal(entry.migration.name, entry.name);
  }
}

async function testDiscoverRejectsMismatchedIds(): Promise<void> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "vibonitor-db-discovery-"));
  const file = path.join(tmpDir, "0001_fake_migration.ts");

  try {
    fs.writeFileSync(file, "// loader override supplies the module");

    await assert.rejects(
      discoverMigrations({
        dir: tmpDir,
        loader: async () => ({
          migration0001: {
            id: 2,
            name: "fake_migration",
            up: async () => {},
            down: async () => {},
          },
        }),
      }),
      /exports id 2, but filename prefix is 0001/,
      "mismatched migration ids should fail fast"
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function testRegistryAssertion(): Promise<void> {
  await assert.doesNotReject(
    assertRegistryMatchesDiscovery(migrations),
    "built-in registry should match discovery"
  );

  await assert.rejects(
    assertRegistryMatchesDiscovery([]),
    /missing from registry/,
    "empty registry should drift from discovered files"
  );
}

async function testRunMigrationsOnStartupIsIdempotent(): Promise<void> {
  __resetConnectionCacheForTests();
  const state = createFakeDb();
  const loader = makeLoader(state);
  const logMessages: string[] = [];

  try {
    const first = await runMigrationsOnStartup({
      dbPath: ":memory:",
      loader,
      logger: (message) => {
        logMessages.push(message);
      },
    });
    assert.deepEqual(first.appliedIds, [1, 2, 3, 4, 5, 6, 7, 8]);
    assert.deepEqual(first.pendingIds, []);
    assert.equal(first.totalApplied, 8);
    assert.equal(first.totalRegistered, 8);
    assert.ok(first.durationMs >= 0);
    assert.ok(
      logMessages.some((message) =>
        message.startsWith("[vibonitor/db] applied 8 migration(s) in ")
      ),
      "startup summary line should be logged"
    );

    const second = await runMigrationsOnStartup({
      dbPath: ":memory:",
      loader,
    });
    assert.deepEqual(second.appliedIds, []);
    assert.deepEqual(second.pendingIds, []);
    assert.equal(second.totalApplied, 8);
    assert.equal(second.totalRegistered, 8);
  } finally {
    await closeDbHandle(":memory:");
    __resetConnectionCacheForTests();
  }
}

async function testExplicitHandleStaysOpen(): Promise<void> {
  __resetConnectionCacheForTests();
  const state = createFakeDb();
  const handle = await openConnection({
    path: ":memory:",
    loader: makeLoader(state),
  });

  try {
    const result = await runMigrationsOnStartup({ handle });
    assert.deepEqual(result.pendingIds, []);
    assert.equal(handle.closed, false);
    assert.equal(state.closed, false);
  } finally {
    await handle.close();
    __resetConnectionCacheForTests();
  }
}

async function main(): Promise<void> {
  console.log("1. discoverMigrations finds the built-in migration files");
  await testDiscoverBuiltInMigrations();
  console.log("2. discoverMigrations rejects filename/export id mismatches");
  await testDiscoverRejectsMismatchedIds();
  console.log("3. assertRegistryMatchesDiscovery catches registry drift");
  await testRegistryAssertion();
  console.log("4. runMigrationsOnStartup applies pending work once");
  await testRunMigrationsOnStartupIsIdempotent();
  console.log("5. runMigrationsOnStartup leaves explicit handles open");
  await testExplicitHandleStaysOpen();
  console.log("✓ @vibonitor/db startup smoke tests passed");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

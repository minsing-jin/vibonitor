/**
 * Smoke tests for the SQLite connection module.
 *
 * Runs with: `pnpm --filter @vibonitor/db test`
 *
 * These tests do NOT depend on better-sqlite3 being installed — they
 * inject a structurally-compatible fake via
 * `OpenConnectionOptions.loader`. That keeps scaffolding tests green
 * on CI before the native binding lands in the desktop runtime.
 */

import assert from "node:assert/strict";
import {
  DEFAULT_PRAGMAS,
  __resetConnectionCacheForTests,
  closeDbHandle,
  getDb,
  getDbHandle,
  openConnection,
  peekDbHandle,
  resolveDbPath,
  type ConnectionLoader,
} from "../index";
import type {
  BetterSqlite3Database,
  BetterSqlite3Statement,
} from "../adapters/better-sqlite3";

interface FakeDbState {
  execLog: string[];
  pragmas: Record<string, string | number>;
  closed: boolean;
  db: BetterSqlite3Database;
}

function createFakeDb(): FakeDbState {
  const execLog: string[] = [];
  const pragmas: Record<string, string | number> = {};
  let closed = false;

  const prepare = (sql: string): BetterSqlite3Statement => {
    const pragmaGet = sql.match(/^\s*PRAGMA\s+(\w+)\s*$/i);
    return {
      run: () => ({ changes: 0, lastInsertRowid: 0 }),
      all: () => [],
      get: () => {
        if (pragmaGet) {
          const key = pragmaGet[1].toLowerCase();
          if (key in pragmas) return { [key]: pragmas[key] };
          return undefined;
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
        pragmas[key.toLowerCase()] = Number.isFinite(asNumber) && /^-?\d+$/.test(normalized)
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
    get closed() {
      return closed;
    },
    db,
  } as unknown as FakeDbState;
}

function makeLoader(state: FakeDbState): ConnectionLoader {
  return (_file, _opts) => state.db;
}

async function testAppliesDefaultPragmas(): Promise<void> {
  __resetConnectionCacheForTests();
  const state = createFakeDb();

  const handle = await openConnection({
    path: ":memory:",
    loader: makeLoader(state),
  });

  // journal_mode, foreign_keys, synchronous, busy_timeout are all set.
  for (const key of Object.keys(DEFAULT_PRAGMAS)) {
    assert.ok(
      state.execLog.some((sql) =>
        new RegExp(`^PRAGMA\\s+${key}\\s*=`, "i").test(sql)
      ),
      `PRAGMA ${key} should be applied`
    );
  }

  assert.equal(handle.pragmas.journal_mode, "WAL");
  assert.equal(handle.pragmas.foreign_keys, "ON");
  assert.equal(handle.pragmas.synchronous, "NORMAL");
  assert.equal(handle.pragmas.busy_timeout, 5000);
  assert.equal(handle.path, ":memory:");

  await handle.close();
  assert.equal(handle.closed, true);
  assert.equal(state.closed, true);
}

async function testCustomPragmasOverrideDefaults(): Promise<void> {
  __resetConnectionCacheForTests();
  const state = createFakeDb();

  const handle = await openConnection({
    path: ":memory:",
    loader: makeLoader(state),
    pragmas: { foreign_keys: "OFF", cache_size: -20000 },
  });

  assert.equal(handle.pragmas.foreign_keys, "OFF");
  assert.equal(handle.pragmas.cache_size, -20000);
  // Defaults that weren't overridden still apply.
  assert.equal(handle.pragmas.journal_mode, "WAL");

  await handle.close();
}

async function testSingletonReusesHandleForSamePath(): Promise<void> {
  __resetConnectionCacheForTests();
  const state = createFakeDb();
  const loader = makeLoader(state);

  const first = await getDbHandle({ path: ":memory:", loader });
  const second = await getDbHandle({ path: ":memory:", loader });
  assert.strictEqual(first, second, "same path should return same handle");

  const peeked = peekDbHandle(":memory:");
  assert.strictEqual(peeked, first, "peek returns cached handle");

  await closeDbHandle(":memory:");
  assert.equal(first.closed, true);
  assert.equal(peekDbHandle(":memory:"), undefined);
}

async function testDifferentPathsGetDifferentHandles(): Promise<void> {
  __resetConnectionCacheForTests();
  const stateA = createFakeDb();
  const stateB = createFakeDb();

  // Loader switches which state to return based on the requested path.
  const loader: ConnectionLoader = (file) => {
    if (file.endsWith("a.db")) return stateA.db;
    return stateB.db;
  };

  const a = await getDbHandle({ path: "/tmp/vibonitor-test/a.db", loader });
  const b = await getDbHandle({ path: "/tmp/vibonitor-test/b.db", loader });

  assert.notStrictEqual(a, b, "distinct paths must not share a handle");
  assert.equal(a.path, "/tmp/vibonitor-test/a.db");
  assert.equal(b.path, "/tmp/vibonitor-test/b.db");

  await closeDbHandle();
  assert.equal(a.closed, true);
  assert.equal(b.closed, true);
}

async function testClosedHandleIsRecreatedLazily(): Promise<void> {
  __resetConnectionCacheForTests();
  let callCount = 0;
  const loader: ConnectionLoader = () => {
    callCount += 1;
    return createFakeDb().db;
  };

  const first = await getDbHandle({ path: ":memory:", loader });
  await first.close();

  // After manual close, the next getDbHandle must re-open a fresh DB.
  const second = await getDbHandle({ path: ":memory:", loader });
  assert.equal(callCount, 2, "loader runs again after explicit close");
  assert.notStrictEqual(first, second);
  assert.equal(second.closed, false);

  await second.close();
}

async function testDriverExposesTransactionOverFakeDb(): Promise<void> {
  __resetConnectionCacheForTests();
  const state = createFakeDb();

  const handle = await openConnection({
    path: ":memory:",
    loader: makeLoader(state),
  });

  await handle.driver.transaction(async () => {
    await handle.driver.exec("-- noop");
  });

  assert.ok(state.execLog.includes("BEGIN"));
  assert.ok(state.execLog.includes("COMMIT"));
  assert.ok(state.execLog.includes("-- noop"));

  await handle.close();
}

async function testResolveDbPath(): Promise<void> {
  assert.equal(resolveDbPath(":memory:"), ":memory:");
  assert.equal(resolveDbPath("file:vibonitor?mode=memory"), "file:vibonitor?mode=memory");
  assert.ok(
    resolveDbPath("./foo.db").endsWith("/foo.db"),
    "relative paths resolve absolute"
  );
  const prev = process.env.VIBO_DB_PATH;
  process.env.VIBO_DB_PATH = ":memory:";
  try {
    assert.equal(resolveDbPath(), ":memory:");
  } finally {
    if (prev === undefined) delete process.env.VIBO_DB_PATH;
    else process.env.VIBO_DB_PATH = prev;
  }
}

async function testGetDbIsSingletonAndAliasesHandle(): Promise<void> {
  __resetConnectionCacheForTests();
  const state = createFakeDb();
  const loader = makeLoader(state);

  const first = await getDb({ path: ":memory:", loader });
  const second = await getDb({ path: ":memory:", loader });
  assert.strictEqual(first, second, "getDb must return the cached singleton");

  // getDb and getDbHandle share the same cache — legacy callers must
  // still observe the same handle.
  const viaHandle = await getDbHandle({ path: ":memory:", loader });
  assert.strictEqual(viaHandle, first, "getDbHandle aliases getDb cache");

  assert.equal(first.pragmas.journal_mode, "WAL");
  assert.equal(first.pragmas.foreign_keys, "ON");

  await closeDbHandle(":memory:");
}

async function testCloseIsIdempotent(): Promise<void> {
  __resetConnectionCacheForTests();
  const state = createFakeDb();
  const handle = await openConnection({
    path: ":memory:",
    loader: makeLoader(state),
  });
  await handle.close();
  await handle.close();
  assert.equal(handle.closed, true);
}

async function main(): Promise<void> {
  await testAppliesDefaultPragmas();
  await testCustomPragmasOverrideDefaults();
  await testSingletonReusesHandleForSamePath();
  await testDifferentPathsGetDifferentHandles();
  await testClosedHandleIsRecreatedLazily();
  await testDriverExposesTransactionOverFakeDb();
  await testResolveDbPath();
  await testGetDbIsSingletonAndAliasesHandle();
  await testCloseIsIdempotent();
  console.log("✓ @vibonitor/db connection smoke tests passed");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

/**
 * Smoke test for the migration runner.
 *
 * Run with: `pnpm --filter @vibonitor/db test`
 *
 * Dependency-free: uses plain `assert` and the in-memory driver so we
 * can verify the runner logic without pulling in a test framework
 * while scaffolding is still in flight.
 */

import assert from "node:assert/strict";
import {
  createMemoryDriver,
  migrateDown,
  migrateUp,
  migrationStatus,
  type Migration,
} from "../index";

function makeTestMigration(
  id: number,
  name: string,
  recorded: string[]
): Migration {
  return {
    id,
    name,
    up: async (db) => {
      await db.exec(`-- up ${id}_${name}`);
      recorded.push(`up:${id}`);
    },
    down: async (db) => {
      await db.exec(`-- down ${id}_${name}`);
      recorded.push(`down:${id}`);
    },
  };
}

async function testFreshMigrateUp(): Promise<void> {
  const recorded: string[] = [];
  const migrations = [
    makeTestMigration(1, "one", recorded),
    makeTestMigration(2, "two", recorded),
    makeTestMigration(3, "three", recorded),
  ];
  const driver = createMemoryDriver();

  const first = await migrateUp({ driver, migrations });
  assert.equal(first.length, 3, "first run applies every migration");
  assert.deepEqual(recorded, ["up:1", "up:2", "up:3"]);
  assert.deepEqual(
    driver.appliedMigrations.map((row) => row.id),
    [1, 2, 3]
  );

  const second = await migrateUp({ driver, migrations });
  assert.equal(second.length, 0, "second run is a no-op");
}

async function testPartialUpThenDown(): Promise<void> {
  const recorded: string[] = [];
  const migrations = [
    makeTestMigration(1, "one", recorded),
    makeTestMigration(2, "two", recorded),
    makeTestMigration(3, "three", recorded),
  ];
  const driver = createMemoryDriver();

  await migrateUp({ driver, migrations, to: 2 });
  assert.deepEqual(recorded, ["up:1", "up:2"]);
  assert.deepEqual(
    driver.appliedMigrations.map((row) => row.id),
    [1, 2]
  );

  await migrateUp({ driver, migrations });
  assert.deepEqual(recorded, ["up:1", "up:2", "up:3"]);

  await migrateDown({ driver, migrations, steps: 2 });
  assert.deepEqual(recorded, ["up:1", "up:2", "up:3", "down:3", "down:2"]);
  assert.deepEqual(
    driver.appliedMigrations.map((row) => row.id),
    [1]
  );
}

async function testStatusReporting(): Promise<void> {
  const recorded: string[] = [];
  const migrations = [
    makeTestMigration(1, "one", recorded),
    makeTestMigration(2, "two", recorded),
  ];
  const driver = createMemoryDriver();
  await migrateUp({ driver, migrations, to: 1 });

  const status = await migrationStatus({ driver, migrations });
  assert.equal(status.length, 2);
  assert.equal(status[0].applied, true);
  assert.ok(status[0].appliedAt, "applied migration should have a timestamp");
  assert.equal(status[1].applied, false);
  assert.equal(status[1].appliedAt, undefined);
}

async function testRejectsBadIds(): Promise<void> {
  const recorded: string[] = [];
  const driver = createMemoryDriver();

  await assert.rejects(
    migrateUp({
      driver,
      migrations: [
        makeTestMigration(2, "two", recorded),
        makeTestMigration(1, "one", recorded),
      ],
    }),
    /ascending id order/,
    "rejects out-of-order migrations"
  );

  await assert.rejects(
    migrateUp({
      driver,
      migrations: [
        makeTestMigration(1, "one", recorded),
        makeTestMigration(1, "duplicate", recorded),
      ],
    }),
    /Duplicate migration id/,
    "rejects duplicate ids"
  );
}

async function testFailingMigrationRollback(): Promise<void> {
  const recorded: string[] = [];
  const driver = createMemoryDriver();
  const boom: Migration = {
    id: 2,
    name: "boom",
    up: async () => {
      throw new Error("boom");
    },
    down: async () => {
      recorded.push("down:2");
    },
  };
  const migrations = [makeTestMigration(1, "one", recorded), boom];

  await assert.rejects(migrateUp({ driver, migrations }), /boom/);
  assert.deepEqual(
    driver.appliedMigrations.map((row) => row.id),
    [1],
    "failed migration is not recorded as applied"
  );
}

async function main(): Promise<void> {
  await testFreshMigrateUp();
  await testPartialUpThenDown();
  await testStatusReporting();
  await testRejectsBadIds();
  await testFailingMigrationRollback();
  console.log("✓ @vibonitor/db migrator smoke tests passed");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

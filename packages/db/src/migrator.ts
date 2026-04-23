/**
 * Migration runner.
 *
 * Reads an ordered `Migration[]` registry, compares it against the
 * `schema_migrations` version-tracking table, and drives pending
 * `up` / `down` transitions inside atomic transactions.
 *
 * The runner is intentionally driver-agnostic — the same code is used
 * by the web runtime (future http / sql.js adapter) and the desktop
 * runtime (better-sqlite3). All persistence concerns live behind the
 * `SqlDriver` interface.
 */

import type { SqlDriver } from "./driver";
import {
  ensureMigrationsTable,
  listAppliedMigrations,
  recordAppliedMigration,
  removeAppliedMigration,
} from "./schema-migrations";

/**
 * A single migration step. The runner enforces:
 *   - `id` is a positive integer, unique across the registry.
 *   - ids are strictly increasing in registry order.
 *   - both `up` and `down` are supplied so any applied migration can
 *     be rolled back safely.
 */
export type MigrationFn = (driver: SqlDriver) => Promise<void> | void;

export interface Migration {
  /** Monotonic unique id; matches the filename prefix (e.g. `0001`). */
  id: number;
  /** Short lower_snake_case description, matches the filename suffix. */
  name: string;
  /** Forward migration — creates or alters schema. */
  up: MigrationFn;
  /** Reverse migration — returns the schema to the prior state. */
  down: MigrationFn;
}

export interface MigrationStatus {
  id: number;
  name: string;
  applied: boolean;
  appliedAt?: string;
}

export interface MigrateUpOptions {
  driver: SqlDriver;
  migrations: readonly Migration[];
  /** Optional upper bound — apply every pending migration with id ≤ `to`. */
  to?: number;
  /** Log callback; defaults to a no-op so the runner stays quiet in tests. */
  logger?: (message: string) => void;
}

export interface MigrateDownOptions {
  driver: SqlDriver;
  migrations: readonly Migration[];
  /** How many migrations to roll back, starting with the most recent. */
  steps?: number;
  logger?: (message: string) => void;
}

export interface MigrationStatusOptions {
  driver: SqlDriver;
  migrations: readonly Migration[];
}

function formatId(id: number): string {
  return String(id).padStart(4, "0");
}

function validateMigrations(migrations: readonly Migration[]): void {
  let previous = 0;
  const seen = new Set<number>();
  for (const migration of migrations) {
    if (!Number.isInteger(migration.id) || migration.id <= 0) {
      throw new Error(
        `Invalid migration id: ${migration.id} (${migration.name}); expected positive integer.`
      );
    }
    if (seen.has(migration.id)) {
      throw new Error(`Duplicate migration id: ${migration.id}`);
    }
    if (migration.id <= previous) {
      throw new Error(
        `Migrations must be registered in ascending id order; got ${migration.id} after ${previous}.`
      );
    }
    if (
      typeof migration.up !== "function" ||
      typeof migration.down !== "function"
    ) {
      throw new Error(
        `Migration ${formatId(migration.id)}_${migration.name} must export both up() and down().`
      );
    }
    seen.add(migration.id);
    previous = migration.id;
  }
}

/**
 * Return one status row per registered migration, including whether
 * the runner considers it applied and — if so — when it was recorded.
 */
export async function migrationStatus({
  driver,
  migrations,
}: MigrationStatusOptions): Promise<MigrationStatus[]> {
  validateMigrations(migrations);
  await ensureMigrationsTable(driver);
  const applied = await listAppliedMigrations(driver);
  const map = new Map(applied.map((row) => [row.id, row]));
  return migrations.map((migration) => {
    const row = map.get(migration.id);
    return {
      id: migration.id,
      name: migration.name,
      applied: !!row,
      appliedAt: row?.applied_at,
    };
  });
}

/**
 * Apply every pending migration in ascending order. Each step runs in
 * its own transaction, so a failing migration leaves the database in
 * the state produced by the previous successful migration.
 */
export async function migrateUp({
  driver,
  migrations,
  to,
  logger = () => {},
}: MigrateUpOptions): Promise<Migration[]> {
  validateMigrations(migrations);
  await ensureMigrationsTable(driver);
  const applied = await listAppliedMigrations(driver);
  const appliedIds = new Set(applied.map((row) => row.id));

  const pending = migrations.filter(
    (migration) =>
      !appliedIds.has(migration.id) &&
      (to === undefined || migration.id <= to)
  );

  const ran: Migration[] = [];
  for (const migration of pending) {
    logger(`→ applying ${formatId(migration.id)}_${migration.name}`);
    await driver.transaction(async () => {
      await migration.up(driver);
      await recordAppliedMigration(driver, migration.id, migration.name);
    });
    logger(`  ✓ applied ${formatId(migration.id)}_${migration.name}`);
    ran.push(migration);
  }
  return ran;
}

/**
 * Roll back the most recently applied migrations. By default only one
 * step is reverted; pass `steps` to revert multiple migrations.
 *
 * Throws if an applied migration is missing from the in-code registry,
 * because the `down` handler is not recoverable from the database
 * alone.
 */
export async function migrateDown({
  driver,
  migrations,
  steps = 1,
  logger = () => {},
}: MigrateDownOptions): Promise<Migration[]> {
  if (!Number.isInteger(steps) || steps <= 0) {
    throw new Error(`steps must be a positive integer; received ${steps}.`);
  }
  validateMigrations(migrations);
  await ensureMigrationsTable(driver);
  const applied = await listAppliedMigrations(driver);
  const appliedIdsDesc = applied.map((row) => row.id).sort((a, b) => b - a);
  const registry = new Map(
    migrations.map((migration) => [migration.id, migration])
  );
  const target = appliedIdsDesc.slice(0, steps);

  const ran: Migration[] = [];
  for (const id of target) {
    const migration = registry.get(id);
    if (!migration) {
      throw new Error(
        `Applied migration ${id} is not present in the registry; cannot roll back.`
      );
    }
    logger(`← reverting ${formatId(migration.id)}_${migration.name}`);
    await driver.transaction(async () => {
      await migration.down(driver);
      await removeAppliedMigration(driver, migration.id);
    });
    logger(`  ✓ reverted ${formatId(migration.id)}_${migration.name}`);
    ran.push(migration);
  }
  return ran;
}

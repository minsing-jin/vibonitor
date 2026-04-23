/**
 * Version-tracking table used by the migration runner.
 *
 * The runner persists one row per successfully-applied migration so
 * it can compute the pending set on every start-up. The table is
 * created on demand by `ensureMigrationsTable` before any migration
 * is applied or rolled back, which means a fresh database is
 * bootstrapped through the migrator itself rather than through a
 * separate schema file.
 */

import type { SqlDriver } from "./driver";

export const SCHEMA_MIGRATIONS_TABLE = "schema_migrations";

/**
 * DDL for the version-tracking table. `IF NOT EXISTS` keeps the call
 * idempotent so that repeated migrator invocations are cheap.
 */
export const SCHEMA_MIGRATIONS_DDL = `
CREATE TABLE IF NOT EXISTS ${SCHEMA_MIGRATIONS_TABLE} (
  id         INTEGER PRIMARY KEY,
  name       TEXT    NOT NULL,
  applied_at TEXT    NOT NULL
);
`.trim();

export interface AppliedMigrationRow {
  id: number;
  name: string;
  applied_at: string;
}

/** Create the `schema_migrations` table when it does not yet exist. */
export async function ensureMigrationsTable(driver: SqlDriver): Promise<void> {
  await driver.exec(SCHEMA_MIGRATIONS_DDL);
}

/** Return every migration row, sorted by ascending id. */
export async function listAppliedMigrations(
  driver: SqlDriver
): Promise<AppliedMigrationRow[]> {
  return driver.all<AppliedMigrationRow>(
    `SELECT id, name, applied_at FROM ${SCHEMA_MIGRATIONS_TABLE} ORDER BY id ASC`
  );
}

/** Insert a row marking the migration as applied. */
export async function recordAppliedMigration(
  driver: SqlDriver,
  id: number,
  name: string,
  appliedAt: string = new Date().toISOString()
): Promise<void> {
  await driver.run(
    `INSERT INTO ${SCHEMA_MIGRATIONS_TABLE} (id, name, applied_at) VALUES (?, ?, ?)`,
    [id, name, appliedAt]
  );
}

/** Remove the row for the rolled-back migration. */
export async function removeAppliedMigration(
  driver: SqlDriver,
  id: number
): Promise<void> {
  await driver.run(
    `DELETE FROM ${SCHEMA_MIGRATIONS_TABLE} WHERE id = ?`,
    [id]
  );
}

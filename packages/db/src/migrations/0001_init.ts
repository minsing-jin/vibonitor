/**
 * Migration 0001 — init.
 *
 * Seeds the freshly-bootstrapped database with a small `app_meta`
 * key/value store. Subsequent sub-ACs will add the real domain tables
 * (tree nodes, kanban issues, terminal sessions, sync state, ...) in
 * their own migration files — this one exists primarily to exercise
 * the runner and to demonstrate the file convention documented in
 * `README.md`.
 */

import type { Migration } from "../migrator";

export const migration0001: Migration = {
  id: 1,
  name: "init",
  up: async (db) => {
    await db.exec(`
      CREATE TABLE IF NOT EXISTS app_meta (
        key        TEXT PRIMARY KEY,
        value      TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
  },
  down: async (db) => {
    await db.exec(`DROP TABLE IF EXISTS app_meta;`);
  },
};

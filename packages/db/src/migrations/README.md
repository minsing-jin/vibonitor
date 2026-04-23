# Schema Migrations

Every SQLite schema change in Vibonitor flows through this directory.
Migrations run against the `schema_migrations` version table so that
web (Next.js) and desktop (Electron/Tauri) runtimes stay in lockstep.

## File convention

Each file is named:

```
NNNN_lower_snake_case_name.ts
```

- `NNNN` — monotonically-increasing, zero-padded integer (four digits
  or more). It becomes the migration `id` and the primary key in
  `schema_migrations`.
- `lower_snake_case_name` — short, imperative description of the change
  (`init`, `add_kanban_columns`, `rename_terminal_sessions`, ...).

Each file exports a single migration object:

```ts
// packages/db/src/migrations/0002_add_tree_nodes.ts
import type { Migration } from "../migrator";

export const migration0002: Migration = {
  id: 2,
  name: "add_tree_nodes",
  up: async (db) => {
    await db.exec(`
      CREATE TABLE tree_nodes (
        id         TEXT PRIMARY KEY,
        parent_id  TEXT,
        kind       TEXT NOT NULL,
        title      TEXT NOT NULL,
        position   INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
  },
  down: async (db) => {
    await db.exec(`DROP TABLE IF EXISTS tree_nodes;`);
  },
};
```

Then register it in `./index.ts`:

```ts
import { migration0001 } from "./0001_init";
import { migration0002 } from "./0002_add_tree_nodes";

export const migrations = [migration0001, migration0002] as const;
```

The runner validates that:

- ids are strictly increasing in the order they appear in the registry;
- ids are unique and positive integers;
- both `up` and `down` are provided.

Violations throw before any SQL is executed.

## Version tracking

The runner bootstraps a `schema_migrations` table on every start-up:

| Column       | Type    | Notes                                  |
| ------------ | ------- | -------------------------------------- |
| `id`         | INTEGER | Primary key — matches `Migration.id`.  |
| `name`       | TEXT    | `Migration.name` copied for auditing.  |
| `applied_at` | TEXT    | ISO-8601 timestamp (UTC) when applied. |

Rolling a migration back removes the matching row; applying re-inserts
it. Each `up` / `down` call runs inside a transaction together with
its bookkeeping row mutation, so a crash between the DDL and the
tracking write can never leave the version table out of sync with the
database.

## Commands

From the repo root:

```
pnpm --filter @vibonitor/db migrate            # apply every pending migration
pnpm --filter @vibonitor/db migrate:status     # list applied / pending migrations
pnpm --filter @vibonitor/db migrate:down       # roll back the most recent migration
pnpm --filter @vibonitor/db migrate:down -- --steps 3   # roll back the last three
```

Or directly:

```
pnpm -C packages/db exec tsx bin/db-migrate.ts up --to 5
pnpm -C packages/db exec tsx bin/db-migrate.ts status
```

Select the backing driver with `VIBO_DB_DRIVER`:

- `memory` (default) — scaffolding-only in-memory driver useful for
  smoke-tests; user DDL is recorded but not executed.
- `better-sqlite3` — real SQLite file; set `VIBO_DB_PATH` to override
  the default `.vibomonitor/vibonitor.db` location. Requires the
  `better-sqlite3` package to be installed.

## Authoring rules

1. **Never edit an applied migration.** Add a new one instead.
2. **Write a real `down`.** Even when the forward change is "just"
   adding a table, the runner must be able to unwind it.
3. **Keep migrations idempotent-ish.** Prefer `CREATE TABLE IF NOT
   EXISTS` and `DROP TABLE IF EXISTS` so re-running a partial state
   is safe.
4. **Do not import application code.** Migrations only depend on the
   `SqlDriver` interface; pulling in domain code would couple schema
   evolution to runtime state.

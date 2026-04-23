# @vibonitor/db

Shared data layer for the Vibonitor "personal OS + vibecoding workspace"
monorepo. Owns the SQLite schema, the driver-agnostic migration runner,
and the adapter shims that bind the runner to each concrete runtime.

```
packages/db/
├── bin/
│   └── db-migrate.ts          # CLI entry: up / down / status
├── src/
│   ├── index.ts               # public exports
│   ├── driver.ts              # SqlDriver interface
│   ├── migrator.ts            # runner: migrateUp / migrateDown / status
│   ├── schema-migrations.ts   # schema_migrations table helpers
│   ├── adapters/
│   │   ├── better-sqlite3.ts  # desktop (sync) driver adapter
│   │   └── memory.ts          # test-only in-memory driver
│   ├── migrations/
│   │   ├── README.md          # migration file conventions
│   │   ├── index.ts           # ordered registry
│   │   └── 0001_init.ts       # initial migration
│   └── __tests__/
│       └── migrator.smoke.ts  # runner smoke tests
└── package.json
```

## Quick start

```sh
# run every pending migration (default driver: better-sqlite3)
pnpm db:migrate                       # from the monorepo root
pnpm --filter @vibonitor/db migrate   # or scoped to this package

# inspect state
pnpm db:migrate:status

# roll back the latest migration
pnpm db:migrate:down

# roll back the last N migrations
pnpm --filter @vibonitor/db exec tsx bin/db-migrate.ts down --steps 3
```

The `up` command is idempotent — a second run reports `No pending
migrations.` and touches no tables. The schema is created at
`VIBO_DB_PATH`, or at `<monorepo-root>/.vibomonitor/vibonitor.db` when
that env var is unset (the path is anchored on the nearest
`pnpm-workspace.yaml`, so it resolves the same way whether the CLI is
invoked from the root or from inside `packages/db/`).

### Choosing a driver

The CLI selects its backing driver via `VIBO_DB_DRIVER`:

| Value                      | Description                                             |
| -------------------------- | ------------------------------------------------------- |
| `better-sqlite3` (default) | Real SQLite file with WAL + FK pragmas applied.         |
| `memory`                   | Scaffolding/in-memory driver; logs user DDL. Tests only.|

Set `VIBO_DB_PATH` to override the default
`<monorepo-root>/.vibomonitor/vibonitor.db` file location when using
`better-sqlite3`. The parent directory is created automatically.

## Programmatic usage

```ts
import {
  createBetterSqlite3Driver,
  migrateUp,
  migrations,
} from "@vibonitor/db";
import Database from "better-sqlite3";

const driver = createBetterSqlite3Driver(new Database(".vibomonitor/db"));
await migrateUp({ driver, migrations, logger: console.log });
```

See `src/migrations/README.md` for the file-naming convention and
rules governing new migrations.

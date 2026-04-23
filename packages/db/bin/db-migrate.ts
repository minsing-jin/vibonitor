#!/usr/bin/env node
/**
 * CLI wrapper around the migration runner.
 *
 * Usage:
 *   tsx bin/db-migrate.ts up                       # apply pending migrations
 *   tsx bin/db-migrate.ts up --to 5                # apply through id 5
 *   tsx bin/db-migrate.ts down [--steps N]         # revert the last N (default 1)
 *   tsx bin/db-migrate.ts status                   # show applied/pending state
 *
 * Driver selection via env:
 *   VIBO_DB_DRIVER=better-sqlite3    (default — creates SQLite file + WAL)
 *   VIBO_DB_DRIVER=memory            (opt-in — scaffolding/tests only)
 *   VIBO_DB_PATH=./path/to/db.sqlite (better-sqlite3 only; absolute or
 *                                     relative to the shell cwd)
 *
 * When `VIBO_DB_PATH` is unset the default is
 * `<monorepo-root>/.vibomonitor/vibonitor.db` — resolved by walking up
 * from this file until a `pnpm-workspace.yaml` is found so `pnpm
 * db:migrate` lands on the same DB whether it is invoked from the
 * monorepo root or from `packages/db/`.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import process from "node:process";

import {
  assertRegistryMatchesDiscovery,
  createMemoryDriver,
  migrateDown,
  migrateUp,
  migrationStatus,
  migrations,
  openConnection,
  type BetterSqlite3Database,
  type ConnectionLoader,
  type DbHandle,
  type LoaderOptions,
  type SqlDriver,
} from "../src/index";

type Command = "up" | "down" | "status";

interface ParsedArgs {
  command: Command;
  steps?: number;
  to?: number;
}

interface ResolvedDriver {
  readonly driver: SqlDriver;
  readonly displayPath: string;
  readonly dispose: () => Promise<void>;
}

function parseArgs(argv: readonly string[]): ParsedArgs {
  const [rawCommand, ...rest] = argv;
  if (rawCommand === "--help" || rawCommand === "-h" || rawCommand === "help") {
    printUsage();
    process.exit(0);
  }
  const command: Command = (() => {
    if (!rawCommand || rawCommand === "up" || rawCommand === "migrate") return "up";
    if (rawCommand === "down") return "down";
    if (rawCommand === "status") return "status";
    throw new Error(
      `Unknown command: ${rawCommand}. Expected one of: up, down, status.`
    );
  })();

  const args: ParsedArgs = { command };
  for (let i = 0; i < rest.length; i += 1) {
    const token = rest[i];
    if (token === "--steps") {
      const value = Number(rest[i + 1]);
      if (!Number.isInteger(value) || value <= 0) {
        throw new Error(`--steps requires a positive integer; got ${rest[i + 1]}`);
      }
      args.steps = value;
      i += 1;
    } else if (token === "--to") {
      const value = Number(rest[i + 1]);
      if (!Number.isInteger(value) || value <= 0) {
        throw new Error(`--to requires a positive integer; got ${rest[i + 1]}`);
      }
      args.to = value;
      i += 1;
    } else if (token === "--help" || token === "-h") {
      printUsage();
      process.exit(0);
    } else {
      throw new Error(`Unexpected argument: ${token}`);
    }
  }
  return args;
}

function printUsage(): void {
  console.log(
    [
      "Usage: tsx bin/db-migrate.ts <command> [options]",
      "",
      "Commands:",
      "  up                 Apply every pending migration (default)",
      "  down [--steps N]   Roll back the last N migrations (default 1)",
      "  status             List applied and pending migrations",
      "",
      "Options:",
      "  --to <id>          With `up`, apply migrations through id <= <id>",
      "  --steps <n>        With `down`, revert <n> migrations",
      "",
      "Environment:",
      "  VIBO_DB_DRIVER     better-sqlite3 (default) | memory",
      "  VIBO_DB_PATH       SQLite file path (default: <monorepo-root>/.vibomonitor/vibonitor.db)",
    ].join("\n")
  );
}

/**
 * Load `better-sqlite3` via a dynamic import so the module graph
 * compiles (and the `memory` driver path stays usable) even when the
 * native binding is not installed. The returned loader matches the
 * shape expected by `openConnection`.
 */
async function createBetterSqlite3Loader(): Promise<ConnectionLoader> {
  type BetterSqliteCtor = new (
    file: string,
    options?: LoaderOptions
  ) => BetterSqlite3Database;
  const specifier = "better-sqlite3";
  let Database: BetterSqliteCtor;
  try {
    const mod = (await import(specifier)) as unknown as {
      default?: BetterSqliteCtor;
    } & BetterSqliteCtor;
    Database = mod.default ?? (mod as unknown as BetterSqliteCtor);
  } catch (error) {
    throw new Error(
      `VIBO_DB_DRIVER=better-sqlite3 requires the 'better-sqlite3' package to be installed.\n${
        error instanceof Error ? error.message : String(error)
      }`
    );
  }
  return (file: string, options: LoaderOptions) => new Database(file, options);
}

/**
 * Walk up from this CLI file until a `pnpm-workspace.yaml` is found,
 * then return `<root>/.vibomonitor/vibonitor.db`. Falling back to
 * `process.cwd()` keeps the CLI usable when it is copied outside the
 * monorepo (e.g. ad-hoc smoke tests in a tarball install).
 */
function defaultDbPathAnchoredAtMonorepoRoot(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  let cursor = here;
  for (let i = 0; i < 10; i += 1) {
    if (fs.existsSync(path.join(cursor, "pnpm-workspace.yaml"))) {
      return path.join(cursor, ".vibomonitor", "vibonitor.db");
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
  return path.resolve(process.cwd(), ".vibomonitor", "vibonitor.db");
}

async function resolveDriver(): Promise<ResolvedDriver> {
  const mode = process.env.VIBO_DB_DRIVER ?? "better-sqlite3";
  if (mode === "memory") {
    const driver = createMemoryDriver();
    return {
      driver,
      displayPath: ":memory:",
      dispose: async () => {
        await driver.close?.();
      },
    };
  }
  if (mode === "better-sqlite3") {
    const explicitPath = process.env.VIBO_DB_PATH;
    const pathToUse =
      explicitPath && explicitPath.length > 0
        ? explicitPath
        : defaultDbPathAnchoredAtMonorepoRoot();
    const loader = await createBetterSqlite3Loader();
    let handle: DbHandle;
    try {
      handle = await openConnection({ path: pathToUse, loader });
    } catch (error) {
      throw new Error(
        `Failed to open SQLite at ${pathToUse}.\n${
          error instanceof Error ? error.message : String(error)
        }`
      );
    }
    return {
      driver: handle.driver,
      displayPath: handle.path,
      dispose: () => handle.close(),
    };
  }
  throw new Error(`Unknown VIBO_DB_DRIVER: ${mode}`);
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const resolved = await resolveDriver();
  const { driver } = resolved;
  const logger = (message: string) => console.log(message);

  try {
    if (args.command === "up") {
      try {
        await assertRegistryMatchesDiscovery(migrations);
      } catch (error) {
        throw new Error(
          `Migration registry drift detected: ${
            error instanceof Error ? error.message : String(error)
          }`
        );
      }
      console.log(`Using SQLite at ${resolved.displayPath}`);
      const applied = await migrateUp({
        driver,
        migrations,
        to: args.to,
        logger,
      });
      console.log(
        applied.length === 0
          ? "No pending migrations."
          : `Applied ${applied.length} migration(s).`
      );
    } else if (args.command === "down") {
      console.log(`Using SQLite at ${resolved.displayPath}`);
      const reverted = await migrateDown({
        driver,
        migrations,
        steps: args.steps ?? 1,
        logger,
      });
      console.log(
        reverted.length === 0
          ? "Nothing to roll back."
          : `Reverted ${reverted.length} migration(s).`
      );
    } else {
      console.log(`Using SQLite at ${resolved.displayPath}`);
      const rows = await migrationStatus({ driver, migrations });
      for (const row of rows) {
        const id = String(row.id).padStart(4, "0");
        const marker = row.applied ? "✓" : " ";
        const suffix = row.appliedAt ? `  (applied ${row.appliedAt})` : "";
        console.log(`${marker} ${id}_${row.name}${suffix}`);
      }
    }
  } finally {
    await resolved.dispose();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});

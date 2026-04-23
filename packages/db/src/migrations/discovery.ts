/**
 * Filesystem-backed migration discovery for development-time checks.
 *
 * The hand-curated `migrations/index.ts` registry stays the runtime
 * default because it is stable under bundlers, but the package also
 * needs a way to inspect the on-disk migration files directly. That
 * lets the CLI and smoke tests fail fast when a new `NNNN_name.ts`
 * file is added without updating the registry, or when a renamed file
 * no longer matches the migration object it exports.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import type { Migration } from "../migrator";

export interface DiscoveredMigration {
  id: number;
  name: string;
  file: string;
  migration: Migration;
}

export interface DiscoverMigrationsOptions {
  /** Directory to scan; defaults to the built-in migrations dir next to this source file. */
  dir?: string;
  /** Optional filter predicate (e.g. apply-through-id for tests). */
  filter?: (id: number, name: string, file: string) => boolean;
  /** Optional dynamic loader, injectable for tests. Defaults to `import(fileUrl)`. */
  loader?: (absolutePath: string) => Promise<unknown>;
}

interface CandidateMigrationFile {
  id: number;
  rawId: string;
  name: string;
  absolutePath: string;
  fileName: string;
}

type ModuleLike = Record<string, unknown> & { default?: unknown };

const MIGRATION_FILE_RE = /^(\d{4,})_([a-z][a-z0-9_]*)\.(ts|mjs|js)$/;
const IGNORED_FILES = new Set(["README.md", "index.ts", "discovery.ts"]);

function formatId(id: number): string {
  return String(id).padStart(4, "0");
}

function defaultDiscoveryDir(): string {
  return fileURLToPath(new URL("./", import.meta.url));
}

async function defaultLoader(absolutePath: string): Promise<unknown> {
  return import(pathToFileURL(absolutePath).href);
}

function isMigration(value: unknown): value is Migration {
  return (
    !!value &&
    typeof value === "object" &&
    Number.isInteger((value as Migration).id) &&
    typeof (value as Migration).name === "string" &&
    typeof (value as Migration).up === "function" &&
    typeof (value as Migration).down === "function"
  );
}

function extractMigrationExport(
  moduleValue: unknown,
  candidate: CandidateMigrationFile
): Migration {
  const mod =
    moduleValue && typeof moduleValue === "object"
      ? (moduleValue as ModuleLike)
      : {};
  if (isMigration(mod.default)) {
    return mod.default;
  }

  const exportId = candidate.rawId.padStart(4, "0");
  const named = mod[`migration${exportId}`];
  if (isMigration(named)) {
    return named;
  }

  for (const [name, value] of Object.entries(mod)) {
    if (name === "default") continue;
    if (isMigration(value) && value.id === candidate.id) {
      return value;
    }
  }

  throw new Error(
    `Migration discovery error: file ${candidate.fileName} must export ` +
      `\`migration${exportId}\` or default.`
  );
}

function compareCandidates(
  left: CandidateMigrationFile,
  right: CandidateMigrationFile
): number {
  if (left.id !== right.id) return left.id - right.id;
  return left.fileName.localeCompare(right.fileName);
}

function collectCandidates(
  entries: readonly fs.Dirent[],
  dir: string,
  filter?: DiscoverMigrationsOptions["filter"]
): CandidateMigrationFile[] {
  const candidates: CandidateMigrationFile[] = [];

  for (const entry of entries) {
    if (!entry.isFile()) continue;
    if (IGNORED_FILES.has(entry.name)) continue;

    const match = entry.name.match(MIGRATION_FILE_RE);
    if (!match) continue;

    const [, rawId, name] = match;
    const id = Number(rawId);
    if (!Number.isInteger(id) || id <= 0) {
      throw new Error(
        `Migration discovery error: file ${entry.name} has invalid id ` +
          `${rawId}; expected a positive integer filename prefix.`
      );
    }

    const absolutePath = path.resolve(dir, entry.name);
    if (filter && !filter(id, name, absolutePath)) continue;

    candidates.push({
      id,
      rawId,
      name,
      absolutePath,
      fileName: entry.name,
    });
  }

  candidates.sort(compareCandidates);

  let previous: CandidateMigrationFile | undefined;
  for (const candidate of candidates) {
    if (previous && candidate.id === previous.id) {
      throw new Error(
        `Migration discovery error: duplicate migration id ` +
          `${formatId(candidate.id)} in files ${previous.fileName} and ` +
          `${candidate.fileName}.`
      );
    }
    previous = candidate;
  }

  return candidates;
}

export async function discoverMigrations(
  options: DiscoverMigrationsOptions = {}
): Promise<DiscoveredMigration[]> {
  const dir = path.resolve(options.dir ?? defaultDiscoveryDir());
  const loader = options.loader ?? defaultLoader;
  const entries = await fs.promises.readdir(dir, { withFileTypes: true });
  const candidates = collectCandidates(entries, dir, options.filter);
  const discovered: DiscoveredMigration[] = [];

  for (const candidate of candidates) {
    let moduleValue: unknown;
    try {
      moduleValue = await loader(candidate.absolutePath);
    } catch (error) {
      throw new Error(
        `Migration discovery error: failed to load ${candidate.fileName}: ${
          error instanceof Error ? error.message : String(error)
        }`
      );
    }

    const migration = extractMigrationExport(moduleValue, candidate);
    if (migration.id !== candidate.id) {
      throw new Error(
        `Migration discovery error: file ${candidate.fileName} exports id ` +
          `${migration.id}, but filename prefix is ${candidate.rawId}.`
      );
    }
    if (migration.name !== candidate.name) {
      throw new Error(
        `Migration discovery error: file ${candidate.fileName} exports ` +
          `name "${migration.name}", but filename suffix is ` +
          `"${candidate.name}".`
      );
    }

    discovered.push({
      id: candidate.id,
      name: candidate.name,
      file: candidate.absolutePath,
      migration,
    });
  }

  return discovered;
}

export async function discoverAndLoadMigrations(
  options: DiscoverMigrationsOptions = {}
): Promise<Migration[]> {
  const discovered = await discoverMigrations(options);
  return discovered.map((entry) => entry.migration);
}

export async function assertRegistryMatchesDiscovery(
  registry: readonly Migration[],
  options: DiscoverMigrationsOptions = {}
): Promise<void> {
  const discovered = await discoverMigrations(options);
  const discoveredById = new Map(discovered.map((entry) => [entry.id, entry]));
  const registryById = new Map(registry.map((migration) => [migration.id, migration]));

  const missingFromRegistry = discovered.filter((entry) => {
    const registered = registryById.get(entry.id);
    return !registered || registered.name !== entry.name;
  });
  const missingFromDiscovery = registry.filter((migration) => {
    const entry = discoveredById.get(migration.id);
    return !entry || entry.name !== migration.name;
  });

  if (missingFromRegistry.length > 0 || missingFromDiscovery.length > 0) {
    const details: string[] = [];
    if (missingFromRegistry.length > 0) {
      details.push(
        `missing from registry: ${missingFromRegistry
          .map((entry) => `${formatId(entry.id)}_${entry.name}`)
          .join(", ")}`
      );
    }
    if (missingFromDiscovery.length > 0) {
      details.push(
        `missing from discovery: ${missingFromDiscovery
          .map((migration) => `${formatId(migration.id)}_${migration.name}`)
          .join(", ")}`
      );
    }
    throw new Error(
      `Migration registry drift detected; ${details.join("; ")}.`
    );
  }

  const orderedDiscovery = discovered.map((entry) => `${entry.id}:${entry.name}`);
  const orderedRegistry = registry.map(
    (migration) => `${migration.id}:${migration.name}`
  );
  for (let index = 0; index < orderedDiscovery.length; index += 1) {
    if (orderedDiscovery[index] === orderedRegistry[index]) continue;
    throw new Error(
      "Migration registry drift detected; registry order does not " +
        "match filesystem discovery."
    );
  }
}

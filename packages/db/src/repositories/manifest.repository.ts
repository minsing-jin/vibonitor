/**
 * SQLite-backed cache for `.vibomonitor/manifest.yml`.
 *
 * Architecture (per `CLAUDE.md`): the on-disk YAML manifest is the
 * single source of truth for project scope (north star, principles,
 * current focus, success metric) and roadmap milestones. SQLite is an
 * index/cache only. This repository is the typed CRUD surface UI
 * surfaces (scope panel, roadmap view, sidebar badges) read from when
 * they need the parsed manifest without paying for a filesystem read
 * on every render.
 *
 * Storage strategy: rather than introducing a dedicated table (which
 * would require a fresh migration for what amounts to one row per
 * project), the cache piggybacks on the existing `app_meta` table
 * under keys of the form `manifest:<project_tree_node_id>`. The full
 * manifest payload is JSON-encoded into the `value` column. The
 * repository owns this key namespace exclusively — callers MUST go
 * through this surface rather than reading `app_meta` directly so the
 * encoding policy stays consistent and so any future migration to a
 * dedicated table can swap implementations without touching callers.
 *
 * Conflict / sync discipline: the manifest payload is local-only —
 * scope and roadmap are NOT mirrored to GitHub (only the per-issue
 * milestone label is). This repository therefore has no GitHub-side
 * concerns; its only writers are (a) the file watcher bridge, on
 * `manifest.yml` changes, and (b) the in-app scope/roadmap editor.
 */

import type { SqlDriver } from "../driver";
import { requireRow } from "./_shared";
import type {
  ManifestData,
  ManifestEntry,
  ManifestInsertInput,
  ManifestMilestoneData,
  ManifestUpdateInput,
  RepositoryClock,
  RepositoryListOptions,
} from "./types";

/** Prefix for every `app_meta` key owned by this repository. */
const MANIFEST_KEY_PREFIX = "manifest:";

/**
 * Build the canonical `app_meta` key for a project's manifest cache.
 *
 * Centralized so reads and writes never disagree on the format, and
 * so the prefix can be evolved in one place if a future table-backed
 * implementation lands.
 */
function manifestKeyFor(projectTreeNodeId: string): string {
  return `${MANIFEST_KEY_PREFIX}${projectTreeNodeId}`;
}

/**
 * Strip the `manifest:` prefix back off an `app_meta` key. Returns
 * `undefined` for keys that do not belong to this repository so the
 * `list()` query can defend against stray rows.
 */
function projectIdFromKey(key: string): string | undefined {
  if (!key.startsWith(MANIFEST_KEY_PREFIX)) return undefined;
  const id = key.slice(MANIFEST_KEY_PREFIX.length);
  return id.length === 0 ? undefined : id;
}

export interface ManifestRepository {
  /** Shared SQL driver used by every method on this repository. */
  readonly driver: SqlDriver;

  /**
   * Insert a manifest cache entry for one project.
   *
   * Throws when an entry already exists for the project. Use
   * {@link upsert} when callers want write-or-update semantics, which
   * is the common case for a SSOT-mirroring cache.
   */
  insert(input: ManifestInsertInput): Promise<ManifestEntry>;

  /**
   * Fetch the cached manifest for one project.
   *
   * Returns `undefined` when no entry has been written for the
   * project yet, or when the stored JSON is unrecoverable. The
   * repository deliberately drops malformed payloads on the floor
   * so a corrupted row never crashes the UI — the file SSOT is the
   * recovery path.
   */
  findByProject(projectTreeNodeId: string): Promise<ManifestEntry | undefined>;

  /** Alias for {@link findByProject}; mirrors the `*Repository.findById` shape. */
  findById(projectTreeNodeId: string): Promise<ManifestEntry | undefined>;

  /**
   * List every cached manifest entry, ordered by project id ASC.
   *
   * Useful for warm-up paths where the UI wants to hydrate every
   * project's scope summary in one round trip.
   */
  list(options?: RepositoryListOptions): Promise<ManifestEntry[]>;

  /**
   * Replace the cache entry for one project.
   *
   * `patch.data` is required when the existing entry is missing; if
   * an entry already exists, omitting `patch.data` is treated as a
   * timestamp-only refresh. Returns the persisted entry, or
   * `undefined` when no entry exists and the patch is empty.
   */
  update(
    projectTreeNodeId: string,
    patch: ManifestUpdateInput
  ): Promise<ManifestEntry | undefined>;

  /**
   * Insert or replace the cache entry for one project.
   *
   * The common write path used by the file-watcher bridge and the
   * scope/roadmap editor. Always returns the persisted entry.
   */
  upsert(input: ManifestInsertInput): Promise<ManifestEntry>;

  /**
   * Delete the cache entry for one project. Returns `true` when a
   * row was removed.
   */
  delete(projectTreeNodeId: string): Promise<boolean>;
}

export interface CreateManifestRepositoryOptions {
  /** Clock used for default `updated_at` values. */
  now: RepositoryClock;
}

/** Internal row shape returned by the underlying `app_meta` table. */
interface AppMetaRowShape {
  key: string;
  value: string;
  updated_at: string;
}

/** Create a typed repository over the manifest cache. */
export function createManifestRepository(
  driver: SqlDriver,
  options: CreateManifestRepositoryOptions
): ManifestRepository {
  async function findByProject(
    projectTreeNodeId: string
  ): Promise<ManifestEntry | undefined> {
    const row = await driver.get<AppMetaRowShape>(
      `SELECT * FROM app_meta WHERE key = ?`,
      [manifestKeyFor(projectTreeNodeId)]
    );
    return row ? decodeRow(row) : undefined;
  }

  async function list(
    optionsArg?: RepositoryListOptions
  ): Promise<ManifestEntry[]> {
    // The repository owns the `manifest:` namespace exclusively, so a
    // prefix-LIKE filter combined with the existing `app_meta` PK
    // index is the natural projection. We cannot rely on `LIMIT` /
    // `OFFSET` from `appendListOptions` here because pagination must
    // apply *after* malformed rows are dropped — otherwise a corrupt
    // entry could shift the window and silently truncate good data.
    const rows = await driver.all<AppMetaRowShape>(
      `SELECT * FROM app_meta WHERE key LIKE ? ORDER BY key ASC`,
      [`${MANIFEST_KEY_PREFIX}%`]
    );
    const decoded: ManifestEntry[] = [];
    for (const row of rows) {
      const entry = decodeRow(row);
      if (entry) decoded.push(entry);
    }
    const offset = optionsArg?.offset ?? 0;
    const limit = optionsArg?.limit;
    if (limit === undefined) {
      return decoded.slice(offset);
    }
    return decoded.slice(offset, offset + limit);
  }

  async function insert(
    input: ManifestInsertInput
  ): Promise<ManifestEntry> {
    const stamp = input.updated_at ?? options.now();
    const key = manifestKeyFor(input.project_tree_node_id);
    const payload = encodePayload(input.project_tree_node_id, input.data);

    await driver.run(
      `INSERT INTO app_meta (key, value, updated_at) VALUES (?, ?, ?)`,
      [key, payload, stamp]
    );

    return requireRow(
      await findByProject(input.project_tree_node_id),
      `Inserted manifest cache entry "${input.project_tree_node_id}" was not found.`
    );
  }

  async function update(
    projectTreeNodeId: string,
    patch: ManifestUpdateInput
  ): Promise<ManifestEntry | undefined> {
    const existing = await findByProject(projectTreeNodeId);
    if (!existing) {
      // No entry yet — the only meaningful patch is one that supplies
      // a complete payload. A pure timestamp patch on a missing entry
      // would be a no-op, so we surface the miss back to the caller
      // instead of writing a phantom row.
      if (!patch.data) return undefined;
      return insert({
        project_tree_node_id: projectTreeNodeId,
        data: patch.data,
        updated_at: patch.updated_at,
      });
    }

    const nextData = patch.data ?? existing.data;
    const stamp = patch.updated_at ?? options.now();
    const payload = encodePayload(projectTreeNodeId, nextData);

    await driver.run(
      `UPDATE app_meta SET value = ?, updated_at = ? WHERE key = ?`,
      [payload, stamp, manifestKeyFor(projectTreeNodeId)]
    );

    return findByProject(projectTreeNodeId);
  }

  async function upsert(
    input: ManifestInsertInput
  ): Promise<ManifestEntry> {
    const stamp = input.updated_at ?? options.now();
    const key = manifestKeyFor(input.project_tree_node_id);
    const payload = encodePayload(input.project_tree_node_id, input.data);

    await driver.run(
      `INSERT INTO app_meta (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      [key, payload, stamp]
    );

    return requireRow(
      await findByProject(input.project_tree_node_id),
      `Upserted manifest cache entry "${input.project_tree_node_id}" was not found.`
    );
  }

  async function remove(projectTreeNodeId: string): Promise<boolean> {
    const result = await driver.run(`DELETE FROM app_meta WHERE key = ?`, [
      manifestKeyFor(projectTreeNodeId),
    ]);
    return result.changes > 0;
  }

  return {
    get driver() {
      return driver;
    },
    insert,
    findByProject,
    findById: findByProject,
    list,
    update,
    upsert,
    delete: remove,
  };
}

/** Encode a manifest payload for the `app_meta.value` column. */
function encodePayload(
  projectTreeNodeId: string,
  data: ManifestData
): string {
  // Persist the project id alongside the payload so a row recovered
  // out of context (diagnostic dump, manual inspection) still knows
  // which project it belongs to. The lookup path doesn't actually
  // need this — the key already encodes the project id — so the
  // duplication is an integrity belt-and-braces rather than a load-
  // bearing field.
  return JSON.stringify({
    project_tree_node_id: projectTreeNodeId,
    data: normalizeManifestData(data),
  });
}

/**
 * Decode one `app_meta` row back into a {@link ManifestEntry}.
 *
 * Returns `undefined` for rows that do not belong to this repository
 * or whose payload cannot be parsed. Defensive on purpose — the file
 * SSOT is the recovery path, so a corrupt cache row should be dropped
 * rather than crashing the UI.
 */
function decodeRow(row: AppMetaRowShape): ManifestEntry | undefined {
  const projectIdFromKeyValue = projectIdFromKey(row.key);
  if (!projectIdFromKeyValue) return undefined;

  let parsed: unknown;
  try {
    parsed = JSON.parse(row.value);
  } catch {
    return undefined;
  }

  if (!isRecord(parsed)) return undefined;
  const data = parsed.data;
  const normalized = tryNormalizeManifestData(data);
  if (!normalized) return undefined;

  return {
    project_tree_node_id: projectIdFromKeyValue,
    data: normalized,
    updated_at: row.updated_at,
  };
}

/**
 * Coerce an unknown manifest payload into the canonical
 * {@link ManifestData} shape. Returns `undefined` when the payload is
 * structurally incompatible (missing version, wrong types, ...).
 */
function tryNormalizeManifestData(value: unknown): ManifestData | undefined {
  if (!isRecord(value)) return undefined;
  if (value.version !== 1) return undefined;
  return normalizeManifestData(value as Partial<ManifestData>);
}

/**
 * Normalize a {@link ManifestData}-shaped payload, filling defaults
 * for optional list fields and dropping malformed milestones. Used on
 * both the read and write paths so the persisted shape and the
 * returned shape match exactly.
 */
function normalizeManifestData(value: Partial<ManifestData>): ManifestData {
  return {
    version: 1,
    northStar: typeof value.northStar === "string" ? value.northStar : "",
    principles: normalizeStringArray(value.principles),
    currentFocus:
      typeof value.currentFocus === "string" ? value.currentFocus : "",
    successMetric:
      typeof value.successMetric === "string" ? value.successMetric : "",
    milestones: normalizeMilestoneArray(value.milestones),
  };
}

function normalizeStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is string => typeof entry === "string");
}

function normalizeMilestoneArray(
  value: unknown
): ManifestMilestoneData[] {
  if (!Array.isArray(value)) return [];
  const milestones: ManifestMilestoneData[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) continue;
    if (typeof entry.id !== "string" || entry.id.length === 0) continue;
    if (typeof entry.title !== "string" || entry.title.length === 0) continue;
    if (
      entry.status !== "todo" &&
      entry.status !== "doing" &&
      entry.status !== "done"
    ) {
      continue;
    }
    const milestone: ManifestMilestoneData = {
      id: entry.id,
      title: entry.title,
      status: entry.status,
    };
    if (typeof entry.due === "string") milestone.due = entry.due;
    if (typeof entry.notes === "string") milestone.notes = entry.notes;
    milestones.push(milestone);
  }
  return milestones;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

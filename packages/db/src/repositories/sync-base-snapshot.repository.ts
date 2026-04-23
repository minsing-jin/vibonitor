/**
 * SQLite-backed index for `.vibomonitor/.sync/<entity_id>.base.md`
 * snapshots.
 *
 * The base snapshot files on disk are the single source of truth for the
 * last-known common ancestor between local SSOT and remote GitHub state
 * during a 3-way merge (see `packages/db/src/sync/three-way-merge.ts`).
 * This repository is the typed CRUD surface over the SQLite projection
 * of those snapshots. Its writers are the file-watcher bridge (on
 * `create` / `modify` / `delete` events for `/.sync/*.base.md` files)
 * and the conflict-resolution pipeline (which writes the base as part of
 * the `resolve` route's atomic "file + base + remote" unit of work).
 *
 * The repository canonicalizes `content` (CRLF → LF, trailing newline
 * guaranteed) and hashes it with sha256 so `content_hash` stays in
 * lockstep with `sync_state.base_hash` for fast conflict detection.
 *
 * The table is keyed by `entity_id`, matching the basename of the
 * snapshot file with the `.base.md` suffix stripped.
 */

import { createHash } from "node:crypto";

import type { SqlDriver } from "../driver";
import { appendListOptions, definedEntries, requireRow } from "./_shared";
import type {
  RepositoryClock,
  RepositoryListOptions,
  SyncBaseSnapshot,
  SyncBaseSnapshotInsertInput,
  SyncBaseSnapshotRow,
  SyncBaseSnapshotUpdateInput,
} from "./types";

export interface SyncBaseSnapshotRepository {
  /** Shared SQL driver used by every method on this repository. */
  readonly driver: SqlDriver;

  /** Insert one snapshot row. Throws when a row already exists. */
  insert(input: SyncBaseSnapshotInsertInput): Promise<SyncBaseSnapshot>;

  /** Fetch one snapshot by entity id. */
  findById(entityId: string): Promise<SyncBaseSnapshot | undefined>;

  /**
   * Alias for {@link findById}; mirrors the convention used by other
   * repositories that expose a semantic lookup name alongside the
   * primary-key lookup.
   */
  findByEntityId(entityId: string): Promise<SyncBaseSnapshot | undefined>;

  /** List every snapshot in ascending entity id order. */
  list(options?: RepositoryListOptions): Promise<SyncBaseSnapshot[]>;

  /** List every snapshot for one entity kind. */
  listByEntityType(
    entityType: string,
    options?: RepositoryListOptions
  ): Promise<SyncBaseSnapshot[]>;

  /** Apply a partial patch to one snapshot row. */
  update(
    entityId: string,
    patch: SyncBaseSnapshotUpdateInput
  ): Promise<SyncBaseSnapshot | undefined>;

  /**
   * Insert or replace a snapshot row keyed by `entity_id`.
   *
   * The common write path used by the file-watcher bridge and the
   * conflict-resolution controller. `content_hash` and `byte_size`
   * default to values derived from the canonicalized body.
   */
  upsert(input: SyncBaseSnapshotInsertInput): Promise<SyncBaseSnapshot>;

  /** Delete one snapshot row by entity id. Returns `true` when removed. */
  delete(entityId: string): Promise<boolean>;
}

export interface CreateSyncBaseSnapshotRepositoryOptions {
  /** Clock used for default timestamp fields. */
  now: RepositoryClock;
}

/** Canonicalize snapshot content to match the on-disk writer. */
function canonicalizeContent(content: string): string {
  let out = content.replace(/\r\n?/g, "\n");
  if (out.length > 0 && !out.endsWith("\n")) out += "\n";
  return out;
}

function sha256Hex(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

function utf8ByteLength(content: string): number {
  return Buffer.byteLength(content, "utf8");
}

/** Create a typed repository over the `sync_base_snapshots` table. */
export function createSyncBaseSnapshotRepository(
  driver: SqlDriver,
  options: CreateSyncBaseSnapshotRepositoryOptions
): SyncBaseSnapshotRepository {
  async function findById(
    entityId: string
  ): Promise<SyncBaseSnapshot | undefined> {
    return driver.get<SyncBaseSnapshotRow>(
      `SELECT * FROM sync_base_snapshots WHERE entity_id = ?`,
      [entityId]
    );
  }

  async function list(
    optionsArg?: RepositoryListOptions
  ): Promise<SyncBaseSnapshot[]> {
    return driver.all<SyncBaseSnapshotRow>(
      appendListOptions(
        `SELECT * FROM sync_base_snapshots ORDER BY entity_id ASC`,
        optionsArg
      )
    );
  }

  async function listByEntityType(
    entityType: string,
    optionsArg?: RepositoryListOptions
  ): Promise<SyncBaseSnapshot[]> {
    return driver.all<SyncBaseSnapshotRow>(
      appendListOptions(
        `SELECT * FROM sync_base_snapshots WHERE entity_type = ? ORDER BY entity_id ASC`,
        optionsArg
      ),
      [entityType]
    );
  }

  function normalizeInsertRow(
    input: SyncBaseSnapshotInsertInput,
    stamp: string
  ): SyncBaseSnapshotRow {
    const canonical = canonicalizeContent(input.content);
    const contentHash = input.content_hash ?? sha256Hex(canonical);
    const byteSize = input.byte_size ?? utf8ByteLength(canonical);
    return {
      entity_id: input.entity_id,
      entity_type: input.entity_type ?? "kanban_issue",
      base_path: input.base_path,
      content: canonical,
      content_hash: contentHash,
      byte_size: byteSize,
      created_at: input.created_at ?? stamp,
      updated_at: input.updated_at ?? stamp,
    };
  }

  async function insert(
    input: SyncBaseSnapshotInsertInput
  ): Promise<SyncBaseSnapshot> {
    const stamp = options.now();
    const row = normalizeInsertRow(input, stamp);

    await driver.run(
      `INSERT INTO sync_base_snapshots (entity_id, entity_type, base_path, content, content_hash, byte_size, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        row.entity_id,
        row.entity_type,
        row.base_path,
        row.content,
        row.content_hash,
        row.byte_size,
        row.created_at,
        row.updated_at,
      ]
    );

    return requireRow(
      await findById(row.entity_id),
      `Inserted sync_base_snapshots row "${row.entity_id}" was not found.`
    );
  }

  async function upsert(
    input: SyncBaseSnapshotInsertInput
  ): Promise<SyncBaseSnapshot> {
    const stamp = options.now();
    const row = normalizeInsertRow(input, stamp);

    await driver.run(
      `INSERT INTO sync_base_snapshots (entity_id, entity_type, base_path, content, content_hash, byte_size, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(entity_id) DO UPDATE SET entity_type = excluded.entity_type, base_path = excluded.base_path, content = excluded.content, content_hash = excluded.content_hash, byte_size = excluded.byte_size, updated_at = excluded.updated_at`,
      [
        row.entity_id,
        row.entity_type,
        row.base_path,
        row.content,
        row.content_hash,
        row.byte_size,
        row.created_at,
        row.updated_at,
      ]
    );

    return requireRow(
      await findById(row.entity_id),
      `Upserted sync_base_snapshots row "${row.entity_id}" was not found.`
    );
  }

  async function update(
    entityId: string,
    patch: SyncBaseSnapshotUpdateInput
  ): Promise<SyncBaseSnapshot | undefined> {
    const hasAnyField = definedEntries(patch).length > 0;
    if (!hasAnyField) return findById(entityId);

    // `content` changes force a hash + byte-size refresh unless the
    // caller explicitly supplied overrides — this keeps cached
    // metadata coherent with `sync_state.base_hash` comparisons.
    const normalized: SyncBaseSnapshotUpdateInput = { ...patch };
    if (patch.content !== undefined) {
      const canonical = canonicalizeContent(patch.content);
      normalized.content = canonical;
      if (patch.content_hash === undefined) {
        normalized.content_hash = sha256Hex(canonical);
      }
      if (patch.byte_size === undefined) {
        normalized.byte_size = utf8ByteLength(canonical);
      }
    }
    if (normalized.updated_at === undefined) {
      normalized.updated_at = options.now();
    }

    const entries = definedEntries(normalized);
    const assignments = entries.map(([column]) => `${String(column)} = ?`);
    const params = entries.map(([, value]) => value);
    params.push(entityId);

    await driver.run(
      `UPDATE sync_base_snapshots SET ${assignments.join(", ")} WHERE entity_id = ?`,
      params
    );

    return findById(entityId);
  }

  async function remove(entityId: string): Promise<boolean> {
    const result = await driver.run(
      `DELETE FROM sync_base_snapshots WHERE entity_id = ?`,
      [entityId]
    );
    return result.changes > 0;
  }

  return {
    get driver() {
      return driver;
    },
    insert,
    findById,
    findByEntityId: findById,
    list,
    listByEntityType,
    update,
    upsert,
    delete: remove,
  };
}

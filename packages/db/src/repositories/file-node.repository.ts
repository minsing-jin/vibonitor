/**
 * Typed repository over the file rows of the `tree_nodes` table.
 *
 * File nodes are the only sidebar entries that mirror real on-disk
 * artifacts under `.vibomonitor/*`. They support a richer drag-reorder
 * contract than projects/folders (per `CLAUDE.md`): repositioning a
 * file row in the sidebar performs a real filesystem move on top of
 * the index update. The repository itself only manages the SQLite
 * projection — the FS-side work belongs to the runtime layer that
 * subscribes to repository writes.
 */

import type { SqlDriver } from "../driver";
import {
  createKindScopedTreeNodeRepository,
  type KindScopedTreeNodeRepository,
} from "./_kind-base";
import {
  FILE_NODE_KIND,
  type FileNode,
  type FileNodeInsertInput,
  type FileNodeRow,
  type FileNodeUpdateInput,
  type RepositoryClock,
  type RepositoryListOptions,
} from "./types";

export interface FileNodeRepository {
  /** Shared SQL driver used by every method on this repository. */
  readonly driver: SqlDriver;

  /**
   * Insert one file node and return the decoded result.
   *
   * `kind` is pinned to `'file'`; callers MUST NOT supply it.
   */
  insert(input: FileNodeInsertInput): Promise<FileNode>;

  /**
   * Fetch one file node by primary key.
   *
   * Returns `undefined` when no row matches the supplied id *or* when
   * the row exists but is not a file.
   */
  findById(id: string): Promise<FileNode | undefined>;

  /** Fetch one file node by materialized path. */
  findByPath(path: string): Promise<FileNode | undefined>;

  /** List every file node, ordered by `path ASC, id ASC`. */
  list(options?: RepositoryListOptions): Promise<FileNode[]>;

  /**
   * List every file that lives directly under one parent.
   *
   * Pass `null` to list orphaned root-level files (uncommon — most
   * file nodes hang off a project or folder). Results are ordered by
   * `position ASC, id ASC`.
   */
  listChildren(
    parentId: string | null,
    options?: RepositoryListOptions
  ): Promise<FileNode[]>;

  /**
   * List every file whose materialized path begins with `prefix`.
   *
   * Useful for indexing every file under a project subtree without a
   * recursive walk on the application side.
   */
  listByPathPrefix(
    prefix: string,
    options?: RepositoryListOptions
  ): Promise<FileNode[]>;

  /**
   * Apply a partial patch to one file row.
   *
   * `kind` is intentionally absent from the patch surface. When the
   * patch is non-empty and `updated_at` is omitted, the configured
   * clock stamps the change.
   */
  update(
    id: string,
    patch: FileNodeUpdateInput
  ): Promise<FileNode | undefined>;

  /** Delete one file node by primary key. Returns `true` when removed. */
  delete(id: string): Promise<boolean>;
}

export interface CreateFileNodeRepositoryOptions {
  /** Clock used for default timestamp fields. */
  now: RepositoryClock;
}

/** Create a typed repository over the file rows of `tree_nodes`. */
export function createFileNodeRepository(
  driver: SqlDriver,
  options: CreateFileNodeRepositoryOptions
): FileNodeRepository {
  const base: KindScopedTreeNodeRepository<FileNodeRow> =
    createKindScopedTreeNodeRepository<FileNodeRow>({
      driver,
      now: options.now,
      kind: FILE_NODE_KIND,
    });

  return {
    get driver() {
      return driver;
    },
    insert: (input) => base.insert(input),
    findById: (id) => base.findById(id),
    findByPath: (path) => base.findByPath(path),
    list: (optionsArg) => base.list(optionsArg),
    listChildren: (parentId, optionsArg) => base.listChildren(parentId, optionsArg),
    listByPathPrefix: (prefix, optionsArg) =>
      base.listByPathPrefix(prefix, optionsArg),
    update: (id, patch) => base.update(id, patch),
    delete: (id) => base.delete(id),
  };
}

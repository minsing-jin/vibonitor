/**
 * Typed repository over the folder rows of the `tree_nodes` table.
 *
 * Folder nodes are organizational groupers in the sidebar — they hold
 * other nodes (projects, files, daily notes) but do not own kanban
 * issues, terminal sessions, or scope/roadmap state of their own. The
 * repository pins `kind = 'folder'` at the SQL layer so reads and
 * writes stay scoped to folders even though the underlying table is
 * shared with project and file rows.
 *
 * Drag-reorder discipline (per `CLAUDE.md`): like project nodes,
 * folder reorders update only the index/manifest layer — never the
 * filesystem. This repository deliberately exposes no FS hooks.
 */

import type { SqlDriver } from "../driver";
import {
  createKindScopedTreeNodeRepository,
  type KindScopedTreeNodeRepository,
} from "./_kind-base";
import {
  FOLDER_NODE_KIND,
  type Folder,
  type FolderInsertInput,
  type FolderRow,
  type FolderUpdateInput,
  type RepositoryClock,
  type RepositoryListOptions,
} from "./types";

export interface FolderRepository {
  /** Shared SQL driver used by every method on this repository. */
  readonly driver: SqlDriver;

  /**
   * Insert one folder node and return the decoded result.
   *
   * `kind` is pinned to `'folder'`; callers MUST NOT supply it.
   */
  insert(input: FolderInsertInput): Promise<Folder>;

  /**
   * Fetch one folder by primary key.
   *
   * Returns `undefined` when no row matches the supplied id *or* when
   * the row exists but is not a folder.
   */
  findById(id: string): Promise<Folder | undefined>;

  /** Fetch one folder by materialized path. */
  findByPath(path: string): Promise<Folder | undefined>;

  /** List every folder node, ordered by `path ASC, id ASC`. */
  list(options?: RepositoryListOptions): Promise<Folder[]>;

  /**
   * List every folder that lives directly under one parent.
   *
   * Pass `null` to list root-level folders. Results are ordered by
   * `position ASC, id ASC`.
   */
  listChildren(
    parentId: string | null,
    options?: RepositoryListOptions
  ): Promise<Folder[]>;

  /** Convenience wrapper for `listChildren(null, options)`. */
  listRoots(options?: RepositoryListOptions): Promise<Folder[]>;

  /**
   * List every folder whose materialized path begins with `prefix`.
   *
   * Callers escape `%` / `_` themselves; the repository emits a plain
   * `LIKE ?` to stay consistent with the base tree-nodes API.
   */
  listByPathPrefix(
    prefix: string,
    options?: RepositoryListOptions
  ): Promise<Folder[]>;

  /**
   * Apply a partial patch to one folder row.
   *
   * `kind` is intentionally absent from the patch surface. When the
   * patch is non-empty and `updated_at` is omitted, the configured
   * clock stamps the change.
   */
  update(id: string, patch: FolderUpdateInput): Promise<Folder | undefined>;

  /** Delete one folder by primary key. Returns `true` when removed. */
  delete(id: string): Promise<boolean>;
}

export interface CreateFolderRepositoryOptions {
  /** Clock used for default timestamp fields. */
  now: RepositoryClock;
}

/** Create a typed repository over the folder rows of `tree_nodes`. */
export function createFolderRepository(
  driver: SqlDriver,
  options: CreateFolderRepositoryOptions
): FolderRepository {
  const base: KindScopedTreeNodeRepository<FolderRow> =
    createKindScopedTreeNodeRepository<FolderRow>({
      driver,
      now: options.now,
      kind: FOLDER_NODE_KIND,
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
    listRoots: (optionsArg) => base.listChildren(null, optionsArg),
    listByPathPrefix: (prefix, optionsArg) =>
      base.listByPathPrefix(prefix, optionsArg),
    update: (id, patch) => base.update(id, patch),
    delete: (id) => base.delete(id),
  };
}

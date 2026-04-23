/**
 * Typed repository over the project rows of the `tree_nodes` table.
 *
 * Project nodes are first-class entities in Vibonitor — they own
 * kanban issues, terminal sessions, manifest scope, and roadmap
 * milestones. This repository pins `kind = 'project'` at the SQL layer
 * so callers can never accidentally read or write a folder/file row
 * through the project surface, and so the returned shape carries the
 * `kind: 'project'` discriminator literal back to TypeScript callers.
 *
 * Drag-reorder discipline (per `CLAUDE.md`): updating a project node's
 * `parent_id` or `position` MUST NOT trigger an on-disk move. The
 * repository deliberately avoids any filesystem-side effects — that
 * concern lives in the sidebar/runtime layer.
 */

import type { SqlDriver } from "../driver";
import {
  createKindScopedTreeNodeRepository,
  type KindScopedTreeNodeRepository,
} from "./_kind-base";
import {
  PROJECT_NODE_KIND,
  type Project,
  type ProjectInsertInput,
  type ProjectRow,
  type ProjectUpdateInput,
  type RepositoryClock,
  type RepositoryListOptions,
} from "./types";

export interface ProjectRepository {
  /** Shared SQL driver used by every method on this repository. */
  readonly driver: SqlDriver;

  /**
   * Insert one project node and return the decoded result.
   *
   * `kind` is pinned to `'project'` and must not be supplied by the
   * caller; that is the only behavioral difference from the base
   * tree-nodes insert.
   */
  insert(input: ProjectInsertInput): Promise<Project>;

  /**
   * Fetch one project by primary key.
   *
   * Returns `undefined` when no row with the supplied id exists *or*
   * when the row exists but is not a project (e.g. it was created as a
   * folder). Callers that need a structured error should compose with
   * `requireEntity()` from `./base`.
   */
  findById(id: string): Promise<Project | undefined>;

  /** Fetch one project by materialized path. */
  findByPath(path: string): Promise<Project | undefined>;

  /** List every project node, ordered by `path ASC, id ASC`. */
  list(options?: RepositoryListOptions): Promise<Project[]>;

  /**
   * List every project that lives directly under one parent.
   *
   * Pass `null` to list root-level projects. Results are ordered by
   * `position ASC, id ASC` so the sidebar renders in the same order
   * across reloads.
   */
  listChildren(
    parentId: string | null,
    options?: RepositoryListOptions
  ): Promise<Project[]>;

  /**
   * Convenience wrapper for `listChildren(null, options)`. Returns
   * every project whose `parent_id` is `NULL` — the projects that sit
   * at the top of the sidebar.
   */
  listRoots(options?: RepositoryListOptions): Promise<Project[]>;

  /**
   * List every project whose materialized path begins with `prefix`.
   *
   * Useful for sidebar subtree filters. Callers are responsible for
   * escaping `%` and `_` when they want a literal prefix match — the
   * repository emits a plain `LIKE ?` without an `ESCAPE` clause to
   * match the convention set by the base `tree_nodes` repository.
   */
  listByPathPrefix(
    prefix: string,
    options?: RepositoryListOptions
  ): Promise<Project[]>;

  /**
   * Apply a partial patch to one project row.
   *
   * `kind` is intentionally absent from the patch — repointing a
   * project at a different kind would mean it is no longer a project.
   * When the patch is non-empty and `updated_at` is omitted, the
   * configured clock stamps the change.
   */
  update(
    id: string,
    patch: ProjectUpdateInput
  ): Promise<Project | undefined>;

  /** Delete one project by primary key. Returns `true` when removed. */
  delete(id: string): Promise<boolean>;
}

export interface CreateProjectRepositoryOptions {
  /** Clock used for default timestamp fields. */
  now: RepositoryClock;
}

/** Create a typed repository over the project rows of `tree_nodes`. */
export function createProjectRepository(
  driver: SqlDriver,
  options: CreateProjectRepositoryOptions
): ProjectRepository {
  const base: KindScopedTreeNodeRepository<ProjectRow> =
    createKindScopedTreeNodeRepository<ProjectRow>({
      driver,
      now: options.now,
      kind: PROJECT_NODE_KIND,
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

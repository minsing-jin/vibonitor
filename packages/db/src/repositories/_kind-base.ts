/**
 * Shared infrastructure for kind-scoped views over the `tree_nodes`
 * table.
 *
 * The Vibonitor sidebar treats `project`, `folder`, and `file` rows as
 * structurally distinct entities even though they share one SQLite
 * table — the application layer reasons about projects (scope owner,
 * kanban board owner, terminal owner), folders (organizational
 * groupers), and files (real on-disk artifacts) with different drag-
 * reorder, sync, and rendering rules. This module factors out the
 * identical prepared-statement plumbing those three repositories need
 * so each kind-scoped repo stays a thin, declarative wrapper.
 *
 * The factory:
 *   - Pins `kind` to a fixed literal at construction time so callers
 *     never have to pass it (and cannot accidentally mix kinds).
 *   - Emits the same column list every existing tree-node statement
 *     uses, keeping the on-disk shape consistent across repositories.
 *   - Reuses `appendListOptions` and `definedEntries` from `_shared`
 *     so pagination and partial patches behave identically to the
 *     base `TreeNodesRepository`.
 *
 * The exported {@link createKindScopedTreeNodeRepository} returns the
 * repository surface the three kind-scoped repositories share —
 * `insert`, `findById`, `findByPath`, `list`, `listChildren`,
 * `listByPathPrefix`, `update`, `delete`, plus a couple of internal
 * helpers (`refresh`) used by the public factories that wrap this.
 */

import type { SqlDriver } from "../driver";
import { appendListOptions, definedEntries, requireRow } from "./_shared";
import type {
  RepositoryClock,
  RepositoryListOptions,
  TreeNodeInsertInput,
  TreeNodeRow,
  TreeNodeUpdateInput,
} from "./types";

/**
 * Shape of a kind-scoped tree-node repository.
 *
 * Concrete public repositories (`ProjectRepository`, `FolderRepository`,
 * `FileNodeRepository`) wrap this with their own narrowed types so the
 * row shape returned to callers carries the discriminator literal.
 */
export interface KindScopedTreeNodeRepository<TEntity extends TreeNodeRow> {
  /** Insert one row, pinning `kind` to the configured literal. */
  insert(
    input: Omit<TreeNodeInsertInput, "kind">
  ): Promise<TEntity>;

  /** Fetch one row by primary key, scoped to the configured `kind`. */
  findById(id: string): Promise<TEntity | undefined>;

  /** Fetch one row by materialized path, scoped to the configured `kind`. */
  findByPath(path: string): Promise<TEntity | undefined>;

  /**
   * List every row of the configured `kind`.
   *
   * Ordered by `path ASC, id ASC` so the result is stable and matches
   * the materialized-path layout used by the sidebar.
   */
  list(options?: RepositoryListOptions): Promise<TEntity[]>;

  /**
   * List children of one parent, scoped to the configured `kind`.
   *
   * Pass `null` to list root-level rows of this kind. Results are
   * ordered by `position ASC, id ASC` to mirror the sibling order
   * maintained by the sidebar drag-reorder handler.
   */
  listChildren(
    parentId: string | null,
    options?: RepositoryListOptions
  ): Promise<TEntity[]>;

  /**
   * List every row whose materialized path begins with `prefix`,
   * scoped to the configured `kind`.
   */
  listByPathPrefix(
    prefix: string,
    options?: RepositoryListOptions
  ): Promise<TEntity[]>;

  /**
   * Apply a partial patch to one row.
   *
   * `kind` is intentionally absent from the patch input — switching the
   * discriminator would mean the row no longer belongs to this
   * repository. When the patch is non-empty and `updated_at` is
   * omitted, the configured clock stamps the change.
   */
  update(
    id: string,
    patch: Omit<TreeNodeUpdateInput, "kind">
  ): Promise<TEntity | undefined>;

  /** Delete one row by primary key. Returns `true` when removed. */
  delete(id: string): Promise<boolean>;
}

export interface CreateKindScopedTreeNodeRepositoryOptions {
  /** SQL driver shared with the registry. */
  driver: SqlDriver;
  /** Clock used for default timestamp fields. */
  now: RepositoryClock;
  /** Discriminator literal pinned to every read and write. */
  kind: TEntityKindLiteral;
}

/**
 * Discriminator-literal alias; widened to `string` because the schema
 * deliberately leaves `kind` open-ended (no `CHECK` constraint), but
 * concrete factories pass narrowed string-literal types so the public
 * row shape carries the literal back to callers.
 */
type TEntityKindLiteral = string;

/**
 * Build a kind-scoped repository over the `tree_nodes` table.
 *
 * Reused by the three public factories — see `project.repository.ts`,
 * `folder.repository.ts`, and `file-node.repository.ts`.
 */
export function createKindScopedTreeNodeRepository<TEntity extends TreeNodeRow>(
  options: CreateKindScopedTreeNodeRepositoryOptions
): KindScopedTreeNodeRepository<TEntity> {
  const { driver, now, kind } = options;

  async function findById(id: string): Promise<TEntity | undefined> {
    return driver.get<TEntity>(
      `SELECT * FROM tree_nodes WHERE id = ? AND kind = ?`,
      [id, kind]
    );
  }

  async function findByPath(path: string): Promise<TEntity | undefined> {
    return driver.get<TEntity>(
      `SELECT * FROM tree_nodes WHERE path = ? AND kind = ?`,
      [path, kind]
    );
  }

  async function list(
    optionsArg?: RepositoryListOptions
  ): Promise<TEntity[]> {
    return driver.all<TEntity>(
      appendListOptions(
        `SELECT * FROM tree_nodes WHERE kind = ? ORDER BY path ASC, id ASC`,
        optionsArg
      ),
      [kind]
    );
  }

  async function listChildren(
    parentId: string | null,
    optionsArg?: RepositoryListOptions
  ): Promise<TEntity[]> {
    if (parentId === null) {
      return driver.all<TEntity>(
        appendListOptions(
          `SELECT * FROM tree_nodes WHERE parent_id IS NULL AND kind = ? ORDER BY position ASC, id ASC`,
          optionsArg
        ),
        [kind]
      );
    }
    return driver.all<TEntity>(
      appendListOptions(
        `SELECT * FROM tree_nodes WHERE parent_id = ? AND kind = ? ORDER BY position ASC, id ASC`,
        optionsArg
      ),
      [parentId, kind]
    );
  }

  async function listByPathPrefix(
    prefix: string,
    optionsArg?: RepositoryListOptions
  ): Promise<TEntity[]> {
    return driver.all<TEntity>(
      appendListOptions(
        `SELECT * FROM tree_nodes WHERE path LIKE ? AND kind = ? ORDER BY path ASC, id ASC`,
        optionsArg
      ),
      [`${prefix}%`, kind]
    );
  }

  async function insert(
    input: Omit<TreeNodeInsertInput, "kind">
  ): Promise<TEntity> {
    const stamp = now();
    const row: TreeNodeRow = {
      id: input.id,
      parent_id: input.parent_id ?? null,
      kind,
      title: input.title,
      path: input.path,
      position: input.position,
      created_at: input.created_at ?? stamp,
      updated_at: input.updated_at ?? stamp,
    };

    await driver.run(
      `INSERT INTO tree_nodes (id, parent_id, kind, title, path, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        row.id,
        row.parent_id,
        row.kind,
        row.title,
        row.path,
        row.position,
        row.created_at,
        row.updated_at,
      ]
    );

    return requireRow(
      await findById(row.id),
      `Inserted tree_nodes row "${row.id}" (kind=${kind}) was not found.`
    );
  }

  async function update(
    id: string,
    patch: Omit<TreeNodeUpdateInput, "kind">
  ): Promise<TEntity | undefined> {
    const inputEntries = definedEntries(patch);
    if (inputEntries.length === 0) {
      return findById(id);
    }

    const normalizedPatch: Omit<TreeNodeUpdateInput, "kind"> = {
      ...patch,
      updated_at: patch.updated_at ?? now(),
    };
    const entries = definedEntries(normalizedPatch);
    const assignments = entries.map(([column]) => `${String(column)} = ?`);
    const params: unknown[] = entries.map(([, value]) => value);
    params.push(id, kind);

    await driver.run(
      `UPDATE tree_nodes SET ${assignments.join(", ")} WHERE id = ? AND kind = ?`,
      params
    );

    return findById(id);
  }

  async function remove(id: string): Promise<boolean> {
    const result = await driver.run(
      `DELETE FROM tree_nodes WHERE id = ? AND kind = ?`,
      [id, kind]
    );
    return result.changes > 0;
  }

  return {
    insert,
    findById,
    findByPath,
    list,
    listChildren,
    listByPathPrefix,
    update,
    delete: remove,
  };
}

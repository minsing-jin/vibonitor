import type { SqlDriver } from "../driver";
import { appendListOptions, definedEntries, requireRow } from "./_shared";
import type {
  RepositoryClock,
  RepositoryListOptions,
  TreeNode,
  TreeNodeInsertInput,
  TreeNodeRow,
  TreeNodeUpdateInput,
} from "./types";

export interface TreeNodesRepository {
  /** Shared SQL driver used by every method on this repository. */
  readonly driver: SqlDriver;

  /** Insert one `tree_nodes` row and return the decoded result. */
  insert(input: TreeNodeInsertInput): Promise<TreeNode>;

  /** Fetch one node by primary key. */
  findById(id: string): Promise<TreeNode | undefined>;

  /** List every node in ascending materialized-path order. */
  list(options?: RepositoryListOptions): Promise<TreeNode[]>;

  /**
   * List the children of one parent.
   *
   * Passing `null` returns the root nodes. Results are ordered by
   * `position ASC, id ASC`.
   */
  listChildren(
    parentId: string | null,
    options?: RepositoryListOptions
  ): Promise<TreeNode[]>;

  /**
   * List every node whose materialized path begins with `prefix`.
   *
   * Callers are responsible for escaping `%` and `_` when they want a
   * literal prefix match. The repository deliberately emits plain
   * `LIKE ?` without an `ESCAPE` clause.
   */
  listByPathPrefix(
    prefix: string,
    options?: RepositoryListOptions
  ): Promise<TreeNode[]>;

  /** Convenience wrapper for `listChildren(null, options)`. */
  listRoots(options?: RepositoryListOptions): Promise<TreeNode[]>;

  /**
   * Apply a partial patch to one row.
   *
   * When the patch is non-empty and `updated_at` is omitted, the
   * repository stamps it with `options.now()`.
   */
  update(id: string, patch: TreeNodeUpdateInput): Promise<TreeNode | undefined>;

  /** Delete one node by primary key. Returns `true` when removed. */
  delete(id: string): Promise<boolean>;
}

export interface CreateTreeNodesRepositoryOptions {
  /** Clock used for default timestamp fields. */
  now: RepositoryClock;
}

/** Create a typed repository over the `tree_nodes` table. */
export function createTreeNodesRepository(
  driver: SqlDriver,
  options: CreateTreeNodesRepositoryOptions
): TreeNodesRepository {
  async function findById(id: string): Promise<TreeNode | undefined> {
    return driver.get<TreeNodeRow>(`SELECT * FROM tree_nodes WHERE id = ?`, [id]);
  }

  async function list(optionsArg?: RepositoryListOptions): Promise<TreeNode[]> {
    return driver.all<TreeNodeRow>(
      appendListOptions(`SELECT * FROM tree_nodes ORDER BY path ASC, id ASC`, optionsArg)
    );
  }

  async function insert(input: TreeNodeInsertInput): Promise<TreeNode> {
    const stamp = options.now();
    const row: TreeNodeRow = {
      id: input.id,
      parent_id: input.parent_id ?? null,
      kind: input.kind,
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
      `Inserted tree_nodes row "${row.id}" was not found.`
    );
  }

  async function listChildren(
    parentId: string | null,
    optionsArg?: RepositoryListOptions
  ): Promise<TreeNode[]> {
    const baseSql =
      parentId === null
        ? `SELECT * FROM tree_nodes WHERE parent_id IS NULL ORDER BY position ASC, id ASC`
        : `SELECT * FROM tree_nodes WHERE parent_id = ? ORDER BY position ASC, id ASC`;
    const sql = appendListOptions(baseSql, optionsArg);
    return parentId === null
      ? driver.all<TreeNodeRow>(sql)
      : driver.all<TreeNodeRow>(sql, [parentId]);
  }

  async function listByPathPrefix(
    prefix: string,
    optionsArg?: RepositoryListOptions
  ): Promise<TreeNode[]> {
    return driver.all<TreeNodeRow>(
      appendListOptions(
        `SELECT * FROM tree_nodes WHERE path LIKE ? ORDER BY path ASC, id ASC`,
        optionsArg
      ),
      [`${prefix}%`]
    );
  }

  async function update(
    id: string,
    patch: TreeNodeUpdateInput
  ): Promise<TreeNode | undefined> {
    const inputEntries = definedEntries(patch);
    if (inputEntries.length === 0) {
      return findById(id);
    }

    const normalizedPatch: TreeNodeUpdateInput = {
      ...patch,
      updated_at: patch.updated_at ?? options.now(),
    };
    const entries = definedEntries(normalizedPatch);
    const assignments = entries.map(([column]) => `${String(column)} = ?`);
    const params = entries.map(([, value]) => value);
    params.push(id);

    await driver.run(
      `UPDATE tree_nodes SET ${assignments.join(", ")} WHERE id = ?`,
      params
    );

    return findById(id);
  }

  async function remove(id: string): Promise<boolean> {
    const result = await driver.run(`DELETE FROM tree_nodes WHERE id = ?`, [id]);
    return result.changes > 0;
  }

  return {
    get driver() {
      return driver;
    },
    insert,
    findById,
    list,
    listChildren,
    listByPathPrefix,
    listRoots: (optionsArg) => listChildren(null, optionsArg),
    update,
    delete: remove,
  };
}

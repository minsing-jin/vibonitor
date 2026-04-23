/**
 * TreeNodeRepo — typed repository over the `tree_nodes` table.
 *
 * Implements the canonical {@link Repository} CRUD contract from
 * `../repositories/base` and adds two tree-specific operations:
 *
 *   - `findByParentId` — list the direct children of one parent (or
 *     root nodes when `parentId` is `null`), ordered by
 *     `position ASC, id ASC`.
 *   - `reorder` — atomically assign new `position` values to a batch of
 *     sibling nodes inside a single transaction. The caller supplies a
 *     `{ id, position }[]` list; the repo validates that every id
 *     belongs to the same parent before writing.
 *
 * ### Drag-reorder discipline (from CLAUDE.md)
 * `project`, `folder`, and `daily_note` nodes → update SQLite only;
 * never move files on disk. `file` nodes → caller is responsible for
 * the real filesystem move. This repository is agnostic to that split;
 * it mutates the `position` (and optionally `parent_id`) columns
 * without touching the filesystem.
 *
 * ### Three-layer data architecture
 * `.vibomonitor/*` files remain the SSOT. This table is an index/cache
 * only — the file watcher updates it; the UI reads from it.
 */

import type { SqlDriver } from "../driver";
import {
  EntityNotFoundError,
  type Repository,
  type RepositoryFactoryOptions,
} from "../repositories/base";
import { appendListOptions, definedEntries, requireRow } from "../repositories/_shared";
import type {
  RepositoryListOptions,
  TreeNode,
  TreeNodeInsertInput,
  TreeNodeRow,
  TreeNodeUpdateInput,
} from "../repositories/types";

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

/**
 * One entry in the ordered list passed to {@link TreeNodeRepo.reorder}.
 *
 * Every entry must reference a node that shares the same `parent_id`
 * as the rest of the batch. The repo enforces this constraint and
 * throws {@link ReorderParentMismatchError} on violation.
 */
export interface ReorderEntry {
  /** Stable node identifier. */
  id: string;
  /** Target `position` value for the node after reorder. */
  position: number;
}

/**
 * Thrown when a `reorder` call mixes nodes from different parents.
 *
 * Reorder operations are always scoped to a single sibling list. If
 * the caller passes ids that span more than one `parent_id` the entire
 * batch is rejected without partial writes.
 */
export class ReorderParentMismatchError extends Error {
  constructor(ids: readonly string[]) {
    super(
      `reorder: all nodes must share the same parent_id. Mismatched ids: ${ids.join(", ")}`
    );
    this.name = "ReorderParentMismatchError";
  }
}

/**
 * Extended CRUD contract for the `tree_nodes` table.
 *
 * Extends the base {@link Repository} interface with two tree-aware
 * methods that do not map cleanly to the generic five-op contract.
 */
export interface TreeNodeRepo
  extends Repository<TreeNode, string, TreeNodeInsertInput, TreeNodeUpdateInput> {
  /**
   * List the direct children of `parentId`, ordered by
   * `position ASC, id ASC`.
   *
   * Pass `null` to retrieve root-level nodes (where `parent_id IS
   * NULL`). Supports the same pagination options as `findAll`.
   */
  findByParentId(
    parentId: string | null,
    options?: RepositoryListOptions
  ): Promise<TreeNode[]>;

  /**
   * Atomically reassign `position` values for a batch of sibling nodes.
   *
   * All entries in `items` must share the same `parent_id` in the
   * database. Throws {@link ReorderParentMismatchError} if they do not.
   * Throws {@link EntityNotFoundError} if any id in `items` does not
   * exist.
   *
   * The operation runs inside a single `driver.transaction()` call —
   * either every position is updated or none are.
   *
   * Returns the refreshed rows in the order they were supplied.
   */
  reorder(items: readonly ReorderEntry[]): Promise<TreeNode[]>;
}

// ---------------------------------------------------------------------------
// Factory options
// ---------------------------------------------------------------------------

/** Construction options for {@link createTreeNodeRepo}. */
export interface CreateTreeNodeRepoOptions extends RepositoryFactoryOptions {}

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------

/**
 * Create a {@link TreeNodeRepo} backed by the supplied SQL driver.
 *
 * The returned object holds a reference to `driver` on its `driver`
 * property so callers can enlist custom statements in the same
 * transaction scope when needed.
 */
export function createTreeNodeRepo(
  driver: SqlDriver,
  options: CreateTreeNodeRepoOptions
): TreeNodeRepo {
  // -------------------------------------------------------------------------
  // Internal helpers
  // -------------------------------------------------------------------------

  async function fetchById(id: string): Promise<TreeNode | undefined> {
    return driver.get<TreeNodeRow>(
      `SELECT * FROM tree_nodes WHERE id = ?`,
      [id]
    );
  }

  // -------------------------------------------------------------------------
  // Repository methods
  // -------------------------------------------------------------------------

  async function findById(id: string): Promise<TreeNode | undefined> {
    return fetchById(id);
  }

  async function findAll(listOptions?: RepositoryListOptions): Promise<TreeNode[]> {
    return driver.all<TreeNodeRow>(
      appendListOptions(
        `SELECT * FROM tree_nodes ORDER BY path ASC, id ASC`,
        listOptions
      )
    );
  }

  async function create(input: TreeNodeInsertInput): Promise<TreeNode> {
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
      `INSERT INTO tree_nodes
         (id, parent_id, kind, title, path, position, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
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
      await fetchById(row.id),
      `Inserted tree_nodes row "${row.id}" was not found on readback.`
    );
  }

  async function update(
    id: string,
    patch: TreeNodeUpdateInput
  ): Promise<TreeNode | undefined> {
    const inputEntries = definedEntries(patch);
    if (inputEntries.length === 0) {
      return fetchById(id);
    }

    const normalizedPatch: TreeNodeUpdateInput = {
      ...patch,
      updated_at: patch.updated_at ?? options.now(),
    };
    const entries = definedEntries(normalizedPatch);
    const assignments = entries.map(([column]) => `${String(column)} = ?`);
    const params: unknown[] = entries.map(([, value]) => value);
    params.push(id);

    await driver.run(
      `UPDATE tree_nodes SET ${assignments.join(", ")} WHERE id = ?`,
      params
    );

    return fetchById(id);
  }

  async function remove(id: string): Promise<boolean> {
    const result = await driver.run(
      `DELETE FROM tree_nodes WHERE id = ?`,
      [id]
    );
    return result.changes > 0;
  }

  async function findByParentId(
    parentId: string | null,
    listOptions?: RepositoryListOptions
  ): Promise<TreeNode[]> {
    const baseSql =
      parentId === null
        ? `SELECT * FROM tree_nodes WHERE parent_id IS NULL ORDER BY position ASC, id ASC`
        : `SELECT * FROM tree_nodes WHERE parent_id = ? ORDER BY position ASC, id ASC`;

    const sql = appendListOptions(baseSql, listOptions);

    return parentId === null
      ? driver.all<TreeNodeRow>(sql)
      : driver.all<TreeNodeRow>(sql, [parentId]);
  }

  async function reorder(items: readonly ReorderEntry[]): Promise<TreeNode[]> {
    if (items.length === 0) {
      return [];
    }

    // Fetch all referenced nodes to validate existence and parent homogeneity.
    const nodes = await Promise.all(
      items.map(async ({ id }) => {
        const node = await fetchById(id);
        if (node === undefined) {
          throw new EntityNotFoundError("tree_nodes", id);
        }
        return node;
      })
    );

    // Every node must share the same parent_id.
    const firstParent = nodes[0].parent_id;
    const mismatchedIds = nodes
      .filter((n) => n.parent_id !== firstParent)
      .map((n) => n.id);

    if (mismatchedIds.length > 0) {
      throw new ReorderParentMismatchError(mismatchedIds);
    }

    const stamp = options.now();

    // Apply all position updates atomically.
    await driver.transaction(async () => {
      for (const { id, position } of items) {
        await driver.run(
          `UPDATE tree_nodes SET position = ?, updated_at = ? WHERE id = ?`,
          [position, stamp, id]
        );
      }
    });

    // Return refreshed rows in the same order as the input.
    const results = await Promise.all(
      items.map(({ id }) =>
        fetchById(id).then((node) =>
          requireRow(
            node,
            `tree_nodes row "${id}" disappeared during reorder.`
          )
        )
      )
    );

    return results;
  }

  // -------------------------------------------------------------------------
  // Return the repository object
  // -------------------------------------------------------------------------

  return {
    get driver() {
      return driver;
    },
    findById,
    findAll,
    create,
    update,
    delete: remove,
    findByParentId,
    reorder,
  };
}

/**
 * KanbanIssueRepo — typed repository over the `kanban_issues` table.
 *
 * Implements the canonical {@link Repository} CRUD contract from
 * `../repositories/base` and adds two query-oriented operations:
 *
 *   - `findByProjectId` — list every issue belonging to one project
 *     tree node, ordered by `status ASC, column_position ASC, id ASC`.
 *   - `findByStatus` — list every issue in one project node and one
 *     status column, ordered by `column_position ASC, id ASC`.
 *
 * ### Three-layer data architecture
 * `.vibomonitor/*` files remain the SSOT. The `kanban_issues` table is
 * an index/cache only — the file watcher populates it and the UI reads
 * from it. Nothing here is authoritative; any row can be rebuilt from
 * the corresponding SSOT markdown file at any time.
 *
 * ### JSON-backed columns
 * `labels`, `assignees`, and `pr_links` are stored as JSON TEXT
 * arrays in the database. The repository decodes them to native
 * `string[]` on every read, so callers never parse raw JSON.
 */

import type { SqlDriver } from "../driver";
import { decodeJsonArray, encodeJsonArray } from "../repositories/_json";
import {
  appendListOptions,
  definedEntries,
  requireRow,
} from "../repositories/_shared";
import {
  EntityNotFoundError,
  type Repository,
  type RepositoryFactoryOptions,
} from "../repositories/base";
import type {
  KanbanIssue,
  KanbanIssueInsertInput,
  KanbanIssueRow,
  KanbanIssueUpdateInput,
  RepositoryListOptions,
} from "../repositories/types";

// ---------------------------------------------------------------------------
// Internal encoded-patch shape
// ---------------------------------------------------------------------------

interface EncodedPatch {
  tree_node_id?: string;
  title?: string;
  body?: string;
  status?: string;
  column_position?: number;
  github_issue_number?: number | null;
  github_node_id?: string | null;
  github_state?: string | null;
  labels_json?: string;
  milestone?: string | null;
  assignees_json?: string;
  pr_links_json?: string;
  comments_count?: number;
  updated_at?: string;
  synced_at?: string | null;
}

// ---------------------------------------------------------------------------
// Public interface
// ---------------------------------------------------------------------------

/**
 * Extended CRUD contract for the `kanban_issues` table.
 *
 * Extends {@link Repository} with two board-aware read operations that
 * do not map cleanly to the generic five-op contract.
 */
export interface KanbanIssueRepo
  extends Repository<
    KanbanIssue,
    string,
    KanbanIssueInsertInput,
    KanbanIssueUpdateInput
  > {
  /**
   * List every issue for one project tree node.
   *
   * Results are ordered by `status ASC, column_position ASC, id ASC`
   * so the board can render all columns from a single query when the
   * column count is small.
   *
   * Supports the same pagination options as `findAll`.
   */
  findByProjectId(
    projectId: string,
    options?: RepositoryListOptions
  ): Promise<KanbanIssue[]>;

  /**
   * List every issue for one project node that matches a specific status
   * (board column) key.
   *
   * Results are ordered by `column_position ASC, id ASC` — the order
   * in which the board renders cards within a column.
   *
   * Supports the same pagination options as `findAll`.
   */
  findByStatus(
    projectId: string,
    status: string,
    options?: RepositoryListOptions
  ): Promise<KanbanIssue[]>;
}

// ---------------------------------------------------------------------------
// Factory options
// ---------------------------------------------------------------------------

/** Construction options for {@link createKanbanIssueRepo}. */
export interface CreateKanbanIssueRepoOptions extends RepositoryFactoryOptions {}

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------

/**
 * Create a {@link KanbanIssueRepo} backed by the supplied SQL driver.
 *
 * The returned object holds a reference to `driver` on its `driver`
 * property so callers can enlist custom statements in the same
 * transaction scope when needed.
 */
export function createKanbanIssueRepo(
  driver: SqlDriver,
  options: CreateKanbanIssueRepoOptions
): KanbanIssueRepo {
  // -------------------------------------------------------------------------
  // Internal helpers
  // -------------------------------------------------------------------------

  function decodeRow(row: KanbanIssueRow): KanbanIssue {
    return {
      id: row.id,
      tree_node_id: row.tree_node_id,
      title: row.title,
      body: row.body,
      status: row.status,
      column_position: row.column_position,
      github_issue_number: row.github_issue_number,
      github_node_id: row.github_node_id,
      github_state: row.github_state,
      labels: decodeJsonArray(row.labels_json),
      milestone: row.milestone,
      assignees: decodeJsonArray(row.assignees_json),
      pr_links: decodeJsonArray(row.pr_links_json),
      comments_count: row.comments_count,
      created_at: row.created_at,
      updated_at: row.updated_at,
      synced_at: row.synced_at,
    };
  }

  function encodeInsertRow(
    input: KanbanIssueInsertInput,
    stamp: string
  ): KanbanIssueRow {
    return {
      id: input.id,
      tree_node_id: input.tree_node_id,
      title: input.title,
      body: input.body ?? "",
      status: input.status,
      column_position: input.column_position ?? 0,
      github_issue_number: input.github_issue_number ?? null,
      github_node_id: input.github_node_id ?? null,
      github_state: input.github_state ?? null,
      labels_json: encodeJsonArray(input.labels ?? []),
      milestone: input.milestone ?? null,
      assignees_json: encodeJsonArray(input.assignees ?? []),
      pr_links_json: encodeJsonArray(input.pr_links ?? []),
      comments_count: input.comments_count ?? 0,
      created_at: input.created_at ?? stamp,
      updated_at: input.updated_at ?? stamp,
      synced_at: input.synced_at ?? null,
    };
  }

  function encodeUpdatePatch(patch: KanbanIssueUpdateInput): EncodedPatch {
    const encoded: EncodedPatch = {};

    if (patch.tree_node_id !== undefined) encoded.tree_node_id = patch.tree_node_id;
    if (patch.title !== undefined) encoded.title = patch.title;
    if (patch.body !== undefined) encoded.body = patch.body;
    if (patch.status !== undefined) encoded.status = patch.status;
    if (patch.column_position !== undefined) {
      encoded.column_position = patch.column_position;
    }
    if (patch.github_issue_number !== undefined) {
      encoded.github_issue_number = patch.github_issue_number;
    }
    if (patch.github_node_id !== undefined) {
      encoded.github_node_id = patch.github_node_id;
    }
    if (patch.github_state !== undefined) {
      encoded.github_state = patch.github_state;
    }
    if (patch.labels !== undefined) {
      encoded.labels_json = encodeJsonArray(patch.labels);
    }
    if (patch.milestone !== undefined) encoded.milestone = patch.milestone;
    if (patch.assignees !== undefined) {
      encoded.assignees_json = encodeJsonArray(patch.assignees);
    }
    if (patch.pr_links !== undefined) {
      encoded.pr_links_json = encodeJsonArray(patch.pr_links);
    }
    if (patch.comments_count !== undefined) {
      encoded.comments_count = patch.comments_count;
    }
    if (patch.updated_at !== undefined) encoded.updated_at = patch.updated_at;
    if (patch.synced_at !== undefined) encoded.synced_at = patch.synced_at;

    return encoded;
  }

  async function fetchById(id: string): Promise<KanbanIssue | undefined> {
    const row = await driver.get<KanbanIssueRow>(
      `SELECT * FROM kanban_issues WHERE id = ?`,
      [id]
    );
    return row ? decodeRow(row) : undefined;
  }

  // -------------------------------------------------------------------------
  // Repository methods
  // -------------------------------------------------------------------------

  async function findById(id: string): Promise<KanbanIssue | undefined> {
    return fetchById(id);
  }

  async function findAll(
    listOptions?: RepositoryListOptions
  ): Promise<KanbanIssue[]> {
    const rows = await driver.all<KanbanIssueRow>(
      appendListOptions(
        `SELECT * FROM kanban_issues ORDER BY tree_node_id ASC, status ASC, column_position ASC, id ASC`,
        listOptions
      )
    );
    return rows.map(decodeRow);
  }

  async function findByProjectId(
    projectId: string,
    listOptions?: RepositoryListOptions
  ): Promise<KanbanIssue[]> {
    const rows = await driver.all<KanbanIssueRow>(
      appendListOptions(
        `SELECT * FROM kanban_issues WHERE tree_node_id = ? ORDER BY status ASC, column_position ASC, id ASC`,
        listOptions
      ),
      [projectId]
    );
    return rows.map(decodeRow);
  }

  async function findByStatus(
    projectId: string,
    status: string,
    listOptions?: RepositoryListOptions
  ): Promise<KanbanIssue[]> {
    const rows = await driver.all<KanbanIssueRow>(
      appendListOptions(
        `SELECT * FROM kanban_issues WHERE tree_node_id = ? AND status = ? ORDER BY column_position ASC, id ASC`,
        listOptions
      ),
      [projectId, status]
    );
    return rows.map(decodeRow);
  }

  async function create(input: KanbanIssueInsertInput): Promise<KanbanIssue> {
    const stamp = options.now();
    const row = encodeInsertRow(input, stamp);

    await driver.run(
      `INSERT INTO kanban_issues
         (id, tree_node_id, title, body, status, column_position,
          github_issue_number, github_node_id, github_state,
          labels_json, milestone, assignees_json, pr_links_json,
          comments_count, created_at, updated_at, synced_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        row.id,
        row.tree_node_id,
        row.title,
        row.body,
        row.status,
        row.column_position,
        row.github_issue_number,
        row.github_node_id,
        row.github_state,
        row.labels_json,
        row.milestone,
        row.assignees_json,
        row.pr_links_json,
        row.comments_count,
        row.created_at,
        row.updated_at,
        row.synced_at,
      ]
    );

    return requireRow(
      await fetchById(row.id),
      `Inserted kanban_issues row "${row.id}" was not found on readback.`
    );
  }

  async function update(
    id: string,
    patch: KanbanIssueUpdateInput
  ): Promise<KanbanIssue | undefined> {
    const encodedPatch = encodeUpdatePatch(patch);
    const inputEntries = definedEntries(encodedPatch);
    if (inputEntries.length === 0) {
      return fetchById(id);
    }

    if (encodedPatch.updated_at === undefined) {
      encodedPatch.updated_at = options.now();
    }

    const entries = definedEntries(encodedPatch);
    const assignments = entries.map(([column]) => `${String(column)} = ?`);
    const params: unknown[] = entries.map(([, value]) => value);
    params.push(id);

    await driver.run(
      `UPDATE kanban_issues SET ${assignments.join(", ")} WHERE id = ?`,
      params
    );

    return fetchById(id);
  }

  async function remove(id: string): Promise<boolean> {
    const result = await driver.run(
      `DELETE FROM kanban_issues WHERE id = ?`,
      [id]
    );
    return result.changes > 0;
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
    findByProjectId,
    findByStatus,
  };
}

// ---------------------------------------------------------------------------
// Re-export EntityNotFoundError for callers that need it
// ---------------------------------------------------------------------------
export { EntityNotFoundError };

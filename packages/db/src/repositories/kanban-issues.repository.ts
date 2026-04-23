import type { SqlDriver } from "../driver";
import { decodeJsonArray, encodeJsonArray } from "./_json";
import { appendListOptions, definedEntries, requireRow } from "./_shared";
import type {
  KanbanIssue,
  KanbanIssueInsertInput,
  KanbanIssueRow,
  KanbanIssueUpdateInput,
  RepositoryClock,
  RepositoryListOptions,
} from "./types";

interface EncodedKanbanIssuePatch {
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

export interface KanbanIssuesRepository {
  /** Shared SQL driver used by every method on this repository. */
  readonly driver: SqlDriver;

  /** Insert one `kanban_issues` row and return the decoded result. */
  insert(input: KanbanIssueInsertInput): Promise<KanbanIssue>;

  /** Fetch one issue by primary key. */
  findById(id: string): Promise<KanbanIssue | undefined>;

  /** List every issue in project/status/position order. */
  list(options?: RepositoryListOptions): Promise<KanbanIssue[]>;

  /**
   * List every issue for one project node.
   *
   * Results are ordered by `status ASC, column_position ASC, id ASC`.
   */
  listByTreeNode(
    treeNodeId: string,
    options?: RepositoryListOptions
  ): Promise<KanbanIssue[]>;

  /**
   * List every issue for one project node and status key.
   *
   * Results are ordered by `column_position ASC, id ASC`.
   */
  listByStatus(
    treeNodeId: string,
    status: string,
    options?: RepositoryListOptions
  ): Promise<KanbanIssue[]>;

  /** Look up one issue by GitHub REST issue number. */
  findByGithubIssueNumber(number: number): Promise<KanbanIssue | undefined>;

  /**
   * Apply a partial patch to one row.
   *
   * When the patch is non-empty and `updated_at` is omitted, the
   * repository stamps it with `options.now()`.
   */
  update(
    id: string,
    patch: KanbanIssueUpdateInput
  ): Promise<KanbanIssue | undefined>;

  /** Delete one issue by primary key. Returns `true` when removed. */
  delete(id: string): Promise<boolean>;
}

export interface CreateKanbanIssuesRepositoryOptions {
  /** Clock used for default timestamp fields. */
  now: RepositoryClock;
}

/** Create a typed repository over the `kanban_issues` table. */
export function createKanbanIssuesRepository(
  driver: SqlDriver,
  options: CreateKanbanIssuesRepositoryOptions
): KanbanIssuesRepository {
  async function findById(id: string): Promise<KanbanIssue | undefined> {
    const row = await driver.get<KanbanIssueRow>(
      `SELECT * FROM kanban_issues WHERE id = ?`,
      [id]
    );
    return row ? decodeRow(row) : undefined;
  }

  async function list(
    optionsArg?: RepositoryListOptions
  ): Promise<KanbanIssue[]> {
    const rows = await driver.all<KanbanIssueRow>(
      appendListOptions(
        `SELECT * FROM kanban_issues ORDER BY tree_node_id ASC, status ASC, column_position ASC, id ASC`,
        optionsArg
      )
    );
    return rows.map(decodeRow);
  }

  async function listByTreeNode(
    treeNodeId: string,
    optionsArg?: RepositoryListOptions
  ): Promise<KanbanIssue[]> {
    const rows = await driver.all<KanbanIssueRow>(
      appendListOptions(
        `SELECT * FROM kanban_issues WHERE tree_node_id = ? ORDER BY status ASC, column_position ASC, id ASC`,
        optionsArg
      ),
      [treeNodeId]
    );
    return rows.map(decodeRow);
  }

  async function listByStatus(
    treeNodeId: string,
    status: string,
    optionsArg?: RepositoryListOptions
  ): Promise<KanbanIssue[]> {
    const rows = await driver.all<KanbanIssueRow>(
      appendListOptions(
        `SELECT * FROM kanban_issues WHERE tree_node_id = ? AND status = ? ORDER BY column_position ASC, id ASC`,
        optionsArg
      ),
      [treeNodeId, status]
    );
    return rows.map(decodeRow);
  }

  async function findByGithubIssueNumber(
    number: number
  ): Promise<KanbanIssue | undefined> {
    const row = await driver.get<KanbanIssueRow>(
      `SELECT * FROM kanban_issues WHERE github_issue_number = ?`,
      [number]
    );
    return row ? decodeRow(row) : undefined;
  }

  async function insert(input: KanbanIssueInsertInput): Promise<KanbanIssue> {
    const stamp = options.now();
    const row = encodeInsertRow(input, stamp);

    await driver.run(
      `INSERT INTO kanban_issues (id, tree_node_id, title, body, status, column_position, github_issue_number, github_node_id, github_state, labels_json, milestone, assignees_json, pr_links_json, comments_count, created_at, updated_at, synced_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
      await findById(row.id),
      `Inserted kanban_issues row "${row.id}" was not found.`
    );
  }

  async function update(
    id: string,
    patch: KanbanIssueUpdateInput
  ): Promise<KanbanIssue | undefined> {
    const encodedPatch = encodeUpdatePatch(patch);
    const inputEntries = definedEntries(encodedPatch);
    if (inputEntries.length === 0) {
      return findById(id);
    }

    if (encodedPatch.updated_at === undefined) {
      encodedPatch.updated_at = options.now();
    }

    const entries = definedEntries(encodedPatch);
    const assignments = entries.map(([column]) => `${String(column)} = ?`);
    const params = entries.map(([, value]) => value);
    params.push(id);

    await driver.run(
      `UPDATE kanban_issues SET ${assignments.join(", ")} WHERE id = ?`,
      params
    );

    return findById(id);
  }

  async function remove(id: string): Promise<boolean> {
    const result = await driver.run(`DELETE FROM kanban_issues WHERE id = ?`, [
      id,
    ]);
    return result.changes > 0;
  }

  return {
    get driver() {
      return driver;
    },
    insert,
    findById,
    list,
    listByTreeNode,
    listByStatus,
    findByGithubIssueNumber,
    update,
    delete: remove,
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

function encodeUpdatePatch(
  patch: KanbanIssueUpdateInput
): EncodedKanbanIssuePatch {
  const encoded: EncodedKanbanIssuePatch = {};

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

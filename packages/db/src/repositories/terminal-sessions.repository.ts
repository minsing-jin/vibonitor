import type { SqlDriver } from "../driver";
import { decodeJsonArray, decodeJsonObject, encodeJsonArray, encodeJsonObject } from "./_json";
import { appendListOptions, definedEntries, requireRow } from "./_shared";
import type {
  RepositoryClock,
  RepositoryListOptions,
  TerminalSession,
  TerminalSessionInsertInput,
  TerminalSessionRow,
  TerminalSessionUpdateInput,
} from "./types";

interface EncodedTerminalSessionPatch {
  tree_node_id?: string | null;
  kanban_issue_id?: string | null;
  title?: string;
  shell?: string;
  cwd?: string;
  env_json?: string;
  command_history_json?: string;
  scrollback_buffer?: string;
  scrollback_cursor?: number;
  status?: string;
  pid?: number | null;
  exit_code?: number | null;
  updated_at?: string;
  last_active_at?: string;
}

/**
 * Error raised when a terminal-session write would leave the row
 * without either owner column populated.
 */
export class TerminalSessionOwnershipError extends Error {
  constructor(
    message = "terminal_sessions rows require at least one owner: tree_node_id or kanban_issue_id."
  ) {
    super(message);
    this.name = "TerminalSessionOwnershipError";
  }
}

export interface TerminalSessionsRepository {
  /** Shared SQL driver used by every method on this repository. */
  readonly driver: SqlDriver;

  /** Insert one `terminal_sessions` row and return the decoded result. */
  insert(input: TerminalSessionInsertInput): Promise<TerminalSession>;

  /** Fetch one session by primary key. */
  findById(id: string): Promise<TerminalSession | undefined>;

  /** List every session in descending activity order. */
  list(options?: RepositoryListOptions): Promise<TerminalSession[]>;

  /**
   * List project-owned sessions for one tree node.
   *
   * The query intentionally excludes card-owned sessions by requiring
   * `kanban_issue_id IS NULL`, which matches the access pattern
   * documented in migration 0004.
   */
  listByTreeNode(
    treeNodeId: string,
    options?: RepositoryListOptions
  ): Promise<TerminalSession[]>;

  /** List every session attached to one kanban card. */
  listByKanbanIssue(
    kanbanIssueId: string,
    options?: RepositoryListOptions
  ): Promise<TerminalSession[]>;

  /** List every session with a given lifecycle state. */
  listByStatus(
    status: string,
    options?: RepositoryListOptions
  ): Promise<TerminalSession[]>;

  /**
   * Apply a partial patch to one row.
   *
   * When the patch is non-empty and `updated_at` is omitted, the
   * repository stamps it with `options.now()`.
   */
  update(
    id: string,
    patch: TerminalSessionUpdateInput
  ): Promise<TerminalSession | undefined>;

  /** Delete one session by primary key. Returns `true` when removed. */
  delete(id: string): Promise<boolean>;
}

export interface CreateTerminalSessionsRepositoryOptions {
  /** Clock used for default timestamp fields. */
  now: RepositoryClock;
}

/** Create a typed repository over the `terminal_sessions` table. */
export function createTerminalSessionsRepository(
  driver: SqlDriver,
  options: CreateTerminalSessionsRepositoryOptions
): TerminalSessionsRepository {
  async function findById(id: string): Promise<TerminalSession | undefined> {
    const row = await driver.get<TerminalSessionRow>(
      `SELECT * FROM terminal_sessions WHERE id = ?`,
      [id]
    );
    return row ? decodeRow(row) : undefined;
  }

  async function list(
    optionsArg?: RepositoryListOptions
  ): Promise<TerminalSession[]> {
    const rows = await driver.all<TerminalSessionRow>(
      appendListOptions(
        `SELECT * FROM terminal_sessions ORDER BY last_active_at DESC, id ASC`,
        optionsArg
      )
    );
    return rows.map(decodeRow);
  }

  async function listByTreeNode(
    treeNodeId: string,
    optionsArg?: RepositoryListOptions
  ): Promise<TerminalSession[]> {
    const rows = await driver.all<TerminalSessionRow>(
      appendListOptions(
        `SELECT * FROM terminal_sessions WHERE tree_node_id = ? AND kanban_issue_id IS NULL ORDER BY last_active_at DESC`,
        optionsArg
      ),
      [treeNodeId]
    );
    return rows.map(decodeRow);
  }

  async function listByKanbanIssue(
    kanbanIssueId: string,
    optionsArg?: RepositoryListOptions
  ): Promise<TerminalSession[]> {
    const rows = await driver.all<TerminalSessionRow>(
      appendListOptions(
        `SELECT * FROM terminal_sessions WHERE kanban_issue_id = ? ORDER BY last_active_at DESC`,
        optionsArg
      ),
      [kanbanIssueId]
    );
    return rows.map(decodeRow);
  }

  async function listByStatus(
    status: string,
    optionsArg?: RepositoryListOptions
  ): Promise<TerminalSession[]> {
    const rows = await driver.all<TerminalSessionRow>(
      appendListOptions(
        `SELECT * FROM terminal_sessions WHERE status = ? ORDER BY last_active_at DESC`,
        optionsArg
      ),
      [status]
    );
    return rows.map(decodeRow);
  }

  async function insert(
    input: TerminalSessionInsertInput
  ): Promise<TerminalSession> {
    assertHasOwner(input.tree_node_id ?? null, input.kanban_issue_id ?? null);

    const stamp = options.now();
    const row: TerminalSessionRow = {
      id: input.id,
      tree_node_id: input.tree_node_id ?? null,
      kanban_issue_id: input.kanban_issue_id ?? null,
      title: input.title,
      shell: input.shell,
      cwd: input.cwd,
      env_json: encodeJsonObject(input.env ?? {}),
      command_history_json: encodeJsonArray(input.command_history ?? []),
      scrollback_buffer: input.scrollback_buffer ?? "",
      scrollback_cursor: input.scrollback_cursor ?? 0,
      status: input.status,
      pid: input.pid ?? null,
      exit_code: input.exit_code ?? null,
      created_at: input.created_at ?? stamp,
      updated_at: input.updated_at ?? stamp,
      last_active_at: input.last_active_at ?? stamp,
    };

    await driver.run(
      `INSERT INTO terminal_sessions (id, tree_node_id, kanban_issue_id, title, shell, cwd, env_json, command_history_json, scrollback_buffer, scrollback_cursor, status, pid, exit_code, created_at, updated_at, last_active_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        row.id,
        row.tree_node_id,
        row.kanban_issue_id,
        row.title,
        row.shell,
        row.cwd,
        row.env_json,
        row.command_history_json,
        row.scrollback_buffer,
        row.scrollback_cursor,
        row.status,
        row.pid,
        row.exit_code,
        row.created_at,
        row.updated_at,
        row.last_active_at,
      ]
    );

    return requireRow(
      await findById(row.id),
      `Inserted terminal_sessions row "${row.id}" was not found.`
    );
  }

  async function update(
    id: string,
    patch: TerminalSessionUpdateInput
  ): Promise<TerminalSession | undefined> {
    const encodedPatch = encodeUpdatePatch(patch);
    const inputEntries = definedEntries(encodedPatch);
    if (inputEntries.length === 0) {
      return findById(id);
    }

    if (
      patch.tree_node_id !== undefined ||
      patch.kanban_issue_id !== undefined
    ) {
      const existing = await findById(id);
      if (!existing) {
        return undefined;
      }
      const nextTreeNodeId =
        patch.tree_node_id !== undefined
          ? patch.tree_node_id
          : existing.tree_node_id;
      const nextKanbanIssueId =
        patch.kanban_issue_id !== undefined
          ? patch.kanban_issue_id
          : existing.kanban_issue_id;
      assertHasOwner(nextTreeNodeId, nextKanbanIssueId);
    }

    if (encodedPatch.updated_at === undefined) {
      encodedPatch.updated_at = options.now();
    }

    const entries = definedEntries(encodedPatch);
    const assignments = entries.map(([column]) => `${String(column)} = ?`);
    const params = entries.map(([, value]) => value);
    params.push(id);

    await driver.run(
      `UPDATE terminal_sessions SET ${assignments.join(", ")} WHERE id = ?`,
      params
    );

    return findById(id);
  }

  async function remove(id: string): Promise<boolean> {
    const result = await driver.run(
      `DELETE FROM terminal_sessions WHERE id = ?`,
      [id]
    );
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
    listByKanbanIssue,
    listByStatus,
    update,
    delete: remove,
  };
}

function encodeUpdatePatch(
  patch: TerminalSessionUpdateInput
): EncodedTerminalSessionPatch {
  const encoded: EncodedTerminalSessionPatch = {};

  if (patch.tree_node_id !== undefined) encoded.tree_node_id = patch.tree_node_id;
  if (patch.kanban_issue_id !== undefined) {
    encoded.kanban_issue_id = patch.kanban_issue_id;
  }
  if (patch.title !== undefined) encoded.title = patch.title;
  if (patch.shell !== undefined) encoded.shell = patch.shell;
  if (patch.cwd !== undefined) encoded.cwd = patch.cwd;
  if (patch.env !== undefined) encoded.env_json = encodeJsonObject(patch.env);
  if (patch.command_history !== undefined) {
    encoded.command_history_json = encodeJsonArray(patch.command_history);
  }
  if (patch.scrollback_buffer !== undefined) {
    encoded.scrollback_buffer = patch.scrollback_buffer;
  }
  if (patch.scrollback_cursor !== undefined) {
    encoded.scrollback_cursor = patch.scrollback_cursor;
  }
  if (patch.status !== undefined) encoded.status = patch.status;
  if (patch.pid !== undefined) encoded.pid = patch.pid;
  if (patch.exit_code !== undefined) encoded.exit_code = patch.exit_code;
  if (patch.updated_at !== undefined) encoded.updated_at = patch.updated_at;
  if (patch.last_active_at !== undefined) {
    encoded.last_active_at = patch.last_active_at;
  }

  return encoded;
}

function decodeRow(row: TerminalSessionRow): TerminalSession {
  return {
    id: row.id,
    tree_node_id: row.tree_node_id,
    kanban_issue_id: row.kanban_issue_id,
    title: row.title,
    shell: row.shell,
    cwd: row.cwd,
    env: decodeJsonObject(row.env_json),
    command_history: decodeJsonArray(row.command_history_json),
    scrollback_buffer: row.scrollback_buffer,
    scrollback_cursor: row.scrollback_cursor,
    status: row.status,
    pid: row.pid,
    exit_code: row.exit_code,
    created_at: row.created_at,
    updated_at: row.updated_at,
    last_active_at: row.last_active_at,
  };
}

function assertHasOwner(
  treeNodeId: string | null,
  kanbanIssueId: string | null
): void {
  if (treeNodeId === null && kanbanIssueId === null) {
    throw new TerminalSessionOwnershipError();
  }
}

/**
 * TerminalSessionRepo — typed repository over the `terminal_sessions` table.
 *
 * Implements the canonical {@link Repository} CRUD contract from
 * `../repositories/base` and adds one query-oriented operation:
 *
 *   - `findByProjectId` — list every project-owned session for one tree
 *     node (card-owned sessions excluded), ordered by
 *     `last_active_at DESC, id ASC`.
 *
 * ### Three-layer data architecture
 * `.vibomonitor/*` files remain the SSOT. The `terminal_sessions` table is
 * an index/cache only — the file watcher and PTY backend populate it; the
 * UI reads from it. Nothing here is authoritative; any row can be rebuilt
 * from the on-disk session directory at any time.
 *
 * ### JSON-backed columns
 * `env_json` (environment snapshot) and `command_history_json` (command
 * log) are stored as JSON TEXT in the database. The repository decodes
 * them to native `Record<string, string>` and `string[]` on every read
 * so callers never parse raw JSON.
 *
 * ### Ownership invariant
 * Every `terminal_sessions` row must have at least one non-null owner
 * (`tree_node_id` or `kanban_issue_id`). The repository enforces this
 * constraint on both `create` and `update` calls by raising
 * {@link OwnershipRuleError} before writing to SQLite — this mirrors the
 * `chk_terminal_sessions_owner` CHECK defined in the migration.
 */

import type { SqlDriver } from "../driver";
import {
  decodeJsonArray,
  decodeJsonObject,
  encodeJsonArray,
  encodeJsonObject,
} from "../repositories/_json";
import {
  appendListOptions,
  definedEntries,
  requireRow,
} from "../repositories/_shared";
import {
  EntityNotFoundError,
  OwnershipRuleError,
  type Repository,
  type RepositoryFactoryOptions,
} from "../repositories/base";
import type {
  RepositoryListOptions,
  TerminalSession,
  TerminalSessionInsertInput,
  TerminalSessionRow,
  TerminalSessionUpdateInput,
} from "../repositories/types";

// ---------------------------------------------------------------------------
// Internal encoded-patch shape
// ---------------------------------------------------------------------------

interface EncodedPatch {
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

// ---------------------------------------------------------------------------
// Public interface
// ---------------------------------------------------------------------------

/**
 * Extended CRUD contract for the `terminal_sessions` table.
 *
 * Extends {@link Repository} with one access-pattern-oriented read that
 * does not map cleanly to the generic five-op contract.
 */
export interface TerminalSessionRepo
  extends Repository<
    TerminalSession,
    string,
    TerminalSessionInsertInput,
    TerminalSessionUpdateInput
  > {
  /**
   * List every project-owned session for one tree node.
   *
   * The query intentionally excludes card-owned sessions by requiring
   * `kanban_issue_id IS NULL`. This matches the sidebar "Terminals"
   * section access pattern documented in the `terminal_sessions` schema
   * and migration 0004.
   *
   * Results are ordered by `last_active_at DESC, id ASC`.
   *
   * Supports the same pagination options as `findAll`.
   */
  findByProjectId(
    projectId: string,
    options?: RepositoryListOptions
  ): Promise<TerminalSession[]>;
}

// ---------------------------------------------------------------------------
// Factory options
// ---------------------------------------------------------------------------

/** Construction options for {@link createTerminalSessionRepo}. */
export interface CreateTerminalSessionRepoOptions
  extends RepositoryFactoryOptions {}

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------

/**
 * Create a {@link TerminalSessionRepo} backed by the supplied SQL driver.
 *
 * The returned object holds a reference to `driver` on its `driver`
 * property so callers can enlist custom statements in the same
 * transaction scope when needed.
 */
export function createTerminalSessionRepo(
  driver: SqlDriver,
  options: CreateTerminalSessionRepoOptions
): TerminalSessionRepo {
  // -------------------------------------------------------------------------
  // Internal helpers
  // -------------------------------------------------------------------------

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

  function encodeInsertRow(
    input: TerminalSessionInsertInput,
    stamp: string
  ): TerminalSessionRow {
    return {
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
  }

  function encodeUpdatePatch(patch: TerminalSessionUpdateInput): EncodedPatch {
    const encoded: EncodedPatch = {};

    if (patch.tree_node_id !== undefined) {
      encoded.tree_node_id = patch.tree_node_id;
    }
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

  function assertHasOwner(
    treeNodeId: string | null,
    kanbanIssueId: string | null
  ): void {
    if (treeNodeId === null && kanbanIssueId === null) {
      throw new OwnershipRuleError(
        "terminal_sessions",
        "terminal_sessions rows require at least one owner: tree_node_id or kanban_issue_id."
      );
    }
  }

  async function fetchById(id: string): Promise<TerminalSession | undefined> {
    const row = await driver.get<TerminalSessionRow>(
      `SELECT * FROM terminal_sessions WHERE id = ?`,
      [id]
    );
    return row ? decodeRow(row) : undefined;
  }

  // -------------------------------------------------------------------------
  // Repository methods
  // -------------------------------------------------------------------------

  async function findById(id: string): Promise<TerminalSession | undefined> {
    return fetchById(id);
  }

  async function findAll(
    listOptions?: RepositoryListOptions
  ): Promise<TerminalSession[]> {
    const rows = await driver.all<TerminalSessionRow>(
      appendListOptions(
        `SELECT * FROM terminal_sessions ORDER BY last_active_at DESC, id ASC`,
        listOptions
      )
    );
    return rows.map(decodeRow);
  }

  async function findByProjectId(
    projectId: string,
    listOptions?: RepositoryListOptions
  ): Promise<TerminalSession[]> {
    const rows = await driver.all<TerminalSessionRow>(
      appendListOptions(
        `SELECT * FROM terminal_sessions WHERE tree_node_id = ? AND kanban_issue_id IS NULL ORDER BY last_active_at DESC, id ASC`,
        listOptions
      ),
      [projectId]
    );
    return rows.map(decodeRow);
  }

  async function create(
    input: TerminalSessionInsertInput
  ): Promise<TerminalSession> {
    assertHasOwner(input.tree_node_id ?? null, input.kanban_issue_id ?? null);

    const stamp = options.now();
    const row = encodeInsertRow(input, stamp);

    await driver.run(
      `INSERT INTO terminal_sessions
         (id, tree_node_id, kanban_issue_id, title, shell, cwd,
          env_json, command_history_json, scrollback_buffer,
          scrollback_cursor, status, pid, exit_code,
          created_at, updated_at, last_active_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
      await fetchById(row.id),
      `Inserted terminal_sessions row "${row.id}" was not found on readback.`
    );
  }

  async function update(
    id: string,
    patch: TerminalSessionUpdateInput
  ): Promise<TerminalSession | undefined> {
    const encodedPatch = encodeUpdatePatch(patch);
    const inputEntries = definedEntries(encodedPatch);
    if (inputEntries.length === 0) {
      return fetchById(id);
    }

    if (
      patch.tree_node_id !== undefined ||
      patch.kanban_issue_id !== undefined
    ) {
      const existing = await fetchById(id);
      if (existing === undefined) {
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
    const params: unknown[] = entries.map(([, value]) => value);
    params.push(id);

    await driver.run(
      `UPDATE terminal_sessions SET ${assignments.join(", ")} WHERE id = ?`,
      params
    );

    return fetchById(id);
  }

  async function remove(id: string): Promise<boolean> {
    const result = await driver.run(
      `DELETE FROM terminal_sessions WHERE id = ?`,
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
  };
}

// ---------------------------------------------------------------------------
// Re-export error types for callers that need them
// ---------------------------------------------------------------------------
export { EntityNotFoundError, OwnershipRuleError };

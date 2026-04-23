/**
 * Base repository infrastructure.
 *
 * Every concrete repository in `packages/db` works on a different
 * SQLite table with its own column names, JSON-backed decoding rules,
 * and timestamp discipline. To keep call sites honest — and to let
 * upper layers (sync engine, UI hooks, API routes) reason about the
 * data layer through a single contract — this module defines the
 * shared building blocks:
 *
 *   1. A minimal canonical CRUD interface (`Repository<T, ...>`) with
 *      the five operations every table supports: `findById`, `findAll`,
 *      `create`, `update`, `delete`.
 *   2. A small error hierarchy (`RepositoryError` and friends) so
 *      callers can discriminate between expected failure modes
 *      (missing row, constraint violation, ownership rule) without
 *      string-matching on driver messages.
 *   3. Helper re-exports for the clock and list-option types that every
 *      repository already consumes, so downstream code can import them
 *      from a single `./base` entry point.
 *
 * Concrete repositories may extend this interface with table-specific
 * methods (e.g. `listChildren`, `listByTreeNode`, `upsert`). They
 * SHOULD, however, keep the five canonical operations present so that
 * generic code — for instance, a 3-way merge engine iterating over
 * heterogeneous entities — can treat them uniformly.
 */

import type { SqlDriver } from "../driver";
import type { RepositoryClock, RepositoryListOptions } from "./types";

export type { RepositoryClock, RepositoryListOptions } from "./types";

/**
 * Canonical CRUD contract shared by every repository in the data
 * layer.
 *
 * @typeParam TEntity - Decoded row shape returned to callers. JSON-
 *                      backed columns are already decoded here.
 * @typeParam TId - Primary-key type. Most tables use `string`; the
 *                  parameter exists for tables that key on composite
 *                  or numeric ids in the future.
 * @typeParam TCreateInput - Insert payload shape. Usually a
 *                           table-specific `*InsertInput` interface.
 * @typeParam TUpdateInput - Patch payload shape. Usually a
 *                           table-specific `*UpdateInput` interface.
 */
export interface Repository<
  TEntity,
  TId = string,
  TCreateInput = Partial<TEntity>,
  TUpdateInput = Partial<TEntity>
> {
  /**
   * The SQL driver instance shared by every call on this repository.
   *
   * Exposed so that callers can enlist custom statements in the same
   * transaction scope, and so that tests can assert on driver identity.
   */
  readonly driver: SqlDriver;

  /**
   * Fetch one entity by primary key.
   *
   * Returns `undefined` when no row matches; concrete repositories MUST
   * NOT throw for a simple miss. Callers that want an
   * `EntityNotFoundError` should wrap via `requireEntity()` below.
   */
  findById(id: TId): Promise<TEntity | undefined>;

  /**
   * Return every row, subject to optional pagination.
   *
   * Ordering is repository-specific (most tables sort by a natural
   * key such as `path`, `position`, or `updated_at`). Concrete
   * implementations document their order in their own JSDoc.
   */
  findAll(options?: RepositoryListOptions): Promise<TEntity[]>;

  /**
   * Insert a new row and return the decoded result.
   *
   * Concrete implementations are free to stamp default timestamps
   * through their injected clock. They MUST throw a
   * {@link RepositoryError} subclass on constraint failure.
   */
  create(input: TCreateInput): Promise<TEntity>;

  /**
   * Apply a partial patch and return the updated entity.
   *
   * Returns `undefined` when no row matches the supplied id. A
   * no-op patch (every field `undefined`) is treated as a read.
   */
  update(id: TId, patch: TUpdateInput): Promise<TEntity | undefined>;

  /**
   * Remove one row.
   *
   * Returns `true` when a row was deleted, `false` when the id did not
   * exist. Concrete repositories SHOULD avoid cascading deletes unless
   * the backing migration declares them explicitly.
   */
  delete(id: TId): Promise<boolean>;
}

/**
 * Common construction options accepted by every repository factory.
 *
 * Repositories receive their clock via dependency injection so tests
 * can pin deterministic timestamps without patching `Date`.
 */
export interface RepositoryFactoryOptions {
  /** Clock used for default timestamp fields. */
  now: RepositoryClock;
}

/**
 * Root error class for the repository layer.
 *
 * Every data-layer error raised from repository code SHOULD extend
 * this class so upper layers can `instanceof` once instead of pattern-
 * matching on driver-specific message strings.
 */
export class RepositoryError extends Error {
  constructor(message: string, cause?: unknown) {
    super(message, cause !== undefined ? { cause } : undefined);
    this.name = "RepositoryError";
  }
}

/**
 * Raised when a lookup for a specific id fails and the caller has
 * asked for a definite result (via `requireEntity()` or equivalent
 * table-specific helpers).
 *
 * Plain `findById()` calls MUST continue to return `undefined` for
 * misses; this error is opt-in.
 */
export class EntityNotFoundError extends RepositoryError {
  /** Logical table/entity name, e.g. `"tree_nodes"`. */
  readonly entity: string;
  /** Id that was looked up and did not resolve. */
  readonly id: unknown;

  constructor(entity: string, id: unknown, cause?: unknown) {
    super(`${entity} row "${String(id)}" was not found.`, cause);
    this.name = "EntityNotFoundError";
    this.entity = entity;
    this.id = id;
  }
}

/**
 * Raised when a write violates a schema- or repository-enforced
 * invariant (unique key, non-null column, foreign-key reference,
 * JSON decode rule).
 */
export class RepositoryConstraintError extends RepositoryError {
  /** Logical table/entity name that rejected the write. */
  readonly entity: string;
  /** Short constraint identifier, e.g. `"unique_key"`, `"not_null"`. */
  readonly constraint: string;

  constructor(
    entity: string,
    constraint: string,
    message?: string,
    cause?: unknown
  ) {
    super(
      message ?? `${entity} write violated constraint "${constraint}".`,
      cause
    );
    this.name = "RepositoryConstraintError";
    this.entity = entity;
    this.constraint = constraint;
  }
}

/**
 * Raised when a repository invariant about row ownership is violated.
 *
 * Today this covers `terminal_sessions` rows that would be written
 * without either `tree_node_id` or `kanban_issue_id`. It is exposed
 * here so future multi-owner tables can reuse the same error shape.
 */
export class OwnershipRuleError extends RepositoryError {
  /** Logical table/entity name that enforced the ownership rule. */
  readonly entity: string;

  constructor(entity: string, message: string, cause?: unknown) {
    super(message, cause);
    this.name = "OwnershipRuleError";
    this.entity = entity;
  }
}

/**
 * Narrow `T | undefined` to `T`, throwing {@link EntityNotFoundError}
 * when the value is missing.
 *
 * Concrete repositories already have `requireRow()` in `_shared.ts`
 * for post-insert readbacks; this helper is the public-facing
 * equivalent for caller code that wants a structured error rather
 * than a raw `Error`.
 */
export function requireEntity<T>(
  value: T | undefined,
  entity: string,
  id: unknown
): T {
  if (value === undefined) {
    throw new EntityNotFoundError(entity, id);
  }
  return value;
}

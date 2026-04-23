/**
 * Shared declarative SQLite DDL primitives.
 *
 * Every per-table schema module (`tree_nodes.ts`, `kanban_issues.ts`, ...)
 * describes its table with the types in this file and then reuses the
 * generators below to emit `CREATE TABLE`, `CREATE INDEX`, and their
 * symmetric drops. Keeping the generators in one place means:
 *
 *   - every table renders identical, reviewable DDL;
 *   - a future change to the DDL style (e.g. `STRICT` tables, explicit
 *     `WITHOUT ROWID`) happens in exactly one place;
 *   - tooling that wants to introspect the schema (diagnostics dumps,
 *     docs generators, drift checks against the migrations directory)
 *     has a single registry to consume.
 *
 * The migration files themselves keep their inline SQL on purpose —
 * once a migration has shipped we never edit it. The helpers here are
 * for fresh, forward-looking DDL and for cross-checking that the
 * declarative description still matches what the migration actually
 * emitted.
 */

/** SQLite storage types used across the schema. Keep the enum narrow. */
export type SqliteColumnType = "TEXT" | "INTEGER" | "REAL" | "BLOB";

/** Referential-action keyword accepted on an `ON DELETE` / `ON UPDATE` clause. */
export type SqliteReferentialAction =
  | "CASCADE"
  | "SET NULL"
  | "SET DEFAULT"
  | "RESTRICT"
  | "NO ACTION";

/**
 * Typed description of a single column.
 *
 * `primaryKey` implies `NOT NULL` semantics on `TEXT` columns in
 * SQLite, and we also emit an explicit `NOT NULL` when the column is
 * declared with `notNull: true` — we keep both fields independent so
 * the generator can be reused on non-primary-key columns without
 * branching.
 */
export interface SqliteColumnDefinition {
  /** Column name. */
  readonly name: string;
  /** SQLite storage class (affinity keyword). */
  readonly type: SqliteColumnType;
  /** Whether the column disallows `NULL` values. */
  readonly notNull: boolean;
  /** Whether the column participates in a single-column primary key. */
  readonly primaryKey?: boolean;
  /** Optional literal default fragment (inserted verbatim after `DEFAULT`). */
  readonly defaultExpression?: string;
}

/**
 * Typed description of a self- or cross-table foreign key.
 *
 * `onDelete` defaults to SQLite's implicit `NO ACTION`; callers should
 * pass the desired policy (e.g. `CASCADE`) explicitly to keep the DDL
 * self-documenting.
 */
export interface SqliteForeignKey {
  /** Local columns that participate in the FK. */
  readonly columns: readonly string[];
  /** Referenced table + columns. */
  readonly references: {
    readonly table: string;
    readonly columns: readonly string[];
  };
  /** Referential action triggered when a referenced row is deleted. */
  readonly onDelete?: SqliteReferentialAction;
  /** Referential action triggered when a referenced row is updated. */
  readonly onUpdate?: SqliteReferentialAction;
}

/** Typed description of a secondary index on a table. */
export interface SqliteIndexDefinition {
  /** Index name. Must be unique across the entire database. */
  readonly name: string;
  /** Table the index is attached to. */
  readonly table: string;
  /** Columns — evaluated in order. */
  readonly columns: readonly string[];
  /** Whether this is a `UNIQUE` index. Defaults to `false`. */
  readonly unique?: boolean;
}

/**
 * Typed description of a table-level `CHECK` constraint.
 *
 * Column-level `CHECK` constraints are deliberately omitted from this
 * helper: SQLite accepts them inline, but multi-column invariants (for
 * example "at least one of these two columns is non-null") need the
 * table-level form, so the generator renders them as a named clause
 * after the last foreign key.
 */
export interface SqliteCheckConstraint {
  /** Constraint name. Must be unique within the owning table. */
  readonly name: string;
  /** Boolean SQL expression emitted verbatim inside `CHECK (...)`. */
  readonly expression: string;
}

/**
 * Typed description of a named table-level `UNIQUE` constraint.
 *
 * A `UNIQUE` constraint on a single column can be expressed inline on
 * the column itself, but multi-column uniqueness (for example the
 * `(entity_type, entity_id)` tuple on `sync_state`) needs the
 * table-level form so it can carry a stable, addressable name. The
 * generator emits `CONSTRAINT <name> UNIQUE (<col1>, <col2>, ...)` in
 * the same clause band as foreign keys and checks.
 */
export interface SqliteUniqueConstraint {
  /** Constraint name. Must be unique within the owning table. */
  readonly name: string;
  /** Columns that participate in the uniqueness tuple. */
  readonly columns: readonly string[];
}

/** Typed description of a table and all of its declarative pieces. */
export interface SqliteTableDefinition {
  /** Table name. */
  readonly name: string;
  /** Ordered column list (positional with the emitted DDL). */
  readonly columns: readonly SqliteColumnDefinition[];
  /** Zero or more foreign keys. */
  readonly foreignKeys: readonly SqliteForeignKey[];
  /** Zero or more table-level `CHECK` constraints. */
  readonly checks?: readonly SqliteCheckConstraint[];
  /** Zero or more table-level `UNIQUE` constraints. */
  readonly uniqueConstraints?: readonly SqliteUniqueConstraint[];
  /** Secondary indexes. `CREATE INDEX` statements are emitted separately. */
  readonly indexes: readonly SqliteIndexDefinition[];
}

/** Options shared by every DDL generator in this module. */
export interface DdlOptions {
  /** Emit `IF NOT EXISTS` (for creates) or `IF EXISTS` (for drops). */
  readonly ifNotExists?: boolean;
}

function renderColumn(column: SqliteColumnDefinition): string {
  const parts: string[] = [column.name, column.type];
  if (column.notNull) parts.push("NOT NULL");
  if (column.primaryKey) parts.push("PRIMARY KEY");
  if (column.defaultExpression) parts.push(`DEFAULT ${column.defaultExpression}`);
  return parts.join(" ");
}

function renderForeignKey(fk: SqliteForeignKey): string {
  const local = fk.columns.join(", ");
  const remote = fk.references.columns.join(", ");
  const parts = [
    `FOREIGN KEY (${local})`,
    `REFERENCES ${fk.references.table} (${remote})`,
  ];
  if (fk.onDelete) parts.push(`ON DELETE ${fk.onDelete}`);
  if (fk.onUpdate) parts.push(`ON UPDATE ${fk.onUpdate}`);
  return parts.join(" ");
}

function renderCheckConstraint(check: SqliteCheckConstraint): string {
  return `CONSTRAINT ${check.name} CHECK (${check.expression})`;
}

function renderUniqueConstraint(unique: SqliteUniqueConstraint): string {
  return `CONSTRAINT ${unique.name} UNIQUE (${unique.columns.join(", ")})`;
}

/**
 * Render the `CREATE TABLE` statement for a table definition.
 *
 * Output is a single SQL string terminated with `;`. Whitespace is
 * kept readable: one column (or foreign key) per line, indented two
 * spaces.
 */
export function createTableSql(
  table: SqliteTableDefinition,
  options: DdlOptions = {}
): string {
  const header = options.ifNotExists
    ? `CREATE TABLE IF NOT EXISTS ${table.name}`
    : `CREATE TABLE ${table.name}`;

  const clauses: string[] = table.columns.map(renderColumn);
  for (const unique of table.uniqueConstraints ?? []) {
    clauses.push(renderUniqueConstraint(unique));
  }
  for (const check of table.checks ?? []) {
    clauses.push(renderCheckConstraint(check));
  }
  for (const fk of table.foreignKeys) {
    clauses.push(renderForeignKey(fk));
  }

  const body = clauses.map((clause) => `  ${clause}`).join(",\n");
  return `${header} (\n${body}\n);`;
}

/** Render the `DROP TABLE` statement for the given table name. */
export function dropTableSql(
  tableName: string,
  options: { ifExists?: boolean } = {}
): string {
  return options.ifExists
    ? `DROP TABLE IF EXISTS ${tableName};`
    : `DROP TABLE ${tableName};`;
}

/** Render the `CREATE INDEX` statement for one index definition. */
export function createIndexSql(
  index: SqliteIndexDefinition,
  options: DdlOptions = {}
): string {
  const unique = index.unique ? "UNIQUE " : "";
  const prefix = options.ifNotExists
    ? `CREATE ${unique}INDEX IF NOT EXISTS`
    : `CREATE ${unique}INDEX`;
  const columns = index.columns.join(", ");
  return `${prefix} ${index.name} ON ${index.table} (${columns});`;
}

/** Render the `DROP INDEX` statement for the given index name. */
export function dropIndexSql(
  indexName: string,
  options: { ifExists?: boolean } = {}
): string {
  return options.ifExists
    ? `DROP INDEX IF EXISTS ${indexName};`
    : `DROP INDEX ${indexName};`;
}

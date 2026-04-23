/**
 * Test-only executor for repository smoke tests.
 *
 * The real package targets SQLite through production adapters, but the
 * repository smoke suite needs a dependency-free driver that still
 * exercises the exact SQL the repositories emit. This file implements
 * a deliberately narrow in-memory `SqlDriver`: it parses the built-in
 * migration DDL well enough to create table metadata, and it supports
 * only the CRUD statement families used by the repository layer and
 * the migration runner.
 */

import type { SqlDriver, SqlRunResult } from "../driver";

type SqlValue = string | number | bigint | null;
type SqlRow = Record<string, SqlValue>;

interface TableDefinition {
  name: string;
  columns: string[];
  primaryKey?: string;
  uniqueConstraints: string[][];
  rows: SqlRow[];
}

type Condition =
  | { kind: "eq"; column: string; value: SqlValue }
  | { kind: "isNull"; column: string }
  | { kind: "isNotNull"; column: string }
  | { kind: "like"; column: string; pattern: string };

interface OrderClause {
  column: string;
  direction: "ASC" | "DESC";
}

interface ParsedInsert {
  table: string;
  columns: string[];
  values: SqlValue[];
  conflictTarget?: string[];
  conflictAssignments?: Array<{ column: string; excludedColumn: string }>;
}

interface ParsedSelect {
  columns: string[] | "*";
  table: string;
  conditions: Condition[];
  orderBy: OrderClause[];
  limit?: number;
  offset?: number;
}

interface ParsedUpdate {
  table: string;
  assignments: Array<{ column: string; value: SqlValue }>;
  conditions: Condition[];
}

interface ParsedDelete {
  table: string;
  conditions: Condition[];
}

export function createSqliteFakeDriver(): SqlDriver {
  const tables = new Map<string, TableDefinition>();

  return {
    async exec(sql: string): Promise<void> {
      for (const statement of splitStatements(sql)) {
        executeDefinitionStatement(statement, tables);
      }
    },
    async run(
      sql: string,
      params: readonly unknown[] = []
    ): Promise<SqlRunResult> {
      const statement = normalizeSql(sql);
      if (/^INSERT\s+INTO\b/i.test(statement)) {
        return executeInsert(statement, params, tables);
      }
      if (/^UPDATE\b/i.test(statement)) {
        return executeUpdate(statement, params, tables);
      }
      if (/^DELETE\s+FROM\b/i.test(statement)) {
        return executeDelete(statement, params, tables);
      }
      throw new Error(`Unsupported fake-driver run() SQL: ${statement}`);
    },
    async all<T = Record<string, unknown>>(
      sql: string,
      params: readonly unknown[] = []
    ): Promise<T[]> {
      const parsed = parseSelect(normalizeSql(sql), params);
      const table = getTable(tables, parsed.table);
      const filtered = table.rows
        .filter((row) => matchesConditions(row, parsed.conditions))
        .sort((left, right) => compareRows(left, right, parsed.orderBy));
      const offset = parsed.offset ?? 0;
      const limited =
        parsed.limit === undefined
          ? filtered.slice(offset)
          : filtered.slice(offset, offset + parsed.limit);
      return limited.map((row) => projectRow(row, parsed.columns)) as T[];
    },
    async get<T = Record<string, unknown>>(
      sql: string,
      params: readonly unknown[] = []
    ): Promise<T | undefined> {
      const rows = await this.all<T>(sql, params);
      return rows[0];
    },
    async transaction<T>(fn: () => Promise<T>): Promise<T> {
      const snapshot = cloneTables(tables);
      try {
        return await fn();
      } catch (error) {
        tables.clear();
        for (const [name, table] of snapshot) {
          tables.set(name, table);
        }
        throw error;
      }
    },
  };
}

function executeDefinitionStatement(
  statement: string,
  tables: Map<string, TableDefinition>
): void {
  if (!statement || statement.startsWith("--")) {
    return;
  }
  if (/^CREATE\s+TABLE\b/i.test(statement)) {
    createTable(statement, tables);
    return;
  }
  if (/^CREATE\s+(?:UNIQUE\s+)?INDEX\b/i.test(statement)) {
    // The fake driver does not enforce indexes; it only needs to
    // accept the DDL so migrations that create them complete cleanly.
    // Both `CREATE INDEX` and `CREATE UNIQUE INDEX` parse to the same
    // no-op here.
    return;
  }
  if (/^DROP\s+TABLE\b/i.test(statement)) {
    dropTable(statement, tables);
    return;
  }
  if (/^DROP\s+INDEX\b/i.test(statement)) {
    return;
  }
  if (/^(BEGIN|COMMIT|ROLLBACK)\b/i.test(statement)) {
    return;
  }
  throw new Error(`Unsupported fake-driver exec() SQL: ${statement}`);
}

function createTable(
  statement: string,
  tables: Map<string, TableDefinition>
): void {
  const match = statement.match(
    /^CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*\(([\s\S]+)\)$/i
  );
  if (!match) {
    throw new Error(`Could not parse CREATE TABLE statement: ${statement}`);
  }

  const [, tableName, body] = match;
  if (tables.has(tableName)) {
    return;
  }

  const columns: string[] = [];
  const uniqueConstraints: string[][] = [];
  let primaryKey: string | undefined;

  for (const clause of splitTopLevelCommaList(body)) {
    const trimmed = clause.trim();
    if (!trimmed) continue;

    if (/^(FOREIGN\s+KEY)\b/i.test(trimmed)) {
      continue;
    }

    const uniqueMatch = trimmed.match(/UNIQUE\s*\(([^)]+)\)/i);
    if (/^CONSTRAINT\b/i.test(trimmed) || /^UNIQUE\b/i.test(trimmed)) {
      if (uniqueMatch) {
        uniqueConstraints.push(parseIdentifierList(uniqueMatch[1]));
      }
      continue;
    }

    const columnMatch = trimmed.match(/^([A-Za-z_][A-Za-z0-9_]*)\b/);
    if (!columnMatch) {
      throw new Error(`Could not parse column definition: ${trimmed}`);
    }

    const column = columnMatch[1];
    columns.push(column);
    if (/\bPRIMARY\s+KEY\b/i.test(trimmed)) {
      primaryKey = column;
    }
  }

  if (primaryKey) {
    uniqueConstraints.unshift([primaryKey]);
  }

  tables.set(tableName, {
    name: tableName,
    columns,
    primaryKey,
    uniqueConstraints,
    rows: [],
  });
}

function dropTable(
  statement: string,
  tables: Map<string, TableDefinition>
): void {
  const match = statement.match(
    /^DROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?([A-Za-z_][A-Za-z0-9_]*)$/i
  );
  if (!match) {
    throw new Error(`Could not parse DROP TABLE statement: ${statement}`);
  }
  tables.delete(match[1]);
}

function executeInsert(
  statement: string,
  params: readonly unknown[],
  tables: Map<string, TableDefinition>
): SqlRunResult {
  const parsed = parseInsert(statement, params);
  const table = getTable(tables, parsed.table);
  const nextRow = createEmptyRow(table);

  parsed.columns.forEach((column, index) => {
    nextRow[column] = parsed.values[index] ?? null;
  });

  const targetConflict = parsed.conflictTarget
    ? findConflictRow(table, parsed.conflictTarget, nextRow)
    : undefined;

  if (targetConflict && parsed.conflictAssignments) {
    for (const assignment of parsed.conflictAssignments) {
      targetConflict[assignment.column] = nextRow[assignment.excludedColumn] ?? null;
    }
    return {
      changes: 1,
      lastInsertRowid: coerceLastInsertRowid(table, targetConflict),
    };
  }

  const otherConflict = findAnyConflict(table, nextRow);
  if (otherConflict) {
    throw new Error(
      `UNIQUE constraint failed on ${table.name}(${otherConflict.join(", ")})`
    );
  }

  table.rows.push(nextRow);
  return {
    changes: 1,
    lastInsertRowid: coerceLastInsertRowid(table, nextRow),
  };
}

function executeUpdate(
  statement: string,
  params: readonly unknown[],
  tables: Map<string, TableDefinition>
): SqlRunResult {
  const parsed = parseUpdate(statement, params);
  const table = getTable(tables, parsed.table);
  let changes = 0;

  for (const row of table.rows) {
    if (!matchesConditions(row, parsed.conditions)) {
      continue;
    }
    for (const assignment of parsed.assignments) {
      row[assignment.column] = assignment.value;
    }
    changes += 1;
  }

  return { changes };
}

function executeDelete(
  statement: string,
  params: readonly unknown[],
  tables: Map<string, TableDefinition>
): SqlRunResult {
  const parsed = parseDelete(statement, params);
  const table = getTable(tables, parsed.table);
  const kept: SqlRow[] = [];
  let changes = 0;

  for (const row of table.rows) {
    if (matchesConditions(row, parsed.conditions)) {
      changes += 1;
      continue;
    }
    kept.push(row);
  }

  table.rows = kept;
  return { changes };
}

function parseInsert(
  statement: string,
  params: readonly unknown[]
): ParsedInsert {
  const match = statement.match(
    /^INSERT\s+INTO\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]+)\)\s*VALUES\s*\(([^)]+)\)(?:\s*ON\s+CONFLICT\s*\(([^)]+)\)\s*DO\s+UPDATE\s+SET\s+([\s\S]+))?$/i
  );
  if (!match) {
    throw new Error(`Could not parse INSERT statement: ${statement}`);
  }

  const [, table, columnList, valueList, conflictTarget, conflictSet] = match;
  const columns = parseIdentifierList(columnList);
  const valueTokens = splitTopLevelCommaList(valueList);
  if (valueTokens.length !== columns.length || params.length !== columns.length) {
    throw new Error(`INSERT parameter count mismatch: ${statement}`);
  }

  const values = params.map(toSqlValue);
  const parsed: ParsedInsert = { table, columns, values };

  if (conflictTarget && conflictSet) {
    parsed.conflictTarget = parseIdentifierList(conflictTarget);
    parsed.conflictAssignments = splitTopLevelCommaList(conflictSet).map(
      (entry) => {
        const assignmentMatch = entry.match(
          /^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*excluded\.([A-Za-z_][A-Za-z0-9_]*)$/i
        );
        if (!assignmentMatch) {
          throw new Error(`Could not parse ON CONFLICT assignment: ${entry}`);
        }
        return {
          column: assignmentMatch[1],
          excludedColumn: assignmentMatch[2],
        };
      }
    );
  }

  return parsed;
}

function parseUpdate(
  statement: string,
  params: readonly unknown[]
): ParsedUpdate {
  const match = statement.match(
    /^UPDATE\s+([A-Za-z_][A-Za-z0-9_]*)\s+SET\s+([\s\S]+?)\s+WHERE\s+([\s\S]+)$/i
  );
  if (!match) {
    throw new Error(`Could not parse UPDATE statement: ${statement}`);
  }

  const [, table, setClause, whereClause] = match;
  const assignmentTokens = splitTopLevelCommaList(setClause);
  const assignments: Array<{ column: string; value: SqlValue }> = [];

  let paramIndex = 0;
  for (const token of assignmentTokens) {
    const assignmentMatch = token.match(
      /^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*\?$/i
    );
    if (!assignmentMatch) {
      throw new Error(`Could not parse UPDATE assignment: ${token}`);
    }
    assignments.push({
      column: assignmentMatch[1],
      value: toSqlValue(params[paramIndex]),
    });
    paramIndex += 1;
  }

  const { conditions, nextParamIndex } = parseConditions(
    whereClause,
    params,
    paramIndex
  );
  if (nextParamIndex !== params.length) {
    throw new Error(`UPDATE parameter count mismatch: ${statement}`);
  }

  return { table, assignments, conditions };
}

function parseDelete(
  statement: string,
  params: readonly unknown[]
): ParsedDelete {
  const match = statement.match(
    /^DELETE\s+FROM\s+([A-Za-z_][A-Za-z0-9_]*)\s+WHERE\s+([\s\S]+)$/i
  );
  if (!match) {
    throw new Error(`Could not parse DELETE statement: ${statement}`);
  }

  const [, table, whereClause] = match;
  const { conditions, nextParamIndex } = parseConditions(whereClause, params, 0);
  if (nextParamIndex !== params.length) {
    throw new Error(`DELETE parameter count mismatch: ${statement}`);
  }

  return { table, conditions };
}

function parseSelect(
  statement: string,
  params: readonly unknown[]
): ParsedSelect {
  const match = statement.match(
    /^SELECT\s+(.+?)\s+FROM\s+([A-Za-z_][A-Za-z0-9_]*)(?:\s+WHERE\s+(.+?))?(?:\s+ORDER\s+BY\s+(.+?))?(?:\s+LIMIT\s+(-?\d+)(?:\s+OFFSET\s+(\d+))?)?$/i
  );
  if (!match) {
    throw new Error(`Could not parse SELECT statement: ${statement}`);
  }

  const [, columnList, table, whereClause, orderClause, limitRaw, offsetRaw] =
    match;
  const { conditions, nextParamIndex } = parseConditions(
    whereClause,
    params,
    0
  );
  if (nextParamIndex !== params.length) {
    throw new Error(`SELECT parameter count mismatch: ${statement}`);
  }

  return {
    columns: columnList.trim() === "*" ? "*" : parseIdentifierList(columnList),
    table,
    conditions,
    orderBy: orderClause ? parseOrderClause(orderClause) : [],
    limit: limitRaw === undefined ? undefined : Number(limitRaw),
    offset: offsetRaw === undefined ? undefined : Number(offsetRaw),
  };
}

function parseConditions(
  clause: string | undefined,
  params: readonly unknown[],
  startIndex: number
): { conditions: Condition[]; nextParamIndex: number } {
  if (!clause) {
    return { conditions: [], nextParamIndex: startIndex };
  }

  const conditions: Condition[] = [];
  let paramIndex = startIndex;

  for (const token of clause.split(/\s+AND\s+/i)) {
    const trimmed = token.trim();
    let match = trimmed.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*\?$/i);
    if (match) {
      conditions.push({
        kind: "eq",
        column: match[1],
        value: toSqlValue(params[paramIndex]),
      });
      paramIndex += 1;
      continue;
    }

    match = trimmed.match(/^([A-Za-z_][A-Za-z0-9_]*)\s+IS\s+NULL$/i);
    if (match) {
      conditions.push({ kind: "isNull", column: match[1] });
      continue;
    }

    match = trimmed.match(/^([A-Za-z_][A-Za-z0-9_]*)\s+IS\s+NOT\s+NULL$/i);
    if (match) {
      conditions.push({ kind: "isNotNull", column: match[1] });
      continue;
    }

    match = trimmed.match(/^([A-Za-z_][A-Za-z0-9_]*)\s+LIKE\s+\?$/i);
    if (match) {
      const value = params[paramIndex];
      if (typeof value !== "string") {
        throw new Error(`LIKE parameters must be strings; received ${String(value)}.`);
      }
      conditions.push({
        kind: "like",
        column: match[1],
        pattern: value,
      });
      paramIndex += 1;
      continue;
    }

    throw new Error(`Could not parse WHERE condition: ${trimmed}`);
  }

  return { conditions, nextParamIndex: paramIndex };
}

function parseOrderClause(clause: string): OrderClause[] {
  return splitTopLevelCommaList(clause).map((entry) => {
    const match = entry.match(
      /^([A-Za-z_][A-Za-z0-9_]*)(?:\s+(ASC|DESC))?$/i
    );
    if (!match) {
      throw new Error(`Could not parse ORDER BY entry: ${entry}`);
    }
    return {
      column: match[1],
      direction: (match[2]?.toUpperCase() as "ASC" | "DESC" | undefined) ?? "ASC",
    };
  });
}

function matchesConditions(row: SqlRow, conditions: readonly Condition[]): boolean {
  return conditions.every((condition) => {
    const value = row[condition.column] ?? null;
    switch (condition.kind) {
      case "eq":
        return areSqlValuesEqual(value, condition.value);
      case "isNull":
        return value === null;
      case "isNotNull":
        return value !== null;
      case "like":
        return typeof value === "string" && likeToRegExp(condition.pattern).test(value);
    }
  });
}

function compareRows(
  left: SqlRow,
  right: SqlRow,
  orderBy: readonly OrderClause[]
): number {
  for (const clause of orderBy) {
    const comparison = compareSqlValues(
      left[clause.column] ?? null,
      right[clause.column] ?? null
    );
    if (comparison !== 0) {
      return clause.direction === "DESC" ? -comparison : comparison;
    }
  }
  return 0;
}

function projectRow(
  row: SqlRow,
  columns: string[] | "*"
): Record<string, unknown> {
  if (columns === "*") {
    return { ...row };
  }

  const projected: Record<string, unknown> = {};
  for (const column of columns) {
    projected[column] = row[column] ?? null;
  }
  return projected;
}

function createEmptyRow(table: TableDefinition): SqlRow {
  const row: SqlRow = {};
  for (const column of table.columns) {
    row[column] = null;
  }
  return row;
}

function findConflictRow(
  table: TableDefinition,
  columns: readonly string[],
  candidate: SqlRow
): SqlRow | undefined {
  return table.rows.find((row) =>
    columns.every((column) =>
      areSqlValuesEqual(row[column] ?? null, candidate[column] ?? null)
    )
  );
}

function findAnyConflict(
  table: TableDefinition,
  candidate: SqlRow
): string[] | undefined {
  for (const constraint of table.uniqueConstraints) {
    const conflict = findConflictRow(table, constraint, candidate);
    if (conflict) {
      return constraint;
    }
  }
  return undefined;
}

function getTable(
  tables: Map<string, TableDefinition>,
  name: string
): TableDefinition {
  const table = tables.get(name);
  if (!table) {
    throw new Error(`Table "${name}" does not exist in the fake driver.`);
  }
  return table;
}

function cloneTables(
  source: Map<string, TableDefinition>
): Map<string, TableDefinition> {
  const snapshot = new Map<string, TableDefinition>();
  for (const [name, table] of source) {
    snapshot.set(name, {
      name,
      columns: [...table.columns],
      primaryKey: table.primaryKey,
      uniqueConstraints: table.uniqueConstraints.map((constraint) => [
        ...constraint,
      ]),
      rows: table.rows.map((row) => ({ ...row })),
    });
  }
  return snapshot;
}

function parseIdentifierList(source: string): string[] {
  return source
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function splitStatements(source: string): string[] {
  const statements: string[] = [];
  let current = "";
  let inQuote = false;

  for (const char of source) {
    if (char === "'") {
      inQuote = !inQuote;
    }
    if (char === ";" && !inQuote) {
      const trimmed = current.trim();
      if (trimmed) statements.push(trimmed);
      current = "";
      continue;
    }
    current += char;
  }

  const trimmed = current.trim();
  if (trimmed) statements.push(trimmed);
  return statements;
}

function splitTopLevelCommaList(source: string): string[] {
  const items: string[] = [];
  let current = "";
  let depth = 0;
  let inQuote = false;

  for (const char of source) {
    if (char === "'") {
      inQuote = !inQuote;
    }
    if (!inQuote) {
      if (char === "(") depth += 1;
      if (char === ")") depth -= 1;
      if (char === "," && depth === 0) {
        items.push(current.trim());
        current = "";
        continue;
      }
    }
    current += char;
  }

  const trimmed = current.trim();
  if (trimmed) items.push(trimmed);
  return items;
}

function normalizeSql(source: string): string {
  return source.replace(/\s+/g, " ").trim();
}

function toSqlValue(value: unknown): SqlValue {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "bigint"
  ) {
    return value;
  }
  if (value === undefined) {
    return null;
  }
  throw new Error(`Unsupported fake-driver SQL value: ${String(value)}`);
}

function areSqlValuesEqual(left: SqlValue, right: SqlValue): boolean {
  return left === right;
}

function compareSqlValues(left: SqlValue, right: SqlValue): number {
  if (left === right) return 0;
  if (left === null) return -1;
  if (right === null) return 1;
  if (typeof left === "number" && typeof right === "number") {
    return left - right;
  }
  if (typeof left === "bigint" && typeof right === "bigint") {
    return left < right ? -1 : 1;
  }
  return String(left).localeCompare(String(right));
}

function likeToRegExp(pattern: string): RegExp {
  let regex = "^";
  for (const char of pattern) {
    if (char === "%") {
      regex += ".*";
    } else if (char === "_") {
      regex += ".";
    } else {
      regex += escapeForRegExp(char);
    }
  }
  regex += "$";
  return new RegExp(regex);
}

function escapeForRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function coerceLastInsertRowid(
  table: TableDefinition,
  row: SqlRow
): number | bigint | undefined {
  if (!table.primaryKey) {
    return undefined;
  }
  const value = row[table.primaryKey];
  return typeof value === "number" || typeof value === "bigint"
    ? value
    : undefined;
}

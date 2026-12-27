import type { TableIndexStructure, TableTriggerDef } from './dml';
import {
  assertSafeSqlDataType,
  assertSafeSqlExpression,
  isMysqlLikeDriver,
  qualifyTable,
  quoteIdentifier,
} from './dialect';

const VALID_FK_ACTIONS = new Set([
  'NO ACTION',
  'RESTRICT',
  'CASCADE',
  'SET NULL',
  'SET DEFAULT',
]);

function assertSafeFkAction(action: string): string {
  const normalized = action.trim().toUpperCase();
  if (!VALID_FK_ACTIONS.has(normalized)) {
    throw new Error(`Invalid foreign key referential action: ${action}`);
  }
  return normalized;
}

function assertSafeCollation(collation: string): string {
  const trimmed = collation.trim();
  if (!/^[A-Za-z0-9_.\-]+$/.test(trimmed)) {
    throw new Error(`Invalid collation identifier: ${collation}`);
  }
  return trimmed;
}

export interface TableForeignKeyStructure {
  name: string;
  columnNames: string[];
  foreignTableName: string;
  foreignColumnNames: string[];
  onUpdate?: string;
  onDelete?: string;
}

export interface ExistingColumnDef {
  name: string;
  type?: string;
  nullable?: boolean;
  isPrimaryKey?: boolean;
  defaultValue?: string | null;
  isUnique?: boolean;
  checkConstraint?: string;
  isAutoIncrement?: boolean;
  collation?: string;
}

export interface ExistingForeignKeyDef {
  name: string;
  columnNames?: string[];
  columns?: string[];
  foreignTableName?: string;
  foreignTable?: string;
  foreignColumnNames?: string[];
  foreignColumns?: string[];
  onDelete?: string;
  onUpdate?: string;
}

export interface AddForeignKeyParams {
  tableName: string;
  schemaName?: string;
  driver?: string;
  constraintName?: string;
  columns: string[];
  foreignTable: string;
  foreignColumns: string[];
  onDelete?: string;
  onUpdate?: string;
  existingColumns?: ExistingColumnDef[];
  originalDdl?: string;
  existingIndexes?: TableIndexStructure[];
  existingTriggers?: TableTriggerDef[];
}

export interface DropForeignKeyParams {
  tableName: string;
  schemaName?: string;
  driver?: string;
  constraintName: string;
  existingColumns?: ExistingColumnDef[];
  remainingForeignKeys?: ExistingForeignKeyDef[];
  originalDdl?: string;
  existingIndexes?: TableIndexStructure[];
  existingTriggers?: TableTriggerDef[];
}

export function findMatchingParen(sql: string, openIndex: number): number {
  if (openIndex < 0) return -1;
  let depth = 0;
  let quote: string | null = null;
  for (let i = openIndex; i < sql.length; i++) {
    const ch = sql[i];
    if (quote) {
      if (ch === quote) {
        if (sql[i + 1] === quote) {
          i++;
        } else {
          quote = null;
        }
      }
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
      continue;
    }
    if (ch === '[') {
      quote = ']';
      continue;
    }
    if (ch === '(') depth++;
    else if (ch === ')') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function splitTopLevelDefinitions(body: string): string[] {
  const defs: string[] = [];
  let current = '';
  let depth = 0;
  let quote: string | null = null;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (quote) {
      current += ch;
      if (ch === quote) {
        if (body[i + 1] === quote) {
          current += body[i + 1];
          i++;
        } else {
          quote = null;
        }
      }
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === '[') {
      quote = ']';
      current += ch;
      continue;
    }
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ',' && depth === 0) {
      defs.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  if (current.trim()) defs.push(current.trim());
  return defs;
}

function stripConstraintPrefix(definition: string): string {
  const trimmed = definition.trim();
  const match = trimmed.match(
    /^CONSTRAINT\s+("(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\]|\S+)\s+/i
  );
  return match ? trimmed.slice(match[0].length) : trimmed;
}

function isForeignKeyDefinition(definition: string): boolean {
  return /^FOREIGN\s+KEY\b/i.test(stripConstraintPrefix(definition));
}

function ensureSemicolon(sql: string): string {
  const trimmed = sql.trim();
  return trimmed.endsWith(';') ? trimmed : `${trimmed};`;
}

function renameCreatedTable(ddl: string, newTableName: string, driver?: string): string {
  const quotedNew = quoteIdentifier(newTableName, driver);
  const pattern =
    /^(\s*CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?)(?:"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\]|[^\s(]+)/i;
  if (!pattern.test(ddl)) return ddl;
  return ddl.replace(pattern, (_m, prefix: string) => `${prefix}${quotedNew}`);
}

function appendTableDefinition(ddl: string, clause: string): string {
  if (!clause.trim()) return ddl;
  const open = ddl.indexOf('(');
  const close = findMatchingParen(ddl, open);
  if (open < 0 || close < 0) return ddl;
  const before = ddl.slice(0, close).replace(/[\s,]+$/, '');
  return `${before},\n  ${clause}\n${ddl.slice(close)}`;
}

function removeForeignKeyDefinitions(ddl: string): string {
  const open = ddl.indexOf('(');
  const close = findMatchingParen(ddl, open);
  if (open < 0 || close < 0) return ddl;
  const defs = splitTopLevelDefinitions(ddl.slice(open + 1, close)).filter(
    (def) => !isForeignKeyDefinition(def)
  );
  return `${ddl.slice(0, open + 1)}\n  ${defs.join(',\n  ')}\n${ddl.slice(close)}`;
}

export function buildSqliteRebuildScript(params: {
  tableName: string;
  driver?: string;
  createTableSql: string;
  columns: ExistingColumnDef[];
  indexes?: TableIndexStructure[];
  triggers?: TableTriggerDef[];
}): string {
  const { tableName, driver, createTableSql, columns, indexes, triggers } = params;
  const quotedTemp = quoteIdentifier(`${tableName}_datacore_rebuild`, driver);
  const quotedOrig = quoteIdentifier(tableName, driver);
  const colNames = columns.map((c) => quoteIdentifier(c.name, driver)).join(', ');

  const steps: string[] = [
    'PRAGMA foreign_keys = OFF;',
    'BEGIN TRANSACTION;',
    ensureSemicolon(createTableSql.trim()),
    `INSERT INTO ${quotedTemp} (${colNames}) SELECT ${colNames} FROM ${quotedOrig};`,
    `DROP TABLE ${quotedOrig};`,
    `ALTER TABLE ${quotedTemp} RENAME TO ${quotedOrig};`,
  ];

  for (const index of indexes || []) {
    if (!index.sql || index.name.startsWith('sqlite_autoindex_')) continue;
    steps.push(ensureSemicolon(index.sql));
  }
  for (const trigger of triggers || []) {
    if (!trigger.sql) continue;
    steps.push(ensureSemicolon(trigger.sql));
  }

  steps.push('COMMIT;', 'PRAGMA foreign_keys = ON;');
  return steps.join('\n');
}

export function buildSqliteCreateTableFromColumns(params: {
  tempTableName: string;
  driver?: string;
  columns: ExistingColumnDef[];
  extraClauses?: string[];
}): string {
  const { tempTableName, driver, columns, extraClauses = [] } = params;
  const quotedTemp = quoteIdentifier(tempTableName, driver);
  const pkCols = columns.filter((c) => c.isPrimaryKey);
  const colDefs = columns.map((col) => {
    const safeType = col.type ? assertSafeSqlDataType(col.type) : 'TEXT';
    let def = `${quoteIdentifier(col.name, driver)} ${safeType}`;
    if (pkCols.length === 1 && col.isPrimaryKey) {
      def += ' PRIMARY KEY';
      if (col.isAutoIncrement) {
        def += ' AUTOINCREMENT';
      }
    }
    if (col.isUnique && !col.isPrimaryKey) {
      def += ' UNIQUE';
    }
    if (col.nullable === false && !col.isPrimaryKey) {
      def += ' NOT NULL';
    }
    if (col.defaultValue !== undefined && col.defaultValue !== null && col.defaultValue !== '') {
      def += ` DEFAULT ${assertSafeSqlExpression(col.defaultValue, 'defaultValue')}`;
    }
    if (col.checkConstraint) {
      def += ` CHECK (${assertSafeSqlExpression(col.checkConstraint, 'checkConstraint')})`;
    }
    if (col.collation) {
      def += ` COLLATE ${assertSafeCollation(col.collation)}`;
    }
    return def;
  });

  if (pkCols.length > 1) {
    colDefs.push(
      `PRIMARY KEY (${pkCols.map((c) => quoteIdentifier(c.name, driver)).join(', ')})`
    );
  }
  const allDefs = [...colDefs, ...extraClauses];
  return `CREATE TABLE ${quotedTemp} (\n  ${allDefs.join(',\n  ')}\n)`;
}

export interface TableConstraintStructure {
  name: string;
  type: 'CHECK' | 'UNIQUE' | 'PRIMARY KEY';
  definition?: string;
  columns?: string[];
}

export interface AddConstraintParams {
  tableName: string;
  schemaName?: string;
  driver?: string;
  name: string;
  type: 'CHECK' | 'UNIQUE' | 'PRIMARY KEY';
  expression?: string;
  columns?: string[];
  existingColumns?: ExistingColumnDef[];
  existingIndexes?: TableIndexStructure[];
  existingTriggers?: TableTriggerDef[];
}

export interface DropConstraintParams {
  tableName: string;
  schemaName?: string;
  driver?: string;
  name: string;
  type?: 'CHECK' | 'UNIQUE' | 'PRIMARY KEY';
  existingColumns?: ExistingColumnDef[];
  existingIndexes?: TableIndexStructure[];
  existingTriggers?: TableTriggerDef[];
}

/**
 * Builds an ALTER TABLE ADD CONSTRAINT FOREIGN KEY statement (or table-rebuild migration for SQLite).
 */
export function buildAddForeignKeySql(params: AddForeignKeyParams): string {
  const {
    tableName,
    schemaName,
    driver,
    constraintName,
    columns,
    foreignTable,
    foreignColumns,
    onDelete,
    onUpdate,
    existingColumns,
  } = params;

  const d = (driver || '').toLowerCase();
  const isSqlite = d.includes('sqlite');

  if (isSqlite) {
    if (!existingColumns || existingColumns.length === 0) {
      throw new Error(
        'SQLite does not support ALTER TABLE ADD CONSTRAINT FOREIGN KEY. Table rebuild requires existing column definitions.'
      );
    }

    const tempTable = `${tableName}_datacore_rebuild`;
    const quotedForeign = quoteIdentifier(foreignTable, driver);

    const fkName = constraintName || `fk_${tableName}_${columns.join('_')}`;
    const quotedFkName = quoteIdentifier(fkName, driver);
    const cols = columns.map((c) => quoteIdentifier(c, driver)).join(', ');
    const foreignCols = foreignColumns.map((c) => quoteIdentifier(c, driver)).join(', ');

    let fkClause = `CONSTRAINT ${quotedFkName} FOREIGN KEY (${cols}) REFERENCES ${quotedForeign} (${foreignCols})`;
    if (onDelete && onDelete.trim().toUpperCase() !== 'NO ACTION') {
      fkClause += ` ON DELETE ${assertSafeFkAction(onDelete)}`;
    }
    if (onUpdate && onUpdate.trim().toUpperCase() !== 'NO ACTION') {
      fkClause += ` ON UPDATE ${assertSafeFkAction(onUpdate)}`;
    }

    let createTableSql: string;
    if (params.originalDdl && params.originalDdl.trim()) {
      createTableSql = appendTableDefinition(
        renameCreatedTable(params.originalDdl, tempTable, driver),
        fkClause
      );
    } else {
      createTableSql = buildSqliteCreateTableFromColumns({
        tempTableName: tempTable,
        driver,
        columns: existingColumns,
        extraClauses: [fkClause],
      });
    }

    return buildSqliteRebuildScript({
      tableName,
      driver,
      createTableSql,
      columns: existingColumns,
      indexes: params.existingIndexes,
      triggers: params.existingTriggers,
    });
  }

  const fullTable = qualifyTable(tableName, schemaName, driver);
  const fullForeignTable = qualifyTable(foreignTable, schemaName, driver);
  const cols = columns.map((c) => quoteIdentifier(c, driver)).join(', ');
  const foreignCols = foreignColumns.map((c) => quoteIdentifier(c, driver)).join(', ');

  const fkName = constraintName || `fk_${tableName}_${columns.join('_')}`;
  const quotedFkName = quoteIdentifier(fkName, driver);

  let sql = `ALTER TABLE ${fullTable} ADD CONSTRAINT ${quotedFkName} FOREIGN KEY (${cols}) REFERENCES ${fullForeignTable} (${foreignCols})`;
  if (onDelete && onDelete.trim().toUpperCase() !== 'NO ACTION') {
    sql += ` ON DELETE ${assertSafeFkAction(onDelete)}`;
  }
  if (onUpdate && onUpdate.trim().toUpperCase() !== 'NO ACTION') {
    sql += ` ON UPDATE ${assertSafeFkAction(onUpdate)}`;
  }
  return `${sql};`;
}

/**
 * Builds a statement to drop a foreign key constraint (or table-rebuild migration for SQLite).
 */
export function buildDropForeignKeySql(params: DropForeignKeyParams): string {
  const {
    tableName,
    schemaName,
    driver,
    constraintName,
    existingColumns,
    remainingForeignKeys,
    originalDdl,
  } = params;
  const d = (driver || '').toLowerCase();

  if (d.includes('sqlite')) {
    if (!existingColumns || existingColumns.length === 0) {
      throw new Error(
        'SQLite does not support ALTER TABLE DROP CONSTRAINT. Table rebuild requires existing column definitions.'
      );
    }

    const tempTable = `${tableName}_datacore_rebuild`;

    const fkClauses = (remainingForeignKeys || [])
      .filter((fk) => fk.name !== constraintName)
      .map((fk) => {
        const quotedFkName = quoteIdentifier(fk.name, driver);
        const colList = fk.columnNames || fk.columns || [];
        const foreignColList = fk.foreignColumnNames || fk.foreignColumns || [];
        const fTable = fk.foreignTableName || fk.foreignTable || '';
        const cols = colList.map((c) => quoteIdentifier(c, driver)).join(', ');
        const foreignCols = foreignColList.map((c) => quoteIdentifier(c, driver)).join(', ');
        const quotedForeign = quoteIdentifier(fTable, driver);
        let clause = `CONSTRAINT ${quotedFkName} FOREIGN KEY (${cols}) REFERENCES ${quotedForeign} (${foreignCols})`;
        if (fk.onDelete && fk.onDelete.trim().toUpperCase() !== 'NO ACTION') {
          clause += ` ON DELETE ${assertSafeFkAction(fk.onDelete)}`;
        }
        if (fk.onUpdate && fk.onUpdate.trim().toUpperCase() !== 'NO ACTION') {
          clause += ` ON UPDATE ${assertSafeFkAction(fk.onUpdate)}`;
        }
        return clause;
      });

    let createTableSql: string;
    if (originalDdl && originalDdl.trim()) {
      const renamed = renameCreatedTable(originalDdl, tempTable, driver);
      const stripped = removeForeignKeyDefinitions(renamed);
      createTableSql = appendTableDefinition(stripped, fkClauses.join(',\n  '));
    } else {
      createTableSql = buildSqliteCreateTableFromColumns({
        tempTableName: tempTable,
        driver,
        columns: existingColumns,
        extraClauses: fkClauses,
      });
    }

    return buildSqliteRebuildScript({
      tableName,
      driver,
      createTableSql,
      columns: existingColumns,
      indexes: params.existingIndexes,
      triggers: params.existingTriggers,
    });
  }

  const fullTable = qualifyTable(tableName, schemaName, driver);
  const quotedFk = quoteIdentifier(constraintName, driver);

  if (isMysqlLikeDriver(d)) {
    return `ALTER TABLE ${fullTable} DROP FOREIGN KEY ${quotedFk};`;
  }
  return `ALTER TABLE ${fullTable} DROP CONSTRAINT ${quotedFk};`;
}

/**
 * Builds an ALTER TABLE ADD CONSTRAINT (PRIMARY KEY, CHECK, or UNIQUE) statement.
 * For SQLite, performs a safe table rebuild when existingColumns are provided.
 */
export function buildAddConstraintSql(params: AddConstraintParams): string {
  const {
    tableName,
    schemaName,
    driver,
    name,
    type,
    expression,
    columns,
    existingColumns,
    existingIndexes,
    existingTriggers,
  } = params;
  const fullTable = qualifyTable(tableName, schemaName, driver);
  const quotedName = quoteIdentifier(name, driver);
  const d = (driver || '').toLowerCase();

  if (d.includes('sqlite') && existingColumns && existingColumns.length > 0) {
    const tempTableName = `${tableName}_datacore_rebuild`;
    let updatedColumns = existingColumns;
    const extraClauses: string[] = [];

    if (type === 'PRIMARY KEY') {
      const pkSet = new Set(columns || []);
      updatedColumns = existingColumns.map((col) => ({
        ...col,
        isPrimaryKey: pkSet.has(col.name),
        nullable: pkSet.has(col.name) ? false : col.nullable,
      }));
    } else if (type === 'CHECK') {
      const expr = expression
        ? assertSafeSqlExpression(expression, 'CHECK expression', driver)
        : '1=1';
      extraClauses.push(`CONSTRAINT ${quotedName} CHECK (${expr})`);
    } else if (type === 'UNIQUE') {
      const cols = (columns || []).map((c) => quoteIdentifier(c, driver)).join(', ');
      extraClauses.push(`CONSTRAINT ${quotedName} UNIQUE (${cols})`);
    }

    const createTableSql = buildSqliteCreateTableFromColumns({
      tempTableName,
      driver,
      columns: updatedColumns,
      extraClauses,
    });

    return buildSqliteRebuildScript({
      tableName,
      driver,
      createTableSql,
      columns: existingColumns,
      indexes: existingIndexes,
      triggers: existingTriggers,
    });
  }

  if (type === 'CHECK') {
    const expr = expression
      ? assertSafeSqlExpression(expression, 'CHECK expression', driver)
      : '1=1';
    return `ALTER TABLE ${fullTable} ADD CONSTRAINT ${quotedName} CHECK (${expr});`;
  }

  const cols = (columns || []).map((c) => quoteIdentifier(c, driver)).join(', ');
  if (type === 'PRIMARY KEY') {
    if (isMysqlLikeDriver(d)) {
      return `ALTER TABLE ${fullTable} ADD PRIMARY KEY (${cols});`;
    }
    return `ALTER TABLE ${fullTable} ADD CONSTRAINT ${quotedName} PRIMARY KEY (${cols});`;
  }

  return `ALTER TABLE ${fullTable} ADD CONSTRAINT ${quotedName} UNIQUE (${cols});`;
}

/**
 * Builds a statement to drop a constraint (PRIMARY KEY, CHECK, or UNIQUE).
 */
export function buildDropConstraintSql(params: DropConstraintParams): string {
  const {
    tableName,
    schemaName,
    driver,
    name,
    type,
    existingColumns,
    existingIndexes,
    existingTriggers,
  } = params;
  const fullTable = qualifyTable(tableName, schemaName, driver);
  const quotedName = quoteIdentifier(name, driver);
  const d = (driver || '').toLowerCase();

  if (d.includes('sqlite') && existingColumns && existingColumns.length > 0 && type === 'PRIMARY KEY') {
    const tempTableName = `${tableName}_datacore_rebuild`;
    const updatedColumns = existingColumns.map((col) => ({
      ...col,
      isPrimaryKey: false,
      isAutoIncrement: false,
    }));
    const createTableSql = buildSqliteCreateTableFromColumns({
      tempTableName,
      driver,
      columns: updatedColumns,
    });
    return buildSqliteRebuildScript({
      tableName,
      driver,
      createTableSql,
      columns: existingColumns,
      indexes: existingIndexes,
      triggers: existingTriggers,
    });
  }

  if (isMysqlLikeDriver(d)) {
    if (type === 'PRIMARY KEY') {
      return `ALTER TABLE ${fullTable} DROP PRIMARY KEY;`;
    }
    if (type === 'CHECK') {
      return `ALTER TABLE ${fullTable} DROP CHECK ${quotedName};`;
    }
    return `ALTER TABLE ${fullTable} DROP INDEX ${quotedName};`;
  }

  return `ALTER TABLE ${fullTable} DROP CONSTRAINT ${quotedName};`;
}


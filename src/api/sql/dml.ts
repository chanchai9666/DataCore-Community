import type { DatabaseDriver, ColumnMeta, CellValue } from '../../types/db';
import { extractCellValue } from '../../components/grid/gridUtils';
import {
  assertSafeSqlDataType,
  assertSafeSqlExpression,
  findPrimaryKeyIndexes,
  formatSqlLiteral,
  isMysqlLikeDriver,
  isNonComparableFallbackType,
  qualifyTable,
  quoteIdentifier,
} from './dialect';

export interface NewTableColumnConfig {
  name: string;
  dataType: string;
  isPrimaryKey: boolean;
  nullable: boolean;
  defaultValue?: string;
  autoIncrement?: boolean;
}

export interface TableIndexConfig {
  id?: string;
  name: string;
  columns: string[];
  isUnique: boolean;
}

export interface TableIndexStructure {
  name: string;
  columns: string[];
  isUnique: boolean;
  isPrimary?: boolean;
  indexType?: string;
  sql?: string;
}

export interface TableTriggerDef {
  name: string;
  sql: string;
}

export interface CreateTableConfig {
  tableName: string;
  schemaName?: string;
  driver?: string;
  columns: NewTableColumnConfig[];
  indexes?: TableIndexConfig[];
  engine?: string;
}

export interface CreateIndexParams {
  tableName: string;
  schemaName?: string;
  driver?: string;
  indexName: string;
  columns: string[];
  isUnique?: boolean;
}

export interface DropIndexParams {
  tableName?: string;
  schemaName?: string;
  driver?: string;
  indexName: string;
}

export interface BuildUpdateOptions {
  driver: DatabaseDriver;
  tableName: string;
  schemaName?: string;
  columns: ColumnMeta[];
  row: CellValue[];
  colIndex?: number;
  newValue?: unknown;
  updates?: Array<{ colIndex: number; newValue: unknown }>;
  originalValues?: Record<string, unknown> | CellValue[];
}

export interface BuildDeleteOptions {
  driver: DatabaseDriver;
  tableName: string;
  schemaName?: string;
  columns: ColumnMeta[];
  row: CellValue[];
}

export interface BuildInsertOptions {
  driver: DatabaseDriver;
  tableName: string;
  schemaName?: string;
  columns: ColumnMeta[];
  values: Record<string, unknown>;
  returning?: boolean;
}


export function buildWhereClause(
  columns: ColumnMeta[],
  row: CellValue[],
  driver: DatabaseDriver
): string {
  const pkIndexes = findPrimaryKeyIndexes(columns);
  if (pkIndexes.length > 0) {
    const pkConditions: string[] = [];
    for (const pkIdx of pkIndexes) {
      const pkCol = columns[pkIdx];
      const rawPk = extractCellValue(row[pkIdx]).rawValue;
      if (rawPk !== null && rawPk !== undefined) {
        pkConditions.push(
          `${quoteIdentifier(pkCol.name, driver)} = ${formatSqlLiteral(
            rawPk,
            driver,
            pkCol.data_type
          )}`
        );
      }
    }
    // If all composite PK columns have valid values, use composite PK WHERE
    if (pkConditions.length === pkIndexes.length) {
      return pkConditions.join(' AND ');
    }
  }

  // Fallback: Composite WHERE with comparable columns (or all columns if none are comparable)
  const comparableEntries = columns
    .map((col, idx) => ({ col, idx }))
    .filter(({ col }) => !isNonComparableFallbackType(col.data_type, driver));
  const targetEntries =
    comparableEntries.length > 0
      ? comparableEntries
      : columns.map((col, idx) => ({ col, idx }));

  const conditions: string[] = [];
  for (const { col, idx } of targetEntries) {
    const raw = extractCellValue(row[idx]).rawValue;
    const colName = quoteIdentifier(col.name, driver);
    if (raw === null || raw === undefined) {
      conditions.push(`${colName} IS NULL`);
    } else {
      conditions.push(`${colName} = ${formatSqlLiteral(raw, driver, col.data_type)}`);
    }
  }

  if (conditions.length === 0) {
    throw new Error('Cannot identify target row: no columns or primary key available');
  }

  return conditions.join(' AND ');
}

/**
 * Builds a DROP TABLE statement according to database driver.
 */
export function buildDropTableSql(
  tableName: string,
  schemaName?: string,
  driver?: string,
  cascade?: boolean
): string {
  const fullTable = qualifyTable(tableName, schemaName, driver);
  const cascadePart =
    cascade && (!driver || driver.toLowerCase().includes('postgres')) ? ' CASCADE' : '';
  return `DROP TABLE ${fullTable}${cascadePart};`;
}

export interface TruncateTableOptions {
  tableName: string;
  schemaName?: string;
  driver?: string;
  method?: 'truncate' | 'delete';
  restartIdentity?: boolean;
  cascade?: boolean;
  disableFkChecks?: boolean;
}

export interface TruncateTablePlan {
  statements: string[];
  cleanupStatements: string[];
  ignoreErrorsForStatements?: number[];
  previewSql: string;
}

/**
 * Builds driver-specific SQL statements to truncate or clear all rows from a table.
 */
export function buildTruncateTablePlan(options: TruncateTableOptions): TruncateTablePlan {
  const {
    tableName,
    schemaName,
    driver,
    method = 'truncate',
    restartIdentity = false,
    cascade = false,
    disableFkChecks = false,
  } = options;

  const d = (driver || '').toLowerCase();
  const isSqlite = d.includes('sqlite');
  const isMysql = isMysqlLikeDriver(d);
  const isMssql = d === 'mssql' || d === 'sqlserver';
  const isDuckdb = d.includes('duckdb');
  const isPostgres = !driver || (!isSqlite && !isMysql && !isMssql && !isDuckdb);

  const fullTable = qualifyTable(tableName, schemaName, driver);
  const escapedSingle = tableName.replace(/'/g, "''");

  const statements: string[] = [];
  const cleanupStatements: string[] = [];
  const ignoreErrorsForStatements: number[] = [];

  if (isSqlite) {
    if (disableFkChecks) {
      statements.push('PRAGMA foreign_keys = OFF;');
      cleanupStatements.push('PRAGMA foreign_keys = ON;');
    }
    statements.push(`DELETE FROM ${fullTable};`);
    if (restartIdentity) {
      ignoreErrorsForStatements.push(statements.length);
      statements.push(`DELETE FROM "sqlite_sequence" WHERE "name" = '${escapedSingle}';`);
    }
  } else if (isMysql) {
    if (disableFkChecks) {
      statements.push('SET FOREIGN_KEY_CHECKS = 0;');
      cleanupStatements.push('SET FOREIGN_KEY_CHECKS = 1;');
    }
    if (method === 'delete') {
      statements.push(`DELETE FROM ${fullTable};`);
      if (restartIdentity) {
        statements.push(`ALTER TABLE ${fullTable} AUTO_INCREMENT = 1;`);
      }
    } else {
      statements.push(`TRUNCATE TABLE ${fullTable};`);
    }
  } else if (isMssql) {
    if (method === 'delete') {
      statements.push(`DELETE FROM ${fullTable};`);
      if (restartIdentity) {
        const qualifiedForCheckident = schemaName?.trim()
          ? `${schemaName.trim().replace(/'/g, "''")}.${escapedSingle}`
          : escapedSingle;
        statements.push(`DBCC CHECKIDENT ('${qualifiedForCheckident}', RESEED, 0);`);
      }
    } else {
      statements.push(`TRUNCATE TABLE ${fullTable};`);
    }
  } else if (isDuckdb) {
    if (method === 'delete') {
      statements.push(`DELETE FROM ${fullTable};`);
    } else {
      statements.push(`TRUNCATE TABLE ${fullTable};`);
    }
  } else if (isPostgres) {
    if (method === 'delete') {
      statements.push(`DELETE FROM ${fullTable};`);
    } else {
      const identityPart = restartIdentity ? ' RESTART IDENTITY' : '';
      const cascadePart = cascade ? ' CASCADE' : '';
      statements.push(`TRUNCATE TABLE ${fullTable}${identityPart}${cascadePart};`);
    }
  }

  const previewSql = [...statements, ...cleanupStatements].join('\n');
  return {
    statements,
    cleanupStatements,
    ignoreErrorsForStatements,
    previewSql,
  };
}

/**
 * Builds an ALTER TABLE ... RENAME TO statement according to database driver.
 */
export function buildRenameTableSql(
  oldTableName: string,
  newTableName: string,
  schemaName?: string,
  driver?: string
): string {
  const fullOldTable = qualifyTable(oldTableName.trim(), schemaName, driver);
  const quotedNewTable = quoteIdentifier(newTableName.trim(), driver);
  return `ALTER TABLE ${fullOldTable} RENAME TO ${quotedNewTable};`;
}

export type TableMaintenanceOp = 'analyze' | 'check' | 'optimize' | 'reindex';

/**
 * Builds table maintenance SQL statement (Analyze, Check, Optimize, Reindex/Repair)
 * adapted per database engine.
 */
export function buildTableMaintenanceSql(
  operation: TableMaintenanceOp,
  tableName: string,
  schemaName?: string,
  driver?: string
): string {
  const normDriver = driver?.toLowerCase() || 'postgres';
  const isPostgres = normDriver.includes('postgres');
  const isMysql = isMysqlLikeDriver(normDriver);

  const fullTable = qualifyTable(tableName.trim(), schemaName, driver);

  switch (operation) {
    case 'analyze':
      if (isPostgres) return `ANALYZE ${fullTable};`;
      if (isMysql) return `ANALYZE TABLE ${fullTable};`;
      return `ANALYZE ${fullTable};`;
    case 'check':
      if (isPostgres) return `SELECT count(*) AS checked_rows FROM ${fullTable};`;
      if (isMysql) return `CHECK TABLE ${fullTable};`;
      if (normDriver.includes('mssql')) {
        const mssqlTarget = schemaName
          ? `${schemaName.replace(/'/g, "''")}.${tableName.trim().replace(/'/g, "''")}`
          : tableName.trim().replace(/'/g, "''");
        return `DBCC CHECKTABLE ('${mssqlTarget}');`;
      }
      return `PRAGMA integrity_check;`;
    case 'optimize':
      if (isPostgres) return `VACUUM (ANALYZE) ${fullTable};`;
      if (isMysql) return `OPTIMIZE TABLE ${fullTable};`;
      return `VACUUM;`;
    case 'reindex':
      if (isPostgres) return `REINDEX TABLE ${fullTable};`;
      if (isMysql) return `REPAIR TABLE ${fullTable};`;
      return `REINDEX ${fullTable};`;
  }
}

/**
 * Builds a CREATE INDEX statement according to database driver.
 */
export function buildCreateIndexSql(params: CreateIndexParams): string {
  const { tableName, schemaName, driver, indexName, columns, isUnique } = params;
  const cleanName = indexName.trim();
  const cleanTable = tableName.trim();

  if (!cleanName || !cleanTable || !columns || columns.length === 0) {
    return '';
  }

  const fullTable = qualifyTable(cleanTable, schemaName, driver);
  const qIndex = quoteIdentifier(cleanName, driver);
  const qCols = columns
    .map((c) => c.trim())
    .filter(Boolean)
    .map((c) => quoteIdentifier(c, driver))
    .join(', ');

  if (!qCols) return '';

  const uniquePrefix = isUnique ? 'UNIQUE ' : '';
  return `CREATE ${uniquePrefix}INDEX ${qIndex} ON ${fullTable} (${qCols});`;
}

/**
 * Builds a DROP INDEX statement according to database driver.
 */
export function buildDropIndexSql(params: DropIndexParams): string {
  const { tableName, schemaName, driver, indexName } = params;
  const cleanName = indexName.trim();
  if (!cleanName) return '';

  const isMysql = isMysqlLikeDriver(driver);
  const isPostgres = !driver || driver.toLowerCase().includes('postgres');

  if (isMysql) {
    const qIndex = quoteIdentifier(cleanName, driver);
    const qTable = qualifyTable((tableName || '').trim(), schemaName, driver);
    return `DROP INDEX ${qIndex} ON ${qTable};`;
  }

  if (isPostgres && schemaName && schemaName.trim()) {
    const qSchema = quoteIdentifier(schemaName.trim(), driver);
    const qIndex = quoteIdentifier(cleanName, driver);
    return `DROP INDEX ${qSchema}.${qIndex};`;
  }

  return `DROP INDEX ${quoteIdentifier(cleanName, driver)};`;
}

/**
 * Builds a CREATE TABLE statement according to database driver, column specifications, and indexes.
 */
export function buildCreateTableSql(config: CreateTableConfig): string {
  const { tableName, schemaName, driver, columns, indexes, engine } = config;
  const cleanTableName = tableName.trim();

  if (!cleanTableName || !columns || columns.length === 0) {
    return '';
  }

  const fullTable = qualifyTable(cleanTableName, schemaName, driver);
  const isMysql = isMysqlLikeDriver(driver);
  const isSqlite = driver?.toLowerCase() === 'sqlite';

  const pkColumns = columns.filter((c) => c.isPrimaryKey && c.name.trim());
  const hasSinglePk = pkColumns.length === 1;
  const hasCompositePk = pkColumns.length > 1;

  const columnDefs: string[] = [];

  for (const col of columns) {
    const colName = col.name.trim();
    if (!colName) continue;

    const qCol = quoteIdentifier(colName, driver);
    const colType = assertSafeSqlDataType(col.dataType);

    let def = `${qCol} ${colType}`;

    if (isSqlite && col.isPrimaryKey && hasSinglePk) {
      if (col.autoIncrement) {
        def += ' PRIMARY KEY AUTOINCREMENT';
      } else {
        def += ' PRIMARY KEY';
      }
    } else if (!isMysql && !isSqlite && col.isPrimaryKey && hasSinglePk) {
      def += ' PRIMARY KEY';
    } else {
      if (!col.nullable) {
        def += ' NOT NULL';
      }
      if (col.defaultValue && col.defaultValue.trim()) {
        const safeDefault = assertSafeSqlExpression(col.defaultValue, 'default value', driver);
        def += ` DEFAULT ${safeDefault}`;
      }
      if (isMysql && col.autoIncrement) {
        def += ' AUTO_INCREMENT';
      }
    }

    columnDefs.push(def);
  }

  if (columnDefs.length === 0) {
    return '';
  }

  // Composite Primary Key or MySQL Single PK definition
  if (hasCompositePk || (isMysql && hasSinglePk)) {
    const pkNames = pkColumns.map((c) => quoteIdentifier(c.name.trim(), driver)).join(', ');
    columnDefs.push(`PRIMARY KEY (${pkNames})`);
  }

  const formattedDefs = columnDefs.map((d) => `  ${d}`).join(',\n');
  const cleanEngine = (engine || '').trim();
  const engineClause =
    isMysql && cleanEngine && /^[A-Za-z0-9_]+$/.test(cleanEngine)
      ? ` ENGINE=${cleanEngine}`
      : '';
  const tableSql = `CREATE TABLE ${fullTable} (\n${formattedDefs}\n)${engineClause};`;

  // Append any secondary CREATE INDEX statements
  if (indexes && indexes.length > 0) {
    const indexSqls = indexes
      .filter((idx) => idx.name.trim() && idx.columns.length > 0)
      .map((idx) =>
        buildCreateIndexSql({
          tableName: cleanTableName,
          schemaName,
          driver,
          indexName: idx.name,
          columns: idx.columns,
          isUnique: idx.isUnique,
        })
      )
      .filter((s) => s.length > 0);

    if (indexSqls.length > 0) {
      return `${tableSql}\n\n${indexSqls.join('\n')}`;
    }
  }

  return tableSql;
}

/**
 * Builds an UPDATE statement for one or more edited cells in a single row.
 */
export function buildUpdateSql(options: BuildUpdateOptions): string {
  const {
    driver,
    tableName,
    schemaName,
    columns,
    row,
    colIndex,
    newValue,
    updates,
    originalValues,
  } = options;
  const cellUpdates =
    updates && updates.length > 0
      ? updates
      : colIndex !== undefined
      ? [{ colIndex, newValue }]
      : [];

  if (cellUpdates.length === 0) {
    throw new Error('No column updates provided for UPDATE statement');
  }

  const fullTable = qualifyTable(tableName, schemaName, driver);
  const assignments = cellUpdates
    .map(({ colIndex: idx, newValue: val }) => {
      const targetCol = columns[idx];
      if (!targetCol) {
        throw new Error(`Column index ${idx} out of bounds`);
      }
      const colSql = quoteIdentifier(targetCol.name, driver);
      const valSql = formatSqlLiteral(val, driver, targetCol.data_type);
      return `${colSql} = ${valSql}`;
    })
    .join(', ');

  let whereSql = buildWhereClause(columns, row, driver);
  const pkIndexes = findPrimaryKeyIndexes(columns);

  if (originalValues !== undefined) {
    const occPredicates: string[] = [];
    for (const { colIndex: idx } of cellUpdates) {
      const targetCol = columns[idx];
      if (!targetCol || pkIndexes.includes(idx)) continue;
      if (isNonComparableFallbackType(targetCol.data_type, driver)) continue;

      let hasOrig = false;
      let rawOrig: unknown;
      if (Array.isArray(originalValues)) {
        if (idx < originalValues.length) {
          hasOrig = true;
          rawOrig = extractCellValue(originalValues[idx]).rawValue;
        }
      } else if (Object.prototype.hasOwnProperty.call(originalValues, targetCol.name)) {
        hasOrig = true;
        const v = originalValues[targetCol.name];
        rawOrig =
          v && typeof v === 'object' ? extractCellValue(v as CellValue).rawValue : v;
      } else if (Object.prototype.hasOwnProperty.call(originalValues, String(idx))) {
        hasOrig = true;
        const v = originalValues[String(idx)];
        rawOrig =
          v && typeof v === 'object' ? extractCellValue(v as CellValue).rawValue : v;
      }

      if (hasOrig) {
        const colSql = quoteIdentifier(targetCol.name, driver);
        if (rawOrig === null || rawOrig === undefined) {
          occPredicates.push(`${colSql} IS NULL`);
        } else {
          occPredicates.push(`${colSql} = ${formatSqlLiteral(rawOrig, driver, targetCol.data_type)}`);
        }
      }
    }
    if (occPredicates.length > 0) {
      whereSql = `${whereSql} AND ${occPredicates.join(' AND ')}`;
    }
  }

  if (pkIndexes.length > 0) {
    return `UPDATE ${fullTable} SET ${assignments} WHERE ${whereSql};`;
  }

  // Fallback when no explicit primary key exists: guard to a single row to prevent mass modification
  const normDriver = driver?.toLowerCase();
  if (isMysqlLikeDriver(normDriver)) {
    return `UPDATE ${fullTable} SET ${assignments} WHERE ${whereSql} LIMIT 1;`;
  }
  if (normDriver === 'sqlite' || normDriver === 'duckdb') {
    return `UPDATE ${fullTable} SET ${assignments} WHERE rowid = (SELECT rowid FROM ${fullTable} WHERE ${whereSql} LIMIT 1);`;
  }
  if (normDriver === 'mssql' || normDriver === 'sqlserver') {
    return `UPDATE TOP (1) ${fullTable} SET ${assignments} WHERE ${whereSql};`;
  }
  // Postgres
  return `UPDATE ${fullTable} SET ${assignments} WHERE ctid = (SELECT ctid FROM ${fullTable} WHERE ${whereSql} LIMIT 1);`;
}

/**
 * Builds a DELETE statement for a row.
 */
export function buildDeleteSql(options: BuildDeleteOptions): string {
  const { driver, tableName, schemaName, columns, row } = options;
  const fullTable = qualifyTable(tableName, schemaName, driver);
  const whereSql = buildWhereClause(columns, row, driver);

  const pkIndexes = findPrimaryKeyIndexes(columns);
  if (pkIndexes.length > 0) {
    return `DELETE FROM ${fullTable} WHERE ${whereSql};`;
  }

  // Fallback when no explicit primary key exists: guard to a single row to prevent mass deletion
  const normDriver = driver?.toLowerCase();
  if (isMysqlLikeDriver(normDriver)) {
    return `DELETE FROM ${fullTable} WHERE ${whereSql} LIMIT 1;`;
  }
  if (normDriver === 'sqlite' || normDriver === 'duckdb') {
    return `DELETE FROM ${fullTable} WHERE rowid = (SELECT rowid FROM ${fullTable} WHERE ${whereSql} LIMIT 1);`;
  }
  if (normDriver === 'mssql' || normDriver === 'sqlserver') {
    return `DELETE TOP (1) FROM ${fullTable} WHERE ${whereSql};`;
  }
  // Postgres
  return `DELETE FROM ${fullTable} WHERE ctid = (SELECT ctid FROM ${fullTable} WHERE ${whereSql} LIMIT 1);`;
}

/**
 * Builds an INSERT statement for a new row.
 */
export function buildInsertSql(options: BuildInsertOptions): string {
  const { driver, tableName, schemaName, columns, values, returning = false } = options;
  const fullTable = qualifyTable(tableName, schemaName, driver);
  const normDriver = driver?.toLowerCase();
  const supportsReturning = returning && (normDriver === 'postgres' || normDriver === 'sqlite');
  const supportsOutput = returning && normDriver === 'mssql';

  const colNames: string[] = [];
  const colVals: string[] = [];

  columns.forEach((col) => {
    if (Object.prototype.hasOwnProperty.call(values, col.name)) {
      const val = values[col.name];
      const lowerName = col.name.toLowerCase();
      const lowerType = (col.data_type || '').toLowerCase();
      const hasAnyPkMeta = columns.some((c) => c.is_primary_key === true);
      const isAutoCol =
        col.is_primary_key === true ||
        col.is_auto_increment === true ||
        (!hasAnyPkMeta && lowerName === 'id') ||
        lowerType.includes('serial') ||
        lowerType.includes('auto_increment') ||
        lowerType.includes('identity');

      if (val === undefined || (isAutoCol && (val === '' || val === null))) {
        return;
      }
      colNames.push(quoteIdentifier(col.name, driver));
      colVals.push(formatSqlLiteral(val, driver, col.data_type));
    }
  });

  if (colNames.length === 0) {
    if (normDriver === 'postgres' || normDriver === 'sqlite') {
      return `INSERT INTO ${fullTable} DEFAULT VALUES${supportsReturning ? ' RETURNING *' : ''};`;
    }
    if (normDriver === 'mssql') {
      return `INSERT INTO ${fullTable}${supportsOutput ? ' OUTPUT INSERTED.*' : ''} DEFAULT VALUES;`;
    }
    return `INSERT INTO ${fullTable} () VALUES ();`;
  }

  if (supportsOutput) {
    return `INSERT INTO ${fullTable} (${colNames.join(', ')}) OUTPUT INSERTED.* VALUES (${colVals.join(', ')});`;
  }

  return `INSERT INTO ${fullTable} (${colNames.join(', ')}) VALUES (${colVals.join(', ')})${supportsReturning ? ' RETURNING *' : ''};`;
}

export interface ExplainOptions {
  sql: string;
  driver?: DatabaseDriver | string;
  analyze?: boolean;
  format?: 'json' | 'text';
  supportsExplainJson?: boolean;
}

/**
 * Builds an EXPLAIN statement according to database driver capabilities.
 */
export function buildExplainSql(options: ExplainOptions): string {
  const { sql, driver, analyze = false, format = 'text', supportsExplainJson = true } = options;
  const cleanSql = sql.trim().replace(/;+$/, '');
  const d = (driver || '').toLowerCase();

  if (d.includes('sqlite')) {
    return `EXPLAIN QUERY PLAN ${cleanSql};`;
  }

  if (isMysqlLikeDriver(d)) {
    const useJson = format === 'json' && supportsExplainJson;
    if (analyze) {
      if (d.includes('mariadb')) {
        return useJson
          ? `ANALYZE FORMAT=JSON ${cleanSql};`
          : `ANALYZE ${cleanSql};`;
      }
      return `EXPLAIN ANALYZE ${cleanSql};`;
    }
    if (useJson) {
      return `EXPLAIN FORMAT=JSON ${cleanSql};`;
    }
    return `EXPLAIN ${cleanSql};`;
  }

  // PostgreSQL default
  if (analyze) {
    if (format === 'json') {
      return `EXPLAIN (ANALYZE, COSTS, VERBOSE, BUFFERS, FORMAT JSON) ${cleanSql};`;
    }
    return `EXPLAIN (ANALYZE, COSTS, VERBOSE, BUFFERS) ${cleanSql};`;
  }

  if (format === 'json') {
    return `EXPLAIN (COSTS, VERBOSE, FORMAT JSON) ${cleanSql};`;
  }
  return `EXPLAIN ${cleanSql};`;
}


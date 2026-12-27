import { formatSqlLiteral, isMysqlLikeDriver, quoteIdentifier } from './sql/dialect';

export * from './sql/dialect';
export * from './sql/dml';
export * from './sql/constraints';

export interface CreateDatabaseParams {
  databaseName: string;
  driver?: string;
  ifNotExists?: boolean;
  charset?: string;
  collation?: string;
  encoding?: string;
}

export interface DropDatabaseParams {
  databaseName: string;
  driver?: string;
  ifExists?: boolean;
  force?: boolean;
}

export interface CreateSchemaParams {
  schemaName: string;
  driver?: string;
  ifNotExists?: boolean;
  authorization?: string;
}

/**
 * Sanitizes simple SQL keyword/identifier options (e.g. charset/collation) to alphanumeric and underscores.
 */
function sanitizeCharsetOrCollation(val?: string): string | null {
  const trimmed = (val || '').trim();
  if (!trimmed) return null;
  if (!/^[A-Za-z0-9_.-]+$/.test(trimmed)) return null;
  return trimmed;
}

/**
 * Builds a CREATE DATABASE statement for MySQL, MariaDB, PostgreSQL, or MSSQL.
 */
export function buildCreateDatabaseSql(params: CreateDatabaseParams): string {
  const name = params.databaseName.trim();
  const d = (params.driver || '').toLowerCase();
  const quoted = quoteIdentifier(name, params.driver);

  if (isMysqlLikeDriver(d)) {
    const parts = ['CREATE DATABASE'];
    if (params.ifNotExists) parts.push('IF NOT EXISTS');
    parts.push(quoted);
    const charset = sanitizeCharsetOrCollation(params.charset);
    const collation = sanitizeCharsetOrCollation(params.collation);
    if (charset) parts.push(`CHARACTER SET ${charset}`);
    if (collation) parts.push(`COLLATE ${collation}`);
    return `${parts.join(' ')};`;
  }

  if (d.includes('postgres')) {
    const parts = ['CREATE DATABASE', quoted];
    const encoding = sanitizeCharsetOrCollation(params.encoding);
    if (encoding) {
      parts.push(`WITH ENCODING ${formatSqlLiteral(encoding, 'postgres')}`);
    }
    return `${parts.join(' ')};`;
  }

  return `CREATE DATABASE ${quoted};`;
}

/**
 * Builds a DROP DATABASE statement for MySQL, MariaDB, PostgreSQL, or MSSQL.
 */
export function buildDropDatabaseSql(params: DropDatabaseParams): string {
  const name = params.databaseName.trim();
  const d = (params.driver || '').toLowerCase();
  const quoted = quoteIdentifier(name, params.driver);

  const parts = ['DROP DATABASE'];
  if (params.ifExists) parts.push('IF EXISTS');
  parts.push(quoted);
  if (d.includes('postgres') && params.force) {
    parts.push('WITH (FORCE)');
  }
  return `${parts.join(' ')};`;
}

/**
 * Builds a CREATE SCHEMA statement for PostgreSQL or MSSQL.
 */
export function buildCreateSchemaSql(params: CreateSchemaParams): string {
  const name = params.schemaName.trim();
  const d = (params.driver || '').toLowerCase();
  const quoted = quoteIdentifier(name, params.driver);

  if (d.includes('mssql')) {
    return `CREATE SCHEMA ${quoted};`;
  }

  const parts = ['CREATE SCHEMA'];
  if (params.ifNotExists) parts.push('IF NOT EXISTS');
  parts.push(quoted);
  const auth = (params.authorization || '').trim();
  if (auth) {
    parts.push(`AUTHORIZATION ${quoteIdentifier(auth, params.driver)}`);
  }
  return `${parts.join(' ')};`;
}

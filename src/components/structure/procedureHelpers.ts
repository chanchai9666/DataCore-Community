import {
  assertSafeSqlDataType,
  formatSqlLiteral as formatDialectSqlLiteral,
  quoteIdentifier as quoteIdent,
} from '../../api/sql/dialect';
import type { RoutineParameter, ServerCapabilities } from '../../types/db';

export function quoteQualifiedProcedureName(params: {
  procedureName: string;
  schemaName?: string;
  databaseName?: string;
  driver?: string;
}): string {
  const { procedureName, schemaName, databaseName, driver = 'postgres' } = params;
  const d = driver.toLowerCase();
  const qProc = quoteIdent(procedureName.trim(), d);
  const rawScope = schemaName?.trim() || databaseName?.trim() || '';
  if (!rawScope) return qProc;

  if ((d.includes('mssql') || d.includes('sqlserver')) && rawScope.includes('.')) {
    const dotIdx = rawScope.indexOf('.');
    const dbPart = rawScope.slice(0, dotIdx).trim();
    const schPart = rawScope.slice(dotIdx + 1).trim();
    if (dbPart && schPart) {
      return `${quoteIdent(dbPart, d)}.${quoteIdent(schPart, d)}.${qProc}`;
    }
  }
  return `${quoteIdent(rawScope, d)}.${qProc}`;
}

export function isProcedureSupportedForDriver(
  driver?: string,
  capabilities?: ServerCapabilities | null
): boolean {
  const d = (driver || '').toLowerCase();
  if (!d || d.includes('sqlite') || d.includes('duckdb')) {
    return false;
  }
  if (d.includes('mysql') || d.includes('mariadb')) {
    return capabilities ? capabilities.hasRoutinesAndTriggers : true;
  }
  if (d.includes('postgres')) {
    return capabilities ? capabilities.hasRoutinesAndTriggers && capabilities.hasPgProkind : true;
  }
  if (d.includes('mssql') || d.includes('sqlserver')) {
    return true;
  }
  return false;
}

export function buildCreateProcedureTemplate(params: {
  driver?: string;
  schemaName?: string;
  databaseName?: string;
  procedureName?: string;
}): string {
  const { driver = 'postgres', schemaName, databaseName, procedureName = 'new_procedure' } = params;
  const d = driver.toLowerCase();
  const qualified = quoteQualifiedProcedureName({
    procedureName,
    schemaName,
    databaseName,
    driver: d,
  });

  if (d.includes('mysql') || d.includes('mariadb')) {
    return [
      'DELIMITER $$',
      `CREATE PROCEDURE ${qualified}(IN p_id INT)`,
      'BEGIN',
      '  SELECT p_id AS id;',
      'END$$',
      'DELIMITER ;',
    ].join('\n');
  }

  if (d.includes('mssql') || d.includes('sqlserver')) {
    return [
      `CREATE OR ALTER PROCEDURE ${qualified}`,
      '  @p_id INT = 1',
      'AS',
      'BEGIN',
      '  SET NOCOUNT ON;',
      '  SELECT @p_id AS id;',
      'END;',
      'GO',
    ].join('\n');
  }

  return [
    `CREATE OR REPLACE PROCEDURE ${qualified}(IN p_id integer)`,
    'LANGUAGE plpgsql',
    'AS $$',
    'BEGIN',
    '  -- Procedure body',
    '  RAISE NOTICE \'p_id = %\', p_id;',
    'END;',
    '$$;',
  ].join('\n');
}

export function buildEditProcedureSql(params: {
  ddl: string;
  driver?: string;
  schemaName?: string;
  databaseName?: string;
  procedureName: string;
}): string {
  const { ddl, driver = 'postgres', schemaName, databaseName, procedureName } = params;
  const d = driver.toLowerCase();
  const trimmedDdl = ddl.trim();

  if (d.includes('postgres')) {
    if (/^\s*CREATE\s+OR\s+REPLACE\s+PROCEDURE\b/i.test(trimmedDdl)) {
      return trimmedDdl.endsWith(';') ? trimmedDdl : `${trimmedDdl};`;
    }
    const replaced = trimmedDdl.replace(
      /^\s*CREATE\s+PROCEDURE\b/i,
      'CREATE OR REPLACE PROCEDURE'
    );
    return replaced.endsWith(';') ? replaced : `${replaced};`;
  }

  if (d.includes('mssql') || d.includes('sqlserver')) {
    if (/^\s*CREATE\s+OR\s+ALTER\s+PROC(?:EDURE)?\b/i.test(trimmedDdl)) {
      return trimmedDdl;
    }
    return trimmedDdl.replace(
      /^\s*(?:CREATE|ALTER)\s+PROC(?:EDURE)?\b/i,
      'CREATE OR ALTER PROCEDURE'
    );
  }

  if (d.includes('mysql') || d.includes('mariadb')) {
    const qualified = quoteQualifiedProcedureName({
      procedureName,
      schemaName,
      databaseName,
      driver: d,
    });
    const bodyWithoutTrailingSemi = trimmedDdl.replace(/;+\s*$/, '');
    return [
      'DELIMITER $$',
      `DROP PROCEDURE IF EXISTS ${qualified}$$`,
      `${bodyWithoutTrailingSemi}$$`,
      'DELIMITER ;',
    ].join('\n');
  }

  return trimmedDdl;
}

function assertSafeIdentityArgs(raw: string): string {
  if (/[\n\r\0;'"`]|--|\/\*|\*\//.test(raw)) {
    throw new Error(`Unsafe procedure identityArgs: ${raw}`);
  }
  if (!/^[A-Za-z0-9_,\s()[\].]*$/.test(raw)) {
    throw new Error(`Invalid procedure identityArgs: ${raw}`);
  }
  return raw;
}

export function buildDropProcedureSql(params: {
  procedureName: string;
  schemaName?: string;
  databaseName?: string;
  driver?: string;
  identityArgs?: string;
  cascade?: boolean;
}): string {
  const { procedureName, schemaName, databaseName, driver = 'postgres', identityArgs, cascade } =
    params;
  const d = driver.toLowerCase();
  const qualified = quoteQualifiedProcedureName({
    procedureName,
    schemaName,
    databaseName,
    driver: d,
  });

  if (d.includes('postgres')) {
    const sig = identityArgs !== undefined ? `(${assertSafeIdentityArgs(identityArgs)})` : '';
    const cascadeStr = cascade ? ' CASCADE' : '';
    return `DROP PROCEDURE IF EXISTS ${qualified}${sig}${cascadeStr};`;
  }

  return `DROP PROCEDURE IF EXISTS ${qualified};`;
}

function formatSqlLiteral(value: string, dataType: string, driver: string, isNull: boolean): string {
  if (isNull) return 'NULL';
  const lowerType = dataType.toLowerCase();
  const trimmed = value.trim();

  if (/^(bool|boolean)\b/.test(lowerType) && /^(true|false|0|1)$/i.test(trimmed)) {
    return trimmed.toUpperCase();
  }
  return formatDialectSqlLiteral(value, driver, dataType);
}

function sanitizeVarName(rawName: string, idx: number): string {
  const cleaned = rawName.replace(/^@+/, '').replace(/[^A-Za-z0-9_]/g, '_');
  return cleaned || `p_${idx + 1}`;
}

export interface ProcedureParamInputValue {
  value: string;
  isNull: boolean;
}

export function buildExecuteProcedureSql(params: {
  procedureName: string;
  schemaName?: string;
  databaseName?: string;
  driver?: string;
  parameters: RoutineParameter[];
  values: Record<string, ProcedureParamInputValue>;
}): string {
  const { procedureName, schemaName, databaseName, driver = 'postgres', parameters, values } =
    params;
  const d = driver.toLowerCase();
  const qualified = quoteQualifiedProcedureName({
    procedureName,
    schemaName,
    databaseName,
    driver: d,
  });

  if (d.includes('mysql') || d.includes('mariadb')) {
    const preStmts: string[] = [];
    const callArgs: string[] = [];
    const outVars: Array<{ varName: string; alias: string }> = [];

    parameters.forEach((param, idx) => {
      const key = param.name || String(idx);
      const entry = values[key] ?? { value: '', isNull: true };
      const mode = param.mode.toUpperCase();
      if (mode === 'OUT' || mode === 'INOUT') {
        const varName = `@${sanitizeVarName(param.name, idx)}`;
        const initVal =
          mode === 'INOUT'
            ? formatSqlLiteral(entry.value, param.dataType, d, entry.isNull)
            : 'NULL';
        preStmts.push(`SET ${varName} = ${initVal};`);
        callArgs.push(varName);
        outVars.push({ varName, alias: sanitizeVarName(param.name, idx) });
      } else {
        callArgs.push(formatSqlLiteral(entry.value, param.dataType, d, entry.isNull));
      }
    });

    const lines = [...preStmts, `CALL ${qualified}(${callArgs.join(', ')});`];
    if (outVars.length > 0) {
      lines.push(
        `SELECT ${outVars.map((v) => `${v.varName} AS \`${v.alias}\``).join(', ')};`
      );
    }
    return lines.join('\n');
  }

  if (d.includes('mssql') || d.includes('sqlserver')) {
    const preStmts: string[] = [];
    const execArgs: string[] = [];
    const outVars: Array<{ varName: string; alias: string }> = [];

    parameters.forEach((param, idx) => {
      const key = param.name || String(idx);
      const entry = values[key] ?? { value: '', isNull: true };
      const mode = param.mode.toUpperCase();
      const paramRef = param.name ? `@${sanitizeVarName(param.name, idx)}` : '';

      if (mode === 'OUT' || mode === 'INOUT') {
        const safeAlias = sanitizeVarName(param.name, idx);
        const localVar = `@dc_out_${safeAlias}`;
        const safeType = assertSafeSqlDataType(param.dataType || 'NVARCHAR(MAX)');
        const initClause =
          !entry.isNull && entry.value !== ''
            ? ` = ${formatSqlLiteral(entry.value, param.dataType, d, false)}`
            : '';
        preStmts.push(`DECLARE ${localVar} ${safeType}${initClause};`);
        execArgs.push(paramRef ? `${paramRef} = ${localVar} OUTPUT` : `${localVar} OUTPUT`);
        outVars.push({ varName: localVar, alias: safeAlias });
      } else {
        const lit = formatSqlLiteral(entry.value, param.dataType, d, entry.isNull);
        execArgs.push(paramRef ? `${paramRef} = ${lit}` : lit);
      }
    });

    const execLine =
      execArgs.length > 0 ? `EXEC ${qualified} ${execArgs.join(', ')};` : `EXEC ${qualified};`;
    const lines = [...preStmts, execLine];
    if (outVars.length > 0) {
      lines.push(`SELECT ${outVars.map((v) => `${v.varName} AS [${v.alias}]`).join(', ')};`);
    }
    return lines.join('\n');
  }

  // PostgreSQL
  const pgArgs = parameters.map((param, idx) => {
    const key = param.name || String(idx);
    const entry = values[key] ?? { value: '', isNull: true };
    if (param.mode.toUpperCase() === 'OUT') {
      return 'NULL';
    }
    return formatSqlLiteral(entry.value, param.dataType, d, entry.isNull);
  });
  return `CALL ${qualified}(${pgArgs.join(', ')});`;
}

import { describe, it, expect } from 'vitest';
import { resolveSignatureHelp } from './signatureHelp';

describe('sqlIntelligence/signatureHelp', () => {
  it('resolves function signature and active parameter index including nested parens', () => {
    const sql1 = 'SELECT COALESCE(u.name, ';
    const help1 = resolveSignatureHelp(sql1, sql1.length, 'postgres');
    expect(help1?.fnName).toBe('COALESCE');
    expect(help1?.activeParamIndex).toBe(1);

    const sqlNested = "SELECT DATE_TRUNC('day', COALESCE(u.created_at, NOW()), ";
    const helpNested = resolveSignatureHelp(sqlNested, sqlNested.length, 'postgres');
    expect(helpNested?.fnName).toBe('DATE_TRUNC');
    expect(helpNested?.activeParamIndex).toBe(2);
  });

  it('supports dialect-specific functions and suppresses inside strings', () => {
    const duckSql = "SELECT read_parquet('data.parquet'";
    expect(resolveSignatureHelp(duckSql, duckSql.length, 'duckdb')?.fnName).toBe('read_parquet');

    const inStr = "SELECT 'COALESCE(a, b'";
    expect(resolveSignatureHelp(inStr, inStr.length, 'postgres')).toBeNull();
  });
});

import { describe, it, expect } from 'vitest';
import { buildRichSchemaCatalog } from './catalog';
import { analyzeSqlDiagnostics } from './diagnostics';

const catalog = buildRichSchemaCatalog({
  connectionId: 'conn-1',
  effectiveSchemaName: 'public',
  schemaMap: {
    users: ['id', 'email'],
    orders: ['id', 'user_id', 'total'],
  },
});

describe('sqlIntelligence/diagnostics', () => {
  it('flags unclosed string literals, unclosed block comments, and unmatched parens', () => {
    const unclosedStr = "SELECT * FROM users WHERE email = 'alice";
    expect(analyzeSqlDiagnostics(unclosedStr, catalog)).toContainEqual(
      expect.objectContaining({ severity: 'error', message: 'Unclosed string literal' })
    );

    const unclosedComment = 'SELECT * FROM users /* unclosed';
    expect(analyzeSqlDiagnostics(unclosedComment, catalog)).toContainEqual(
      expect.objectContaining({ severity: 'error', message: 'Unclosed block comment' })
    );

    const unmatchedParen = 'SELECT COUNT(* FROM users';
    expect(analyzeSqlDiagnostics(unmatchedParen, catalog)).toContainEqual(
      expect.objectContaining({ severity: 'error', message: 'Unclosed opening parenthesis' })
    );
  });

  it('warns on DELETE or UPDATE missing WHERE clause', () => {
    const delSql = 'DELETE FROM users;';
    expect(analyzeSqlDiagnostics(delSql, catalog)).toContainEqual(
      expect.objectContaining({
        severity: 'warning',
        message: 'Missing WHERE clause on UPDATE/DELETE statement',
      })
    );

    const safeUpd = "UPDATE users SET email = 'a@b.com' WHERE id = 1;";
    expect(analyzeSqlDiagnostics(safeUpd, catalog)).toEqual([]);
  });

  it('warns on unknown qualified columns and avoids false positives on unloaded tables', () => {
    const badCol = 'SELECT u.nonexistent FROM users u';
    expect(analyzeSqlDiagnostics(badCol, catalog, { defaultSchema: 'public' })).toContainEqual(
      expect.objectContaining({
        severity: 'warning',
        message: "Column 'nonexistent' not found in 'users'",
      })
    );

    const unloadedTable = 'SELECT x.anything FROM unknown_table x';
    expect(analyzeSqlDiagnostics(unloadedTable, catalog, { defaultSchema: 'public' })).toEqual([]);
  });
});

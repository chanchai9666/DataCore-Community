import { describe, it, expect } from 'vitest';
import { extractStatementAtCursor, hasClientSqlDirective, splitSqlStatements } from './sqlSplitter';

describe('splitSqlStatements', () => {
  it('splits simple multiple statements by semicolon', () => {
    const sql = 'SELECT 1; SELECT 2; SELECT 3;';
    expect(splitSqlStatements(sql)).toEqual([
      'SELECT 1',
      'SELECT 2',
      'SELECT 3',
    ]);
  });

  it('does not split on semicolon inside single-quoted strings', () => {
    const sql = "INSERT INTO logs (msg) VALUES ('hello;world'); SELECT 1;";
    expect(splitSqlStatements(sql)).toEqual([
      "INSERT INTO logs (msg) VALUES ('hello;world')",
      'SELECT 1',
    ]);
  });

  it('handles escaped quotes within strings', () => {
    const sql = "SELECT 'It''s fine; isn''t it?'; SELECT 'done';";
    expect(splitSqlStatements(sql)).toEqual([
      "SELECT 'It''s fine; isn''t it?'",
      "SELECT 'done'",
    ]);
  });

  it('does not split on semicolon inside double-quoted identifiers or literals', () => {
    const sql = 'SELECT "col;name" FROM "my;table"; SELECT 2;';
    expect(splitSqlStatements(sql)).toEqual([
      'SELECT "col;name" FROM "my;table"',
      'SELECT 2',
    ]);
  });

  it('does not split on semicolon inside backtick identifiers', () => {
    const sql = 'SELECT `col;name` FROM `my;table`; SELECT 3;';
    expect(splitSqlStatements(sql)).toEqual([
      'SELECT `col;name` FROM `my;table`',
      'SELECT 3',
    ]);
  });

  it('ignores semicolons inside single-line comments', () => {
    const sql = '-- Note: this is a test; do not delete\nSELECT * FROM users;';
    expect(splitSqlStatements(sql)).toEqual([
      '-- Note: this is a test; do not delete\nSELECT * FROM users',
    ]);
  });

  it('ignores semicolons inside block comments', () => {
    const sql = '/* Multi-line comment; with semicolons; */ SELECT * FROM orders;';
    expect(splitSqlStatements(sql)).toEqual([
      '/* Multi-line comment; with semicolons; */ SELECT * FROM orders',
    ]);
  });

  it('handles PostgreSQL dollar-quoted strings ($$ ... $$)', () => {
    const sql =
      'CREATE FUNCTION test() RETURNS void AS $$ BEGIN SELECT 1; SELECT 2; END; $$ LANGUAGE plpgsql; SELECT 3;';
    expect(splitSqlStatements(sql)).toEqual([
      'CREATE FUNCTION test() RETURNS void AS $$ BEGIN SELECT 1; SELECT 2; END; $$ LANGUAGE plpgsql',
      'SELECT 3',
    ]);
  });

  it('handles PostgreSQL dollar-quoted strings with tags ($body$ ... $body$)', () => {
    const sql =
      "CREATE FUNCTION test() RETURNS void AS $body$ BEGIN SELECT 'nested;semi'; END; $body$ LANGUAGE plpgsql; SELECT 4;";
    expect(splitSqlStatements(sql)).toEqual([
      "CREATE FUNCTION test() RETURNS void AS $body$ BEGIN SELECT 'nested;semi'; END; $body$ LANGUAGE plpgsql",
      'SELECT 4',
    ]);
  });

  it('handles multiple dollar quotes in a single query', () => {
    const sql = 'INSERT INTO docs VALUES ($$first;val$$, $tag$second;val$tag$); SELECT 1;';
    expect(splitSqlStatements(sql)).toEqual([
      'INSERT INTO docs VALUES ($$first;val$$, $tag$second;val$tag$)',
      'SELECT 1',
    ]);
  });

  it('handles backslash-escaped quotes in strings', () => {
    const sql = "SELECT 'escaped\\'quote; inside'; SELECT 2;";
    expect(splitSqlStatements(sql)).toEqual([
      "SELECT 'escaped\\'quote; inside'",
      'SELECT 2',
    ]);
  });

  it('handles nested block comments', () => {
    const sql = '/* outer /* inner; nested */ still comment; */ SELECT 1;';
    expect(splitSqlStatements(sql)).toEqual([
      '/* outer /* inner; nested */ still comment; */ SELECT 1',
    ]);
  });

  it('treats backslash as literal inside quotes for SQLite and PostgreSQL', () => {
    const sql = "INSERT INTO dirs VALUES ('C:\\'); SELECT 1;";
    expect(splitSqlStatements(sql, 'sqlite')).toEqual([
      "INSERT INTO dirs VALUES ('C:\\')",
      'SELECT 1',
    ]);
    expect(splitSqlStatements(sql, 'postgres')).toEqual([
      "INSERT INTO dirs VALUES ('C:\\')",
      'SELECT 1',
    ]);
  });

  it('treats backslash as escape inside quotes for MySQL', () => {
    const sql = "SELECT 'escaped\\'quote; inside'; SELECT 2;";
    expect(splitSqlStatements(sql, 'mysql')).toEqual([
      "SELECT 'escaped\\'quote; inside'",
      'SELECT 2',
    ]);
  });

  it('handles empty strings and trailing semicolons cleanly', () => {
    expect(splitSqlStatements('')).toEqual([]);
    expect(splitSqlStatements('   ')).toEqual([]);
    expect(splitSqlStatements(';;;')).toEqual([]);
    expect(splitSqlStatements('SELECT 1;;;')).toEqual(['SELECT 1']);
  });

  it('handles PostgreSQL E-strings, non-PG dollar signs, dialect block comments, and MSSQL GO batches (#293)', () => {
    // PostgreSQL E'...' backslash escapes
    expect(splitSqlStatements("SELECT E'it\\'s; here'; SELECT 2;", 'postgres')).toEqual([
      "SELECT E'it\\'s; here'",
      'SELECT 2',
    ]);

    // MySQL and MSSQL must NOT start dollar-quoting on $$
    expect(splitSqlStatements("SELECT 'a', $$; SELECT 2;", 'mysql')).toEqual([
      "SELECT 'a', $$",
      'SELECT 2',
    ]);
    expect(splitSqlStatements('SELECT $$ FROM t; SELECT 2;', 'mssql')).toEqual([
      'SELECT $$ FROM t',
      'SELECT 2',
    ]);

    // MySQL and SQLite do not nest /* /* */ block comments
    expect(splitSqlStatements('/* outer /* inner */ SELECT 1; SELECT 2;', 'mysql')).toEqual([
      '/* outer /* inner */ SELECT 1',
      'SELECT 2',
    ]);
    expect(splitSqlStatements('/* outer /* inner */ SELECT 1; SELECT 2;', 'sqlite')).toEqual([
      '/* outer /* inner */ SELECT 1',
      'SELECT 2',
    ]);

    // MSSQL standalone GO batch separator
    const mssqlBatch = 'CREATE VIEW v AS SELECT 1\nGO\nSELECT * FROM v\nGO 2\nSELECT 2';
    expect(splitSqlStatements(mssqlBatch, 'mssql')).toEqual([
      'CREATE VIEW v AS SELECT 1',
      'SELECT * FROM v',
      'SELECT 2',
    ]);
  });

  it('handles MySQL DELIMITER directives and CREATE PROCEDURE bodies', () => {
    const sql = [
      'DELIMITER $$',
      'CREATE PROCEDURE `shop`.`get_stats`(IN p_id INT)',
      'BEGIN',
      '  SELECT * FROM users WHERE id = p_id;',
      '  SELECT COUNT(*) FROM orders;',
      'END$$',
      'DELIMITER ;',
      'CALL `shop`.`get_stats`(1);',
    ].join('\n');

    expect(splitSqlStatements(sql, 'mysql')).toEqual([
      [
        'CREATE PROCEDURE `shop`.`get_stats`(IN p_id INT)',
        'BEGIN',
        '  SELECT * FROM users WHERE id = p_id;',
        '  SELECT COUNT(*) FROM orders;',
        'END',
      ].join('\n'),
      'CALL `shop`.`get_stats`(1)',
    ]);
  });

  it('keeps semicolon-delimited MySQL routine compound BEGIN...END blocks intact', () => {
    const sql = [
      'CREATE PROCEDURE test_proc(IN x INT)',
      'BEGIN',
      '  IF x > 0 THEN',
      "    SELECT CASE WHEN x = 1 THEN 'one' ELSE 'many' END;",
      '  END IF;',
      'END;',
      'SELECT 1;',
    ].join('\n');

    expect(splitSqlStatements(sql, 'mariadb')).toEqual([
      [
        'CREATE PROCEDURE test_proc(IN x INT)',
        'BEGIN',
        '  IF x > 0 THEN',
        "    SELECT CASE WHEN x = 1 THEN 'one' ELSE 'many' END;",
        '  END IF;',
        'END',
      ].join('\n'),
      'SELECT 1',
    ]);
  });

  it('keeps MSSQL CREATE/ALTER PROCEDURE BEGIN...END and TRY...CATCH blocks intact while still splitting BEGIN TRAN', () => {
    const mssqlProc = [
      'CREATE OR ALTER PROCEDURE dbo.sp_safe',
      'AS',
      'BEGIN',
      '  BEGIN TRY',
      '    SELECT 1;',
      '  END TRY',
      '  BEGIN CATCH',
      '    SELECT 2;',
      '  END CATCH;',
      'END;',
      'EXEC dbo.sp_safe;',
    ].join('\n');

    expect(splitSqlStatements(mssqlProc, 'mssql')).toEqual([
      [
        'CREATE OR ALTER PROCEDURE dbo.sp_safe',
        'AS',
        'BEGIN',
        '  BEGIN TRY',
        '    SELECT 1;',
        '  END TRY',
        '  BEGIN CATCH',
        '    SELECT 2;',
        '  END CATCH;',
        'END',
      ].join('\n'),
      'EXEC dbo.sp_safe',
    ]);

    expect(
      splitSqlStatements('BEGIN TRANSACTION; UPDATE t SET a = 1; COMMIT;', 'mssql')
    ).toEqual(['BEGIN TRANSACTION', 'UPDATE t SET a = 1', 'COMMIT']);
  });

  it('detects client-side DELIMITER and GO directives', () => {
    expect(hasClientSqlDirective('DELIMITER //\nCREATE PROCEDURE p() BEGIN SELECT 1; END //', 'mysql')).toBe(true);
    expect(hasClientSqlDirective('SELECT 1;', 'mysql')).toBe(false);
    expect(hasClientSqlDirective('CREATE PROCEDURE dbo.p AS SELECT 1;\nGO', 'mssql')).toBe(true);
    expect(hasClientSqlDirective('SELECT 1;', 'mssql')).toBe(false);
    expect(hasClientSqlDirective('DELIMITER //\nSELECT 1;', 'postgres')).toBe(false);
  });

  it('preserves MSSQL T-SQL batch scope for top-level DECLARE @var until GO or end of script', () => {
    const outParamExec = [
      'DECLARE @dc_out_total INT;',
      'EXEC [dbo].[sp_calc] @p_id = 1, @total = @dc_out_total OUTPUT;',
      'SELECT @dc_out_total AS [total];',
    ].join('\n');

    expect(splitSqlStatements(outParamExec, 'mssql')).toEqual([outParamExec]);

    const twoBatches = [
      'DECLARE @a INT = 1;',
      'SELECT @a;',
      'GO',
      'DECLARE @b INT = 2;',
      'SELECT @b;',
    ].join('\n');

    expect(splitSqlStatements(twoBatches, 'mssql')).toEqual([
      'DECLARE @a INT = 1;\nSELECT @a;',
      'DECLARE @b INT = 2;\nSELECT @b;',
    ]);
  });
});

describe('extractStatementAtCursor', () => {
  it('returns empty string for empty or semicolon-only SQL', () => {
    expect(extractStatementAtCursor('', 0)).toBe('');
    expect(extractStatementAtCursor('   \n  ', 3)).toBe('');
    expect(extractStatementAtCursor(';;;', 1)).toBe('');
  });

  it('extracts the statement containing the cursor across multiple statements', () => {
    const sql = 'SELECT 1;\nSELECT 2;\nSELECT 3;';
    expect(extractStatementAtCursor(sql, 0)).toBe('SELECT 1');
    expect(extractStatementAtCursor(sql, 9)).toBe('SELECT 1'); // right after first ';'
    expect(extractStatementAtCursor(sql, 10)).toBe('SELECT 2'); // start of second statement
    expect(extractStatementAtCursor(sql, 18)).toBe('SELECT 2');
    expect(extractStatementAtCursor(sql, 22)).toBe('SELECT 3');
  });

  it('respects semicolons inside quotes and comments', () => {
    const sql = "SELECT 'a;b' FROM t;\n-- comment; ignored\nSELECT 2;";
    const insideQuote = sql.indexOf('b');
    expect(extractStatementAtCursor(sql, insideQuote)).toBe("SELECT 'a;b' FROM t");

    const insideComment = sql.indexOf('ignored');
    expect(extractStatementAtCursor(sql, insideComment)).toBe('-- comment; ignored\nSELECT 2');
  });

  it('handles cursor in leading/trailing whitespace and out-of-bounds offsets', () => {
    const sql = '  SELECT 1;  SELECT 2;   ';
    expect(extractStatementAtCursor(sql, -5)).toBe('SELECT 1');
    expect(extractStatementAtCursor(sql, 0)).toBe('SELECT 1');
    expect(extractStatementAtCursor(sql, sql.length)).toBe('SELECT 2');
    expect(extractStatementAtCursor(sql, 999)).toBe('SELECT 2');
  });
});

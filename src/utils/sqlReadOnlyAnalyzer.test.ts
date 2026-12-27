import { describe, it, expect } from 'vitest';
import { isWriteQuery, tokenizeSqlForReadOnly } from '../components/editor/sqlReadOnlyAnalyzer';

describe('sqlReadOnlyAnalyzer', () => {
  describe('tokenizeSqlForReadOnly', () => {
    it('strips line comments, block comments, and string literals', () => {
      const tokens = tokenizeSqlForReadOnly(
        "-- INSERT INTO users\n/* DELETE FROM users */ SELECT 'UPDATE users' FROM users;"
      );
      expect(tokens).toHaveLength(1);
      expect(tokens[0].map((t) => t.word)).toEqual(['SELECT', 'FROM', 'USERS']);
    });

    it('handles PostgreSQL nested comments and dollar-quoted strings', () => {
      const sql = `/* outer /* inner DELETE */ outer */ SELECT $$INSERT INTO t VALUES (1)$$;`;
      const tokens = tokenizeSqlForReadOnly(sql, 'postgres');
      expect(tokens).toHaveLength(1);
      expect(tokens[0].map((t) => t.word)).toEqual(['SELECT']);
    });

    it('handles MySQL # comments and conditional comments', () => {
      const sql = `# DROP TABLE users\n/*!50000 SELECT 1 */;`;
      const tokens = tokenizeSqlForReadOnly(sql, 'mysql');
      expect(tokens).toHaveLength(1);
      expect(tokens[0].map((t) => t.word)).toEqual(['SELECT', '1']);
    });

    it('splits MSSQL batches on GO at depth 0', () => {
      const sql = `SELECT 1\nGO\nSELECT 2`;
      const tokens = tokenizeSqlForReadOnly(sql, 'mssql');
      expect(tokens).toHaveLength(2);
      expect(tokens[0].map((t) => t.word)).toEqual(['SELECT', '1']);
      expect(tokens[1].map((t) => t.word)).toEqual(['SELECT', '2']);
    });
  });

  describe('isWriteQuery', () => {
    it('allows read-only SELECT, SHOW, and plain EXPLAIN queries', () => {
      expect(isWriteQuery('')).toBe(false);
      expect(isWriteQuery('   -- comment only\n')).toBe(false);
      expect(isWriteQuery('SELECT * FROM users WHERE name = \'DELETE\';')).toBe(false);
      expect(isWriteQuery('WITH cte AS (SELECT 1) SELECT * FROM cte;')).toBe(false);
      expect(isWriteQuery('EXPLAIN SELECT * FROM users;')).toBe(false);
      expect(isWriteQuery('SELECT [INSERT] FROM [DELETE];', 'mssql')).toBe(false);
    });

    it('detects DML, DDL, and admin statements', () => {
      expect(isWriteQuery('INSERT INTO users (name) VALUES (\'a\');')).toBe(true);
      expect(isWriteQuery('UPDATE users SET name = \'b\';')).toBe(true);
      expect(isWriteQuery('DELETE FROM users;')).toBe(true);
      expect(isWriteQuery('DROP TABLE users;')).toBe(true);
      expect(isWriteQuery('PRAGMA journal_mode = WAL;', 'sqlite')).toBe(true);
      expect(isWriteQuery('VACUUM;', 'sqlite')).toBe(true);
    });

    it('detects CTE writes, SELECT INTO, EXPLAIN ANALYZE, and BEGIN READ WRITE', () => {
      expect(isWriteQuery('WITH del AS (DELETE FROM logs RETURNING id) SELECT * FROM del;')).toBe(true);
      expect(isWriteQuery('SELECT * INTO backup_users FROM users;')).toBe(true);
      expect(isWriteQuery('EXPLAIN ANALYZE SELECT * FROM users;')).toBe(true);
      expect(isWriteQuery('BEGIN READ WRITE;')).toBe(true);
      expect(isWriteQuery('BEGIN READ ONLY;')).toBe(false);
    });

    it('detects multi-statement and MSSQL GO batch writes', () => {
      expect(isWriteQuery('SELECT 1; DELETE FROM users;')).toBe(true);
      expect(isWriteQuery('SELECT 1\nGO\nTRUNCATE TABLE logs', 'mssql')).toBe(true);
    });
  });
});

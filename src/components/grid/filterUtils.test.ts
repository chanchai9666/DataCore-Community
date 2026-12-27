import { describe, it, expect } from 'vitest';
import {
  buildSqlWhereClause,
  filterInMemoryRows,
  isSafeUnquotedNumber,
} from './filterUtils';
import type { ColumnMeta, FilterCondition, CellValue } from '../../types/db';

describe('filterUtils', () => {
  describe('buildSqlWhereClause', () => {
    it('returns empty string when conditions are empty', () => {
      expect(buildSqlWhereClause([])).toBe('');
    });

    it('builds equality filter with string value', () => {
      const conditions: FilterCondition[] = [
        { id: '1', column: 'name', operator: '=', value: 'Alice' },
      ];
      expect(buildSqlWhereClause(conditions)).toBe('"name" = \'Alice\'');
    });

    it('builds equality filter with numeric value', () => {
      const conditions: FilterCondition[] = [
        { id: '1', column: 'age', operator: '>=', value: '18' },
      ];
      expect(buildSqlWhereClause(conditions)).toBe('"age" >= 18');
    });

    it('does NOT strip quotes from values with leading zeros (Issue #116)', () => {
      const conditions: FilterCondition[] = [
        { id: '1', column: 'phone', operator: '=', value: '0812345678' },
        { id: '2', column: 'zipcode', operator: '=', value: '00125' },
      ];
      expect(buildSqlWhereClause(conditions, 'AND')).toBe(
        '"phone" = \'0812345678\' AND "zipcode" = \'00125\''
      );
    });

    it('tests isSafeUnquotedNumber', () => {
      expect(isSafeUnquotedNumber('123')).toBe(true);
      expect(isSafeUnquotedNumber('-45')).toBe(true);
      expect(isSafeUnquotedNumber('0')).toBe(true);
      expect(isSafeUnquotedNumber('08123')).toBe(false);
      expect(isSafeUnquotedNumber('-0123')).toBe(false);
      expect(isSafeUnquotedNumber('abc')).toBe(false);
    });

    it('escapes single quotes in values', () => {
      const conditions: FilterCondition[] = [
        { id: '1', column: 'name', operator: '=', value: "O'Connor" },
      ];
      expect(buildSqlWhereClause(conditions)).toBe('"name" = \'O\'\'Connor\'');
    });

    it('escapes backslashes when driver is mysql', () => {
      const conditions: FilterCondition[] = [
        { id: '1', column: 'path', operator: '=', value: 'C:\\temp\\' },
      ];
      expect(buildSqlWhereClause(conditions, 'AND', 'mysql')).toBe('`path` = \'C:\\\\temp\\\\\'');
      expect(buildSqlWhereClause(conditions, 'AND', 'sqlite')).toBe('"path" = \'C:\\temp\\\'');
    });

    it('wraps LIKE and NOT LIKE values with wildcards automatically', () => {
      const conditions: FilterCondition[] = [
        { id: '1', column: 'name', operator: 'LIKE', value: 'ice' },
      ];
      expect(buildSqlWhereClause(conditions)).toBe('"name" LIKE \'%ice%\'');
    });

    it('preserves existing wildcards in LIKE', () => {
      const conditions: FilterCondition[] = [
        { id: '1', column: 'name', operator: 'LIKE', value: '%ice' },
      ];
      expect(buildSqlWhereClause(conditions)).toBe('"name" LIKE \'%ice\'');
    });

    it('always wraps LIKE %% values with % wildcards', () => {
      const conditions: FilterCondition[] = [
        { id: '1', column: 'name', operator: 'LIKE %%', value: 'coffee' },
      ];
      expect(buildSqlWhereClause(conditions)).toBe('"name" LIKE \'%coffee%\'');
    });

    it('handles IS NULL and IS NOT NULL without value', () => {
      const conditions: FilterCondition[] = [
        { id: '1', column: 'email', operator: 'IS NULL', value: '' },
        { id: '2', column: 'phone', operator: 'IS NOT NULL', value: 'ignored' },
      ];
      expect(buildSqlWhereClause(conditions, 'AND')).toBe(
        '"email" IS NULL AND "phone" IS NOT NULL'
      );
    });

    it('combines multiple conditions with OR', () => {
      const conditions: FilterCondition[] = [
        { id: '1', column: 'status', operator: '=', value: 'active' },
        { id: '2', column: 'status', operator: '=', value: 'pending' },
      ];
      expect(buildSqlWhereClause(conditions, 'OR')).toBe(
        '"status" = \'active\' OR "status" = \'pending\''
      );
    });

    it('uses backticks for MySQL driver identifier escaping', () => {
      const conditions: FilterCondition[] = [
        { id: '1', column: 'user_role', operator: '=', value: 'admin' },
      ];
      expect(buildSqlWhereClause(conditions, 'AND', 'mysql')).toBe(
        '`user_role` = \'admin\''
      );
    });
  });

  describe('filterInMemoryRows', () => {
    const columns: ColumnMeta[] = [
      { name: 'id', data_type: 'INTEGER', nullable: false },
      { name: 'name', data_type: 'TEXT', nullable: true },
      { name: 'score', data_type: 'REAL', nullable: true },
    ];

    const rows: CellValue[][] = [
      [1, 'Alice', 95.5],
      [2, 'Bob', null],
      [3, 'Charlie', 80.0],
      [4, 'David', 65.0],
    ];

    it('returns all rows when conditions are empty', () => {
      expect(filterInMemoryRows(columns, rows, [])).toHaveLength(4);
    });

    it('filters rows with equality operator', () => {
      const conditions: FilterCondition[] = [
        { id: '1', column: 'name', operator: '=', value: 'Bob' },
      ];
      const result = filterInMemoryRows(columns, rows, conditions);
      expect(result).toHaveLength(1);
      expect(result[0][1]).toBe('Bob');
    });

    it('filters rows with numeric comparison', () => {
      const conditions: FilterCondition[] = [
        { id: '1', column: 'score', operator: '>=', value: '80' },
      ];
      const result = filterInMemoryRows(columns, rows, conditions);
      expect(result).toHaveLength(2); // Alice (95.5), Charlie (80.0)
    });

    it('filters rows with LIKE (case-insensitive substring match)', () => {
      const conditions: FilterCondition[] = [
        { id: '1', column: 'name', operator: 'LIKE', value: 'li' },
      ];
      const result = filterInMemoryRows(columns, rows, conditions);
      expect(result).toHaveLength(2); // aLIce, charLIe
    });

    it('filters rows with IS NULL and IS NOT NULL', () => {
      const nullCondition: FilterCondition[] = [
        { id: '1', column: 'score', operator: 'IS NULL', value: '' },
      ];
      expect(filterInMemoryRows(columns, rows, nullCondition)).toHaveLength(1); // Bob

      const notNullCondition: FilterCondition[] = [
        { id: '1', column: 'score', operator: 'IS NOT NULL', value: '' },
      ];
      expect(filterInMemoryRows(columns, rows, notNullCondition)).toHaveLength(3);
    });

    it('evaluates OR conjunction', () => {
      const conditions: FilterCondition[] = [
        { id: '1', column: 'name', operator: '=', value: 'Alice' },
        { id: '2', column: 'name', operator: '=', value: 'David' },
      ];
      const result = filterInMemoryRows(columns, rows, conditions, 'OR');
      expect(result).toHaveLength(2);
    });

    it('supports per-row conjunction and skips disabled conditions', () => {
      const conditions: FilterCondition[] = [
        { id: '1', column: 'name', operator: '=', value: 'Alice' },
        { id: '2', column: 'name', operator: '=', value: 'Bob', enabled: false },
        { id: '3', column: 'name', operator: '=', value: 'David', conjunction: 'OR' },
      ];
      expect(buildSqlWhereClause(conditions, 'AND')).toBe('"name" = \'Alice\' OR "name" = \'David\'');
      expect(filterInMemoryRows(columns, rows, conditions, 'AND')).toHaveLength(2);
    });

    it('preserves literal "NULL" strings as non-null and compares BIGINT > 2^53-1 accurately (#293)', () => {
      const bigCols: ColumnMeta[] = [
        { name: 'id', data_type: 'BIGINT', nullable: false },
        { name: 'label', data_type: 'TEXT', nullable: true },
      ];
      const bigRows: CellValue[][] = [
        [{ Text: '9007199254740992' }, { Text: 'NULL' }],
        [{ Text: '9007199254740993' }, 'Null'],
      ];

      expect(
        filterInMemoryRows(bigCols, bigRows, [{ id: '1', column: 'label', operator: 'IS NULL', value: '' }])
      ).toHaveLength(1);
      expect(
        filterInMemoryRows(bigCols, bigRows, [{ id: '1', column: 'label', operator: '=', value: 'NULL' }])
      ).toEqual([[{ Text: '9007199254740992' }, { Text: 'NULL' }]]);
      expect(
        filterInMemoryRows(bigCols, bigRows, [{ id: '1', column: 'id', operator: '=', value: '9007199254740993' }])
      ).toEqual([[{ Text: '9007199254740993' }, 'Null']]);
      expect(
        filterInMemoryRows(bigCols, bigRows, [{ id: '1', column: 'id', operator: '>', value: '9007199254740992' }])
      ).toEqual([[{ Text: '9007199254740993' }, 'Null']]);
    });

    it('builds BETWEEN SQL and filters in-memory rows for numeric and date ranges', () => {
      const cols: ColumnMeta[] = [
        { name: 'salary', data_type: 'INT', nullable: false, is_primary_key: false, is_auto_increment: false },
        { name: 'from_date', data_type: 'DATE', nullable: false, is_primary_key: false, is_auto_increment: false },
      ];
      expect(
        buildSqlWhereClause(
          [{ id: '1', column: 'salary', operator: 'BETWEEN', value: '50000', valueTo: '80000' }],
          'AND',
          'mariadb'
        )
      ).toBe('`salary` BETWEEN 50000 AND 80000');

      expect(
        buildSqlWhereClause(
          [{ id: '2', column: 'from_date', operator: 'BETWEEN', value: '2000-01-01', valueTo: '2000-12-31' }],
          'AND',
          'postgres'
        )
      ).toBe('"from_date" BETWEEN \'2000-01-01\' AND \'2000-12-31\'');

      // Incomplete BETWEEN should be ignored
      expect(
        buildSqlWhereClause(
          [{ id: '3', column: 'salary', operator: 'BETWEEN', value: '50000', valueTo: '' }],
          'AND',
          'sqlite'
        )
      ).toBe('');

      const rows: CellValue[][] = [
        [{ Integer: 40000 }, { Text: '1999-05-01' }],
        [{ Integer: 60000 }, { Text: '2000-06-15' }],
        [{ Integer: 90000 }, { Text: '2001-01-01' }],
      ];
      expect(
        filterInMemoryRows(cols, rows, [
          { id: '1', column: 'salary', operator: 'BETWEEN', value: '50000', valueTo: '80000' },
        ])
      ).toEqual([[{ Integer: 60000 }, { Text: '2000-06-15' }]]);
    });

    it('builds IN and NOT IN SQL and filters in-memory rows', () => {
      expect(
        buildSqlWhereClause(
          [{ id: '1', column: 'emp_id', operator: 'IN', value: '101, 102, 007' }],
          'AND',
          'postgres'
        )
      ).toBe('"emp_id" IN (101, 102, \'007\')');

      expect(
        buildSqlWhereClause(
          [{ id: '2', column: 'company', operator: 'NOT IN', value: "Acme\nO'Reilly" }],
          'AND',
          'mysql'
        )
      ).toBe("`company` NOT IN ('Acme', 'O''Reilly')");

      const cols: ColumnMeta[] = [
        { name: 'id', data_type: 'INT', nullable: false },
        { name: 'name', data_type: 'TEXT', nullable: false },
      ];
      const testRows: CellValue[][] = [
        [{ Integer: 101 }, { Text: 'Alice' }],
        [{ Integer: 102 }, { Text: 'Bob' }],
        [{ Integer: 103 }, { Text: 'Charlie' }],
      ];
      expect(
        filterInMemoryRows(cols, testRows, [
          { id: '1', column: 'id', operator: 'IN', value: '101, 103' },
        ])
      ).toEqual([
        [{ Integer: 101 }, { Text: 'Alice' }],
        [{ Integer: 103 }, { Text: 'Charlie' }],
      ]);
      expect(
        filterInMemoryRows(cols, testRows, [
          { id: '2', column: 'id', operator: 'NOT IN', value: '101, 103' },
        ])
      ).toEqual([[{ Integer: 102 }, { Text: 'Bob' }]]);
    });

    it('pre-parses IN/NOT IN lists for O(R+V) filtering with BigInt and case-insensitive strings (#19c)', () => {
      const cols: ColumnMeta[] = [
        { name: 'id', data_type: 'BIGINT', nullable: false },
        { name: 'code', data_type: 'TEXT', nullable: true },
      ];
      // Verify BigInt > 2^53-1 precision and case-insensitive text matching in IN/NOT IN
      const specialRows: CellValue[][] = [
        [{ Text: '9007199254740992' }, { Text: 'Alpha' }],
        [{ Text: '9007199254740993' }, { Text: 'beta' }],
        [{ Text: '9007199254740994' }, 'Null'],
      ];
      expect(
        filterInMemoryRows(cols, specialRows, [
          { id: '1', column: 'id', operator: 'IN', value: '9007199254740993' },
        ])
      ).toEqual([[{ Text: '9007199254740993' }, { Text: 'beta' }]]);
      expect(
        filterInMemoryRows(cols, specialRows, [
          { id: '2', column: 'code', operator: 'IN', value: 'ALPHA, GAMMA' },
        ])
      ).toEqual([[{ Text: '9007199254740992' }, { Text: 'Alpha' }]]);

      // Large dataset: 10,000 rows x 2,000 IN values must complete well under 500ms
      const largeRows: CellValue[][] = Array.from({ length: 10_000 }, (_, i) => [
        { Integer: i },
        { Text: `code_${i}` },
      ]);
      const inList = Array.from({ length: 2_000 }, (_, i) => String(i * 5)).join(', ');

      const start = performance.now();
      const matched = filterInMemoryRows(cols, largeRows, [
        { id: '3', column: 'id', operator: 'IN', value: inList },
      ]);
      const elapsed = performance.now() - start;

      expect(matched).toHaveLength(2_000);
      expect(elapsed).toBeLessThan(500);
    });
  });
});

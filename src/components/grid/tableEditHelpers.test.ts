import { describe, it, expect } from 'vitest';
import {
  escapeIdentifier,
  formatTableName,
  formatSqlLiteral,
  buildUpdateSql,
  buildDeleteSql,
  buildInsertSql,
  sanitizeEditedCellValue,
  toCellValue,
  applyTableMutations,
} from './tableEditHelpers';
import type { ColumnMeta, CellValue } from '../../types/db';

describe('tableEditHelpers', () => {
  const columns: ColumnMeta[] = [
    { name: 'id', data_type: 'uuid', nullable: false },
    { name: 'code', data_type: 'varchar', nullable: true },
    { name: 'name', data_type: 'text', nullable: false },
    { name: 'price', data_type: 'numeric', nullable: false },
    { name: 'is_active', data_type: 'bool', nullable: false },
  ];

  const row: CellValue[] = [
    { Text: '8f02d215-5203-4a9c-9d18-8e83f893ad2a' },
    { Text: 'PRD-905672' },
    { Text: "Pepsi's Can" },
    { Integer: 1800 },
    { Boolean: true },
  ];

  describe('escapeIdentifier', () => {
    it('escapes with double quotes for postgres and sqlite', () => {
      expect(escapeIdentifier('users', 'postgres')).toBe('"users"');
      expect(escapeIdentifier('users', 'sqlite')).toBe('"users"');
      expect(escapeIdentifier('user"name', 'postgres')).toBe('"user""name"');
    });

    it('escapes with backticks for mysql', () => {
      expect(escapeIdentifier('orders', 'mysql')).toBe('`orders`');
      expect(escapeIdentifier('my`order', 'mysql')).toBe('`my``order`');
    });
  });

  describe('formatTableName', () => {
    it('formats schema and table name', () => {
      expect(formatTableName('products', 'public', 'postgres')).toBe('"public"."products"');
      expect(formatTableName('products', undefined, 'sqlite')).toBe('"products"');
      expect(formatTableName('products', 'pos_db', 'mysql')).toBe('`pos_db`.`products`');
    });
  });

  describe('formatSqlLiteral', () => {
    it('handles null, numbers, booleans, literal "NULL" text, BIGINT > 2^53-1, and escaped strings', () => {
      expect(formatSqlLiteral(null, 'postgres')).toBe('NULL');
      expect(formatSqlLiteral('NULL', 'postgres')).toBe("'NULL'");
      expect(formatSqlLiteral('9007199254740993', 'postgres', 'bigint')).toBe('9007199254740993');
      expect(formatSqlLiteral('12345678901234567890.0001', 'postgres', 'numeric')).toBe(
        '12345678901234567890.0001'
      );
      expect(formatSqlLiteral(150.5, 'postgres')).toBe('150.5');
      expect(formatSqlLiteral(true, 'postgres')).toBe('TRUE');
      expect(formatSqlLiteral(false, 'postgres')).toBe('FALSE');
      expect(formatSqlLiteral(true, 'mysql')).toBe('1');
      expect(formatSqlLiteral(false, 'sqlite')).toBe('0');
      expect(formatSqlLiteral("O'Reilly", 'postgres')).toBe("'O''Reilly'");
    });
  });

  describe('buildUpdateSql', () => {
    it('generates UPDATE statement targeting primary key for postgres', () => {
      const sql = buildUpdateSql({
        driver: 'postgres',
        tableName: 'products',
        schemaName: 'public',
        columns,
        row,
        colIndex: 3, // price
        newValue: 2000,
      });

      expect(sql).toBe(
        `UPDATE "public"."products" SET "price" = 2000 WHERE "id" = '8f02d215-5203-4a9c-9d18-8e83f893ad2a';`
      );
    });

    it('handles text updates with single quotes and special characters', () => {
      const sql = buildUpdateSql({
        driver: 'postgres',
        tableName: 'products',
        schemaName: 'public',
        columns,
        row,
        colIndex: 2, // name
        newValue: "Pepsi's Zero Sugar",
      });

      expect(sql).toBe(
        `UPDATE "public"."products" SET "name" = 'Pepsi''s Zero Sugar' WHERE "id" = '8f02d215-5203-4a9c-9d18-8e83f893ad2a';`
      );
    });

    it('falls back to composite WHERE if no id column exists', () => {
      const noPkCols: ColumnMeta[] = [
        { name: 'tag', data_type: 'text', nullable: true },
        { name: 'weight', data_type: 'integer', nullable: false },
      ];
      const noPkRow: CellValue[] = [{ Text: 'beverage' }, { Integer: 10 }];

      const sql = buildUpdateSql({
        driver: 'postgres',
        tableName: 'tags',
        schemaName: 'public',
        columns: noPkCols,
        row: noPkRow,
        colIndex: 1,
        newValue: 25,
      });

      expect(sql).toBe(
        `UPDATE "public"."tags" SET "weight" = 25 WHERE ctid = (SELECT ctid FROM "public"."tags" WHERE "tag" = 'beverage' AND "weight" = 10 LIMIT 1);`
      );
    });
  });

  describe('buildDeleteSql', () => {
    it('generates DELETE statement targeting primary key', () => {
      const sql = buildDeleteSql({
        driver: 'postgres',
        tableName: 'products',
        schemaName: 'public',
        columns,
        row,
      });

      expect(sql).toBe(
        `DELETE FROM "public"."products" WHERE "id" = '8f02d215-5203-4a9c-9d18-8e83f893ad2a';`
      );
    });
  });

  describe('buildInsertSql', () => {
    it('generates INSERT statement with specified values', () => {
      const sql = buildInsertSql({
        driver: 'postgres',
        tableName: 'products',
        schemaName: 'public',
        columns,
        values: {
          code: 'PRD-123456',
          name: 'Iced Latte',
          price: 65,
          is_active: true,
        },
      });

      expect(sql).toBe(
        `INSERT INTO "public"."products" ("code", "name", "price", "is_active") VALUES ('PRD-123456', 'Iced Latte', 65, TRUE);`
      );
    });

    it('omits id / serial columns when value is null or empty so DB generates it', () => {
      const sql = buildInsertSql({
        driver: 'postgres',
        tableName: 'test_data',
        schemaName: 'public',
        columns: [
          { name: 'id', data_type: 'serial', nullable: false },
          { name: 'name', data_type: 'varchar', nullable: false },
        ],
        values: {
          id: null,
          name: 'Sample Item',
        },
      });

      expect(sql).toBe(
        `INSERT INTO "public"."test_data" ("name") VALUES ('Sample Item');`
      );
    });

    it('omits custom primary key (customer_id, is_primary_key) or MySQL auto_increment when null or empty', () => {
      const sqlCustomPk = buildInsertSql({
        driver: 'postgres',
        tableName: 'customers',
        schemaName: 'public',
        columns: [
          { name: 'customer_id', data_type: 'uuid', nullable: false, is_primary_key: true },
          { name: 'full_name', data_type: 'text', nullable: false },
        ],
        values: {
          customer_id: null,
          full_name: 'John Doe',
        },
      });
      expect(sqlCustomPk).toBe(
        `INSERT INTO "public"."customers" ("full_name") VALUES ('John Doe');`
      );

      const sqlMysqlAuto = buildInsertSql({
        driver: 'mysql',
        tableName: 'items',
        schemaName: 'shop',
        columns: [
          { name: 'item_no', data_type: 'int auto_increment', nullable: false, is_auto_increment: true },
          { name: 'title', data_type: 'varchar(100)', nullable: false },
        ],
        values: {
          item_no: '',
          title: 'Mechanical Keyboard',
        },
      });
      expect(sqlMysqlAuto).toBe(
        'INSERT INTO `shop`.`items` (`title`) VALUES (\'Mechanical Keyboard\');'
      );
    });
  });

  describe('sanitizeEditedCellValue', () => {
    const timestampCol: ColumnMeta = {
      name: 'created_at',
      data_type: 'timestamptz',
      nullable: true,
    };

    const notNullTimestampCol: ColumnMeta = {
      name: 'created_at',
      data_type: 'timestamptz',
      nullable: false,
    };

    const intCol: ColumnMeta = {
      name: 'sort_order',
      data_type: 'integer',
      nullable: true,
    };

    it('converts "0", empty string, or "null" to null for nullable date/time columns', () => {
      expect(sanitizeEditedCellValue('0', timestampCol)).toBeNull();
      expect(sanitizeEditedCellValue(0, timestampCol)).toBeNull();
      expect(sanitizeEditedCellValue('', timestampCol)).toBeNull();
      expect(sanitizeEditedCellValue('   ', timestampCol)).toBeNull();
      expect(sanitizeEditedCellValue('null', timestampCol)).toBeNull();
      expect(sanitizeEditedCellValue('NULL', timestampCol)).toBeNull();
    });

    it('keeps original value if date/time column is not nullable', () => {
      expect(sanitizeEditedCellValue('2026-11-08', notNullTimestampCol)).toBe('2026-11-08');
    });

    it('supports now() keywords for date/time columns', () => {
      expect(sanitizeEditedCellValue('now', timestampCol)).toBe('NOW()');
      expect(sanitizeEditedCellValue('NOW()', timestampCol)).toBe('NOW()');
      expect(sanitizeEditedCellValue('current_timestamp', timestampCol)).toBe('NOW()');
    });

    it('converts empty string or "null" to null for nullable numeric columns', () => {
      expect(sanitizeEditedCellValue('', intCol)).toBeNull();
      expect(sanitizeEditedCellValue('   ', intCol)).toBeNull();
      expect(sanitizeEditedCellValue('null', intCol)).toBeNull();
      expect(sanitizeEditedCellValue('42', intCol)).toBe(42);
      expect(sanitizeEditedCellValue(10, intCol)).toBe(10);
    });

    it('coerces boolean string values for boolean columns', () => {
      const boolCol = { name: 'active', data_type: 'BOOLEAN', nullable: true, is_primary_key: false };
      expect(sanitizeEditedCellValue('true', boolCol)).toBe(true);
      expect(sanitizeEditedCellValue('FALSE', boolCol)).toBe(false);
      expect(sanitizeEditedCellValue('1', boolCol)).toBe(true);
      expect(sanitizeEditedCellValue('0', boolCol)).toBe(false);
      expect(sanitizeEditedCellValue('null', boolCol)).toBeNull();
    });
  });

  describe('toCellValue & applyTableMutations', () => {
    it('applies cell edits, deletes, and added rows in-place without mutating original rows', () => {
      const columns = [
        { name: 'id', data_type: 'INTEGER', nullable: false, is_primary_key: true },
        { name: 'name', data_type: 'TEXT', nullable: true, is_primary_key: false },
        { name: 'active', data_type: 'BOOLEAN', nullable: true, is_primary_key: false },
      ];
      const rows: any[][] = [
        [{ Integer: 1 }, { Text: 'Alice' }, { Boolean: true }],
        [{ Integer: 2 }, { Text: 'Bob' }, { Boolean: false }],
      ];

      const { rows: nextRows, rowDelta } = applyTableMutations({
        rows,
        columns,
        cellEdits: {
          '0:1': { rowIndex: 0, colIndex: 1, colName: 'name', oldValue: 'Alice', newValue: 'Alicia' },
        },
        addedRows: [{ id: 3, name: 'Charlie', active: true }],
        deletedRowIndices: [1],
      });

      expect(rowDelta).toBe(0);
      expect(nextRows).toHaveLength(2);
      expect(nextRows[0][1]).toEqual({ Text: 'Alicia' });
      expect(nextRows[1]).toEqual([{ Integer: 3 }, { Text: 'Charlie' }, { Boolean: true }]);
      expect(toCellValue(null)).toBe('Null');
    });

    it('generates RETURNING * / OUTPUT INSERTED.* when returning is true in buildInsertSql (Issue #190)', () => {
      const columns = [
        { name: 'id', data_type: 'SERIAL', nullable: false, is_primary_key: true },
        { name: 'name', data_type: 'TEXT', nullable: true, is_primary_key: false },
      ];
      const pgSql = buildInsertSql({
        tableName: 'users',
        columns,
        values: { name: 'Alice' },
        driver: 'postgres',
        returning: true,
      });
      expect(pgSql).toBe('INSERT INTO "users" ("name") VALUES (\'Alice\') RETURNING *;');

      const pgDefaultSql = buildInsertSql({
        tableName: 'users',
        columns,
        values: {},
        driver: 'postgres',
        returning: true,
      });
      expect(pgDefaultSql).toBe('INSERT INTO "users" DEFAULT VALUES RETURNING *;');

      const mssqlSql = buildInsertSql({
        tableName: 'users',
        columns,
        values: { name: 'Alice' },
        driver: 'mssql',
        returning: true,
      });
      expect(mssqlSql).toBe('INSERT INTO [users] ([name]) OUTPUT INSERTED.* VALUES (N\'Alice\');');
    });

    it('matches staged edits and deletes by stable rowKey across reordered/paged rows without corrupting other rows (Issue #290)', async () => {
      const { computeRowKey } = await import('../../stores/pendingChangesStore');
      const columns = [
        { name: 'id', data_type: 'INTEGER', nullable: false, is_primary_key: true },
        { name: 'name', data_type: 'TEXT', nullable: true, is_primary_key: false },
      ];
      const aliceRow: any[] = [{ Integer: 1 }, { Text: 'Alice' }];
      const bobRow: any[] = [{ Integer: 2 }, { Text: 'Bob' }];
      const charlieRow: any[] = [{ Integer: 3 }, { Text: 'Charlie' }];

      const aliceKey = computeRowKey(aliceRow, columns);
      const bobKey = computeRowKey(bobRow, columns);

      // Reordered rows (sorted DESC: Charlie=0, Bob=1, Alice=2)
      const sortedRows = [charlieRow, bobRow, aliceRow];
      const { rows: afterSortCommit, rowDelta } = applyTableMutations({
        rows: sortedRows,
        columns,
        cellEdits: {
          [`${aliceKey}::name`]: {
            rowKey: aliceKey,
            originalRow: aliceRow,
            rowIndex: 0, // stale index from before sort
            colIndex: 1,
            colName: 'name',
            oldValue: 'Alice',
            newValue: 'Alicia',
          },
        },
        deletedRowKeys: [bobKey],
      });

      expect(rowDelta).toBe(-1);
      expect(afterSortCommit).toHaveLength(2);
      // Charlie at index 0 MUST NOT be corrupted by Alice's stale rowIndex=0!
      expect(afterSortCommit[0]).toEqual([{ Integer: 3 }, { Text: 'Charlie' }]);
      // Alice moved to index 1 after Bob was deleted, and received the edit
      expect(afterSortCommit[1]).toEqual([{ Integer: 1 }, { Text: 'Alicia' }]);

      // Off-page commit: current page only has row id=99, edit was for id=1
      const page2Rows: any[][] = [[{ Integer: 99 }, { Text: 'Zara' }]];
      const { rows: afterPage2Commit, rowDelta: page2Delta } = applyTableMutations({
        rows: page2Rows,
        columns,
        cellEdits: {
          [`${aliceKey}::name`]: {
            rowKey: aliceKey,
            originalRow: aliceRow,
            rowIndex: 0,
            colIndex: 1,
            colName: 'name',
            oldValue: 'Alice',
            newValue: 'Alicia',
          },
        },
        deletedRowKeys: [bobKey],
      });
      // Zara on page 2 must NOT be mutated or deleted!
      expect(afterPage2Commit).toEqual([[{ Integer: 99 }, { Text: 'Zara' }]]);
      expect(page2Delta).toBe(-1);
    });

    it('preserves literal "NULL" text and BIGINT > 2^53-1 precision in sanitizeEditedCellValue and toCellValue (#293)', () => {
      const textCol: ColumnMeta = { name: 'note', data_type: 'text', nullable: true };
      const bigintCol: ColumnMeta = { name: 'snowflake_id', data_type: 'bigint', nullable: false };
      const decimalCol: ColumnMeta = { name: 'balance', data_type: 'numeric', nullable: false };

      expect(sanitizeEditedCellValue('NULL', textCol)).toBe('NULL');
      expect(sanitizeEditedCellValue('9007199254740993', bigintCol)).toBe('9007199254740993');
      expect(sanitizeEditedCellValue('12345678901234567890.1234', decimalCol)).toBe(
        '12345678901234567890.1234'
      );
      expect(toCellValue('NULL')).toEqual({ Text: 'NULL' });
      expect(toCellValue('9007199254740993')).toEqual({ Text: '9007199254740993' });
      expect(toCellValue(null)).toBe('Null');
    });
  });
});

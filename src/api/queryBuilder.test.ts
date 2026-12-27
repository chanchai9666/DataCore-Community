import { describe, it, expect } from 'vitest';
import type { ColumnMeta, CellValue } from '../types/db';
import {
  quoteIdentifier,
  qualifyTable,
  formatSqlLiteral,
  buildCreateTableSql,
  buildDropTableSql,
  buildRenameTableSql,
  buildTableMaintenanceSql,
  buildCreateIndexSql,
  buildDropIndexSql,
  buildUpdateSql,
  buildDeleteSql,
  buildInsertSql,
  buildExplainSql,
  buildCreateDatabaseSql,
  buildDropDatabaseSql,
  buildCreateSchemaSql,
  buildAddConstraintSql,
  assertSafeSqlExpression,
} from './queryBuilder';

describe('queryBuilder', () => {
  describe('Identifier & Table Quoting', () => {
    it('quotes identifiers with double quotes for SQLite and Postgres', () => {
      expect(quoteIdentifier('users', 'postgres')).toBe('"users"');
      expect(quoteIdentifier('users', 'sqlite')).toBe('"users"');
    });

    it('quotes identifiers with backticks for MySQL', () => {
      expect(quoteIdentifier('users', 'mysql')).toBe('`users`');
    });

    it('escapes embedded quotes in identifiers', () => {
      expect(quoteIdentifier('user"table', 'postgres')).toBe('"user""table"');
      expect(quoteIdentifier('user`table', 'mysql')).toBe('`user``table`');
    });

    it('prepends schema for MySQL and Postgres, but not for SQLite', () => {
      expect(qualifyTable('users', 'main', 'sqlite')).toBe('"users"');
      expect(qualifyTable('users', 'shop', 'mysql')).toBe('`shop`.`users`');
      expect(qualifyTable('users', 'public', 'postgres')).toBe('"public"."users"');
    });
  });

  describe('Literal Formatting', () => {
    it('formats null and undefined as NULL while preserving literal "NULL" string', () => {
      expect(formatSqlLiteral(null, 'postgres')).toBe('NULL');
      expect(formatSqlLiteral(undefined, 'mysql')).toBe('NULL');
      expect(formatSqlLiteral('NULL', 'postgres')).toBe("'NULL'");
      expect(formatSqlLiteral('NULL', 'postgres', 'text')).toBe("'NULL'");
      expect(formatSqlLiteral('NULL', 'postgres', 'varchar')).toBe("'NULL'");
    });

    it('preserves BIGINT > 2^53-1 and high-precision DECIMAL strings verbatim without float rounding (#293)', () => {
      expect(formatSqlLiteral('9007199254740993', 'postgres', 'bigint')).toBe('9007199254740993');
      expect(formatSqlLiteral('-9223372036854775808', 'postgres', 'bigint')).toBe('-9223372036854775808');
      expect(formatSqlLiteral('12345678901234567890.123456789', 'postgres', 'numeric')).toBe(
        '12345678901234567890.123456789'
      );
      expect(formatSqlLiteral('9007199254740993', 'mysql', 'bigint unsigned')).toBe('9007199254740993');
    });

    it('escapes single quotes in strings', () => {
      expect(formatSqlLiteral("O'Connor", 'postgres')).toBe("'O''Connor'");
    });

    it('formats numbers correctly', () => {
      expect(formatSqlLiteral(42, 'postgres')).toBe('42');
      expect(formatSqlLiteral(NaN, 'postgres')).toBe('NULL');
    });

    it('formats booleans per driver dialect', () => {
      expect(formatSqlLiteral(true, 'postgres')).toBe('TRUE');
      expect(formatSqlLiteral(false, 'postgres')).toBe('FALSE');
      expect(formatSqlLiteral(true, 'mysql')).toBe('1');
      expect(formatSqlLiteral(false, 'sqlite')).toBe('0');
    });

    it('formats objects as json strings', () => {
      expect(formatSqlLiteral({ key: 'val' }, 'postgres')).toBe("'{\"key\":\"val\"}'");
    });

    it('formats date/time types safely: "0", empty string coerce to NULL', () => {
      expect(formatSqlLiteral('0', 'postgres', 'timestamptz')).toBe('NULL');
      expect(formatSqlLiteral(0, 'postgres', 'timestamp with time zone')).toBe('NULL');
      expect(formatSqlLiteral('', 'postgres', 'timestamp')).toBe('NULL');
      expect(formatSqlLiteral('   ', 'postgres', 'date')).toBe('NULL');
    });

    it('formats date/time keywords like NOW, NOW(), CURRENT_TIMESTAMP without quotes', () => {
      expect(formatSqlLiteral('now', 'postgres', 'timestamptz')).toBe('NOW()');
      expect(formatSqlLiteral('NOW()', 'postgres', 'timestamp')).toBe('NOW()');
      expect(formatSqlLiteral('CURRENT_TIMESTAMP', 'postgres', 'timestamp')).toBe('NOW()');
      expect(formatSqlLiteral('now', 'sqlite', 'datetime')).toBe("datetime('now')");
    });

    it('formats numeric types safely: empty string coerces to NULL and numeric strings unquoted', () => {
      expect(formatSqlLiteral('', 'postgres', 'integer')).toBe('NULL');
      expect(formatSqlLiteral('  ', 'postgres', 'numeric')).toBe('NULL');
      expect(formatSqlLiteral('42', 'postgres', 'integer')).toBe('42');
      expect(formatSqlLiteral('3.14', 'postgres', 'float8')).toBe('3.14');
    });
  });

  describe('DDL Generation', () => {
    it('generates CREATE TABLE for SQLite with autoincrement PK', () => {
      const sql = buildCreateTableSql({
        tableName: 'items',
        driver: 'sqlite',
        columns: [
          {
            name: 'id',
            dataType: 'INTEGER',
            isPrimaryKey: true,
            nullable: false,
            autoIncrement: true,
          },
          {
            name: 'title',
            dataType: 'TEXT',
            isPrimaryKey: false,
            nullable: false,
          },
        ],
      });
      expect(sql).toContain('CREATE TABLE "items" (');
      expect(sql).toContain('"id" INTEGER PRIMARY KEY AUTOINCREMENT');
      expect(sql).toContain('"title" TEXT NOT NULL');
    });

    it('generates DROP TABLE with CASCADE for Postgres', () => {
      const sql = buildDropTableSql('orders', 'public', 'postgres', true);
      expect(sql).toBe('DROP TABLE "public"."orders" CASCADE;');
    });

    it('generates ALTER TABLE RENAME TO for various drivers', () => {
      // Postgres with schema
      expect(buildRenameTableSql('users', 'customers', 'public', 'postgres')).toBe(
        'ALTER TABLE "public"."users" RENAME TO "customers";'
      );
      // SQLite
      expect(buildRenameTableSql('old_table', 'new_table', undefined, 'sqlite')).toBe(
        'ALTER TABLE "old_table" RENAME TO "new_table";'
      );
      // MySQL
      expect(buildRenameTableSql('old_table', 'new_table', 'mydb', 'mysql')).toBe(
        'ALTER TABLE `mydb`.`old_table` RENAME TO `new_table`;'
      );
    });

    it('generates table maintenance SQL for various drivers and operations', () => {
      // PostgreSQL
      expect(buildTableMaintenanceSql('analyze', 'users', 'public', 'postgres')).toBe(
        'ANALYZE "public"."users";'
      );
      expect(buildTableMaintenanceSql('check', 'users', 'public', 'postgres')).toBe(
        'SELECT count(*) AS checked_rows FROM "public"."users";'
      );
      expect(buildTableMaintenanceSql('optimize', 'users', 'public', 'postgres')).toBe(
        'VACUUM (ANALYZE) "public"."users";'
      );
      expect(buildTableMaintenanceSql('reindex', 'users', 'public', 'postgres')).toBe(
        'REINDEX TABLE "public"."users";'
      );

      // MySQL
      expect(buildTableMaintenanceSql('analyze', 'orders', 'mydb', 'mysql')).toBe(
        'ANALYZE TABLE `mydb`.`orders`;'
      );
      expect(buildTableMaintenanceSql('check', 'orders', 'mydb', 'mysql')).toBe(
        'CHECK TABLE `mydb`.`orders`;'
      );
      expect(buildTableMaintenanceSql('optimize', 'orders', 'mydb', 'mysql')).toBe(
        'OPTIMIZE TABLE `mydb`.`orders`;'
      );
      expect(buildTableMaintenanceSql('reindex', 'orders', 'mydb', 'mysql')).toBe(
        'REPAIR TABLE `mydb`.`orders`;'
      );

      // SQLite
      expect(buildTableMaintenanceSql('analyze', 'items', undefined, 'sqlite')).toBe(
        'ANALYZE "items";'
      );
      expect(buildTableMaintenanceSql('check', 'items', undefined, 'sqlite')).toBe(
        'PRAGMA integrity_check;'
      );
      expect(buildTableMaintenanceSql('optimize', 'items', undefined, 'sqlite')).toBe(
        'VACUUM;'
      );
      expect(buildTableMaintenanceSql('reindex', 'items', undefined, 'sqlite')).toBe(
        'REINDEX "items";'
      );

      // MSSQL
      expect(buildTableMaintenanceSql('check', 'items', 'dbo', 'mssql')).toBe(
        "DBCC CHECKTABLE ('dbo.items');"
      );
    });

    it('generates CREATE INDEX correctly', () => {
      const sql = buildCreateIndexSql({
        tableName: 'users',
        schemaName: 'public',
        driver: 'postgres',
        indexName: 'idx_users_email',
        columns: ['email'],
        isUnique: true,
      });
      expect(sql).toBe('CREATE UNIQUE INDEX "idx_users_email" ON "public"."users" ("email");');
    });

    it('generates DROP INDEX per driver dialect', () => {
      expect(
        buildDropIndexSql({
          tableName: 'users',
          schemaName: 'public',
          driver: 'postgres',
          indexName: 'idx_users_email',
        })
      ).toBe('DROP INDEX "public"."idx_users_email";');

      expect(
        buildDropIndexSql({
          tableName: 'users',
          driver: 'mysql',
          indexName: 'idx_users_email',
        })
      ).toBe('DROP INDEX `idx_users_email` ON `users`;');
    });
  });

  describe('DML Generation', () => {
    const cols = [
      { name: 'id', data_type: 'int', nullable: false, is_primary_key: true, is_auto_increment: true },
      { name: 'name', data_type: 'varchar', nullable: false, is_primary_key: false, is_auto_increment: false },
    ];

    it('generates UPDATE sql with primary key where condition', () => {
      const sql = buildUpdateSql({
        driver: 'postgres',
        tableName: 'users',
        schemaName: 'public',
        columns: cols,
        row: [{ Integer: 10 }, { Text: 'Alice' }],
        colIndex: 1,
        newValue: 'Bob',
      });
      expect(sql).toBe('UPDATE "public"."users" SET "name" = \'Bob\' WHERE "id" = 10;');
    });

    it('generates UPDATE sql for timestamp column with "0" safely converting to NULL', () => {
      const dateCols = [
        { name: 'id', data_type: 'uuid', nullable: false, is_primary_key: true },
        { name: 'created_at', data_type: 'timestamptz', nullable: true },
      ];
      const sql = buildUpdateSql({
        driver: 'postgres',
        tableName: 'categories',
        schemaName: 'public',
        columns: dateCols,
        row: [{ Text: '8bbaac59-7488-429e-b8c2-3e284a14197c' }, null],
        colIndex: 1,
        newValue: '0',
      });
      expect(sql).toBe('UPDATE "public"."categories" SET "created_at" = NULL WHERE "id" = \'8bbaac59-7488-429e-b8c2-3e284a14197c\';');
    });

    it('generates DELETE sql', () => {
      const sql = buildDeleteSql({
        driver: 'sqlite',
        tableName: 'users',
        columns: cols,
        row: [{ Integer: 5 }, { Text: 'Charlie' }],
      });
      expect(sql).toBe('DELETE FROM "users" WHERE "id" = 5;');
    });

    it('generates UPDATE and DELETE sql with composite primary keys using all PK columns', () => {
      const compositeCols = [
        { name: 'order_id', data_type: 'int', nullable: false, is_primary_key: true },
        { name: 'item_id', data_type: 'int', nullable: false, is_primary_key: true },
        { name: 'quantity', data_type: 'int', nullable: false, is_primary_key: false },
      ];
      const row = [{ Integer: 101 }, { Integer: 502 }, { Integer: 3 }];

      const updateSql = buildUpdateSql({
        driver: 'postgres',
        tableName: 'order_items',
        schemaName: 'sales',
        columns: compositeCols,
        row,
        colIndex: 2,
        newValue: 5,
      });
      expect(updateSql).toBe(
        'UPDATE "sales"."order_items" SET "quantity" = 5 WHERE "order_id" = 101 AND "item_id" = 502;'
      );

      const deleteSql = buildDeleteSql({
        driver: 'mysql',
        tableName: 'order_items',
        columns: compositeCols,
        row,
      });
      expect(deleteSql).toBe(
        'DELETE FROM `order_items` WHERE `order_id` = 101 AND `item_id` = 502;'
      );
    });

    it('guards fallback UPDATE and DELETE without PK using single-row limits (Postgres ctid, SQLite rowid, MySQL LIMIT 1)', () => {
      const noPkCols = [
        { name: 'tag', data_type: 'varchar', nullable: false, is_primary_key: false },
        { name: 'score', data_type: 'int', nullable: false, is_primary_key: false },
      ];
      const row = [{ Text: 'tech' }, { Integer: 100 }];

      // Postgres
      const pgUpdate = buildUpdateSql({
        driver: 'postgres',
        tableName: 'tags',
        schemaName: 'public',
        columns: noPkCols,
        row,
        colIndex: 1,
        newValue: 200,
      });
      expect(pgUpdate).toBe(
        'UPDATE "public"."tags" SET "score" = 200 WHERE ctid = (SELECT ctid FROM "public"."tags" WHERE "tag" = \'tech\' AND "score" = 100 LIMIT 1);'
      );

      const pgDelete = buildDeleteSql({
        driver: 'postgres',
        tableName: 'tags',
        schemaName: 'public',
        columns: noPkCols,
        row,
      });
      expect(pgDelete).toBe(
        'DELETE FROM "public"."tags" WHERE ctid = (SELECT ctid FROM "public"."tags" WHERE "tag" = \'tech\' AND "score" = 100 LIMIT 1);'
      );

      // SQLite
      const sqliteUpdate = buildUpdateSql({
        driver: 'sqlite',
        tableName: 'tags',
        columns: noPkCols,
        row,
        colIndex: 1,
        newValue: 300,
      });
      expect(sqliteUpdate).toBe(
        'UPDATE "tags" SET "score" = 300 WHERE rowid = (SELECT rowid FROM "tags" WHERE "tag" = \'tech\' AND "score" = 100 LIMIT 1);'
      );

      // DuckDB
      const duckdbUpdate = buildUpdateSql({
        driver: 'duckdb',
        tableName: 'tags',
        columns: noPkCols,
        row,
        colIndex: 1,
        newValue: 350,
      });
      expect(duckdbUpdate).toBe(
        'UPDATE "tags" SET "score" = 350 WHERE rowid = (SELECT rowid FROM "tags" WHERE "tag" = \'tech\' AND "score" = 100 LIMIT 1);'
      );

      const duckdbDelete = buildDeleteSql({
        driver: 'duckdb',
        tableName: 'tags',
        columns: noPkCols,
        row,
      });
      expect(duckdbDelete).toBe(
        'DELETE FROM "tags" WHERE rowid = (SELECT rowid FROM "tags" WHERE "tag" = \'tech\' AND "score" = 100 LIMIT 1);'
      );

      // MySQL
      const mysqlUpdate = buildUpdateSql({
        driver: 'mysql',
        tableName: 'tags',
        columns: noPkCols,
        row,
        colIndex: 1,
        newValue: 400,
      });
      expect(mysqlUpdate).toBe(
        'UPDATE `tags` SET `score` = 400 WHERE `tag` = \'tech\' AND `score` = 100 LIMIT 1;'
      );

      // Error when no columns
      expect(() =>
        buildUpdateSql({
          driver: 'postgres',
          tableName: 'empty',
          columns: [],
          row: [],
          colIndex: 0,
          newValue: 1,
        })
      ).toThrow();
    });

    it('appends optimistic concurrency predicates from originalValues for edited non-BLOB columns', () => {
      const occCols = [
        { name: 'id', data_type: 'int4', nullable: false, is_primary_key: true },
        { name: 'name', data_type: 'varchar', nullable: true, is_primary_key: false },
        { name: 'notes', data_type: 'text', nullable: true, is_primary_key: false },
        { name: 'payload', data_type: 'bytea', nullable: true, is_primary_key: false },
      ];
      const sql = buildUpdateSql({
        driver: 'postgres',
        tableName: 'users',
        schemaName: 'public',
        columns: occCols,
        row: [{ Integer: 1 }, { Text: 'Alice' }, null, { Bytes: 'AQID' }],
        updates: [
          { colIndex: 1, newValue: 'Bob' },
          { colIndex: 2, newValue: 'Updated' },
          { colIndex: 3, newValue: 'BAUG' },
        ],
        originalValues: {
          name: 'Alice',
          notes: null,
          payload: 'AQID',
        },
      });
      expect(sql).toBe(
        'UPDATE "public"."users" SET "name" = \'Bob\', "notes" = \'Updated\', "payload" = \'BAUG\' WHERE "id" = 1 AND "name" = \'Alice\' AND "notes" IS NULL;'
      );
    });

    it('batches multiple column updates on the same row into a single UPDATE statement', () => {
      const sql = buildUpdateSql({
        driver: 'postgres',
        tableName: 'testable_data',
        schemaName: 'public',
        columns: [
          { name: 'id', data_type: 'int4', nullable: false, is_primary_key: true },
          { name: 'name', data_type: 'varchar', nullable: true, is_primary_key: false },
          { name: 'txt2', data_type: 'varchar', nullable: true, is_primary_key: false },
        ],
        row: [
          { Integer: 7 },
          { Text: 'old' },
          { Text: 'old2' },
        ],
        updates: [
          { colIndex: 1, newValue: '77' },
          { colIndex: 2, newValue: '77' },
        ],
      });
      expect(sql).toBe(
        'UPDATE "public"."testable_data" SET "name" = \'77\', "txt2" = \'77\' WHERE "id" = 7;'
      );
    });

    it('guards fallback UPDATE and DELETE without PK in MSSQL using TOP (1) and skips non-comparable types', () => {
      const mssqlNoPkCols: ColumnMeta[] = [
        { name: 'code', data_type: 'nvarchar', nullable: false, is_primary_key: false },
        { name: 'notes', data_type: 'text', nullable: true, is_primary_key: false },
        { name: 'doc', data_type: 'xml', nullable: true, is_primary_key: false },
      ];
      const mssqlRow: CellValue[] = [
        { Text: 'A001' },
        { Text: 'legacy text' },
        { Text: '<x/>' },
      ];

      const mssqlUpdate = buildUpdateSql({
        driver: 'mssql',
        tableName: 'legacy_items',
        schemaName: 'dbo',
        columns: mssqlNoPkCols,
        row: mssqlRow,
        colIndex: 0,
        newValue: 'A002',
      });
      expect(mssqlUpdate).toBe(
        'UPDATE TOP (1) [dbo].[legacy_items] SET [code] = N\'A002\' WHERE [code] = N\'A001\';'
      );

      const mssqlDelete = buildDeleteSql({
        driver: 'mssql',
        tableName: 'legacy_items',
        schemaName: 'dbo',
        columns: mssqlNoPkCols,
        row: mssqlRow,
      });
      expect(mssqlDelete).toBe(
        'DELETE TOP (1) FROM [dbo].[legacy_items] WHERE [code] = N\'A001\';'
      );

      // Postgres skips json (not jsonb) in non-PK WHERE fallback
      const pgJsonCols: ColumnMeta[] = [
        { name: 'title', data_type: 'text', nullable: false, is_primary_key: false },
        { name: 'payload', data_type: 'json', nullable: true, is_primary_key: false },
      ];
      const pgUpdate = buildUpdateSql({
        driver: 'postgres',
        tableName: 'events',
        schemaName: 'public',
        columns: pgJsonCols,
        row: [{ Text: 'click' }, { Text: '{"a":1}' }],
        colIndex: 0,
        newValue: 'view',
      });
      expect(pgUpdate).toBe(
        'UPDATE "public"."events" SET "title" = \'view\' WHERE ctid = (SELECT ctid FROM "public"."events" WHERE "title" = \'click\' LIMIT 1);'
      );
    });

    it('generates INSERT sql', () => {
      const sql = buildInsertSql({
        driver: 'postgres',
        tableName: 'users',
        schemaName: 'public',
        columns: cols,
        values: { name: 'David' },
      });
      expect(sql).toBe('INSERT INTO "public"."users" ("name") VALUES (\'David\');');
    });
  describe('Explain Query Builder', () => {
    it('builds SQLite EXPLAIN QUERY PLAN', () => {
      const sql = buildExplainSql({
        sql: 'SELECT * FROM users WHERE id = 1;',
        driver: 'sqlite',
      });
      expect(sql).toBe('EXPLAIN QUERY PLAN SELECT * FROM users WHERE id = 1;');
    });

    it('builds PostgreSQL EXPLAIN and EXPLAIN ANALYZE', () => {
      const plain = buildExplainSql({
        sql: 'SELECT * FROM users;',
        driver: 'postgres',
      });
      expect(plain).toBe('EXPLAIN SELECT * FROM users;');

      const analyze = buildExplainSql({
        sql: 'SELECT * FROM users;',
        driver: 'postgres',
        analyze: true,
      });
      expect(analyze).toBe('EXPLAIN (ANALYZE, COSTS, VERBOSE, BUFFERS) SELECT * FROM users;');

      const jsonFormat = buildExplainSql({
        sql: 'SELECT * FROM users;',
        driver: 'postgres',
        format: 'json',
      });
      expect(jsonFormat).toBe('EXPLAIN (COSTS, VERBOSE, FORMAT JSON) SELECT * FROM users;');
    });

    it('builds MySQL EXPLAIN and EXPLAIN ANALYZE', () => {
      const plain = buildExplainSql({
        sql: 'SELECT * FROM users;',
        driver: 'mysql',
      });
      expect(plain).toBe('EXPLAIN SELECT * FROM users;');

      const jsonFormat = buildExplainSql({
        sql: 'SELECT * FROM users;',
        driver: 'mysql',
        format: 'json',
      });
      expect(jsonFormat).toBe('EXPLAIN FORMAT=JSON SELECT * FROM users;');

      const analyze = buildExplainSql({
        sql: 'SELECT * FROM users;',
        driver: 'mysql',
        analyze: true,
      });
      expect(analyze).toBe('EXPLAIN ANALYZE SELECT * FROM users;');
    });

    it('builds MariaDB EXPLAIN and ANALYZE without EXPLAIN prefix', () => {
      const plain = buildExplainSql({
        sql: 'SELECT * FROM users;',
        driver: 'mariadb',
      });
      expect(plain).toBe('EXPLAIN SELECT * FROM users;');

      const analyze = buildExplainSql({
        sql: 'SELECT * FROM users;',
        driver: 'mariadb',
        analyze: true,
      });
      expect(analyze).toBe('ANALYZE SELECT * FROM users;');

      const analyzeJson = buildExplainSql({
        sql: 'SELECT * FROM users;',
        driver: 'mariadb',
        analyze: true,
        format: 'json',
      });
      expect(analyzeJson).toBe('ANALYZE FORMAT=JSON SELECT * FROM users;');
    });

    it('falls back to tabular EXPLAIN when supportsExplainJson is false', () => {
      const mysqlFallback = buildExplainSql({
        sql: 'SELECT * FROM users;',
        driver: 'mysql',
        format: 'json',
        supportsExplainJson: false,
      });
      expect(mysqlFallback).toBe('EXPLAIN SELECT * FROM users;');

      const mariaAnalyzeFallback = buildExplainSql({
        sql: 'SELECT * FROM users;',
        driver: 'mariadb',
        analyze: true,
        format: 'json',
        supportsExplainJson: false,
      });
      expect(mariaAnalyzeFallback).toBe('ANALYZE SELECT * FROM users;');
    });
  });

  describe('Database & Schema DDL Builders', () => {
    it('builds CREATE DATABASE for MySQL and MariaDB with options', () => {
      expect(
        buildCreateDatabaseSql({
          databaseName: 'app_db',
          driver: 'mysql',
          ifNotExists: true,
          charset: 'utf8mb4',
          collation: 'utf8mb4_unicode_ci',
        })
      ).toBe('CREATE DATABASE IF NOT EXISTS `app_db` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;');

      expect(
        buildCreateDatabaseSql({
          databaseName: 'my`db',
          driver: 'mariadb',
        })
      ).toBe('CREATE DATABASE `my``db`;');
    });

    it('builds CREATE DATABASE for PostgreSQL and MSSQL', () => {
      expect(
        buildCreateDatabaseSql({
          databaseName: 'analytics',
          driver: 'postgres',
          encoding: 'UTF8',
        })
      ).toBe('CREATE DATABASE "analytics" WITH ENCODING \'UTF8\';');

      expect(
        buildCreateDatabaseSql({
          databaseName: 'SalesDb',
          driver: 'mssql',
        })
      ).toBe('CREATE DATABASE [SalesDb];');
    });

    it('builds DROP DATABASE for MySQL, PostgreSQL (with FORCE), and MSSQL', () => {
      expect(
        buildDropDatabaseSql({
          databaseName: 'old_db',
          driver: 'mysql',
          ifExists: true,
        })
      ).toBe('DROP DATABASE IF EXISTS `old_db`;');

      expect(
        buildDropDatabaseSql({
          databaseName: 'old_pg',
          driver: 'postgres',
          ifExists: true,
          force: true,
        })
      ).toBe('DROP DATABASE IF EXISTS "old_pg" WITH (FORCE);');

      expect(
        buildDropDatabaseSql({
          databaseName: 'old_mssql',
          driver: 'mssql',
        })
      ).toBe('DROP DATABASE [old_mssql];');
    });

    it('builds CREATE SCHEMA for PostgreSQL and MSSQL', () => {
      expect(
        buildCreateSchemaSql({
          schemaName: 'billing',
          driver: 'postgres',
          ifNotExists: true,
          authorization: 'admin_user',
        })
      ).toBe('CREATE SCHEMA IF NOT EXISTS "billing" AUTHORIZATION "admin_user";');

      expect(
        buildCreateSchemaSql({
          schemaName: 'Sales',
          driver: 'mssql',
        })
      ).toBe('CREATE SCHEMA [Sales];');
    });

    it('appends ENGINE clause for MySQL/MariaDB in buildCreateTableSql when specified', () => {
      const sql = buildCreateTableSql({
        tableName: 'logs',
        schemaName: 'POS',
        driver: 'mariadb',
        engine: 'InnoDB',
        columns: [
          { name: 'id', dataType: 'INT', isPrimaryKey: true, nullable: false, autoIncrement: true },
        ],
      });
      expect(sql).toContain(') ENGINE=InnoDB;');
    });

    it('validates column dataType and defaultValue in buildCreateTableSql and allows MySQL ENUM/SET (S-03)', () => {
      const enumSql = buildCreateTableSql({
        tableName: 'orders',
        driver: 'mysql',
        columns: [
          { name: 'status', dataType: "ENUM('pending', 'paid')", isPrimaryKey: false, nullable: false, defaultValue: "'pending'" },
          { name: 'flags', dataType: "SET('a', 'b')", isPrimaryKey: false, nullable: true },
        ],
      });
      expect(enumSql).toContain("`status` ENUM('pending', 'paid') NOT NULL DEFAULT 'pending'");
      expect(enumSql).toContain("`flags` SET('a', 'b')");

      expect(() =>
        buildCreateTableSql({
          tableName: 'evil',
          driver: 'postgres',
          columns: [
            { name: 'id', dataType: 'INT); DROP TABLE users; --', isPrimaryKey: false, nullable: false },
          ],
        })
      ).toThrow();

      expect(() =>
        buildCreateTableSql({
          tableName: 'evil',
          driver: 'postgres',
          columns: [
            { name: 'id', dataType: 'INT', isPrimaryKey: false, nullable: false, defaultValue: '0; DROP TABLE users' },
          ],
        })
      ).toThrow();
    });

    it('handles dialect-specific escapes, dollar-quoted strings, and MySQL # comments in assertSafeSqlExpression (NB-03)', () => {
      // MySQL backslash-escaped quote inside single-quoted string cannot hide breakout
      expect(() =>
        assertSafeSqlExpression("'\\''; DROP TABLE users; -- '", 'default', 'mysql')
      ).toThrow();
      expect(() =>
        assertSafeSqlExpression("'\\''", 'default', 'mysql')
      ).not.toThrow();

      // MySQL # single-line comment outside strings is rejected, inside string is allowed
      expect(() =>
        assertSafeSqlExpression('0 # injected comment', 'default', 'mysql')
      ).toThrow();
      expect(() =>
        assertSafeSqlExpression("'color #fff'", 'default', 'mysql')
      ).not.toThrow();

      // PostgreSQL E'...' escape string breakout rejected, escaped quote inside allowed
      expect(() =>
        assertSafeSqlExpression("E'\\''; DROP TABLE users; -- '", 'default', 'postgres')
      ).toThrow();
      expect(() =>
        assertSafeSqlExpression("E'O\\'Brien'", 'default', 'postgres')
      ).not.toThrow();

      // PostgreSQL dollar-quoted strings: valid closed literal allowed, unterminated or trailing injection rejected
      expect(() =>
        assertSafeSqlExpression('$$safe; -- value$$', 'default', 'postgres')
      ).not.toThrow();
      expect(() =>
        assertSafeSqlExpression('$tag$safe; value$tag$', 'default', 'postgres')
      ).not.toThrow();
      expect(() =>
        assertSafeSqlExpression('$$unterminated', 'default', 'postgres')
      ).toThrow();
      expect(() =>
        assertSafeSqlExpression('$$ok$$; DROP TABLE users', 'default', 'postgres')
      ).toThrow();
    });

    it('tracks quoted identifiers and rejects apostrophe breakout or unterminated identifiers (NB-10)', () => {
      // Double-quoted identifiers with apostrophe cannot enter single-quote mode to hide breakout
      for (const drv of ['postgres', 'sqlite', 'duckdb', 'mssql', 'mysql', undefined]) {
        expect(() =>
          assertSafeSqlExpression(`"a'"); DROP TABLE users; -- '`, 'default', drv)
        ).toThrow();
        expect(() =>
          assertSafeSqlExpression(`"a""'"); DROP TABLE users; -- '`, 'default', drv)
        ).toThrow();
        expect(() =>
          assertSafeSqlExpression(`"unterminated`, 'default', drv)
        ).toThrow();
        // Valid double-quoted identifiers containing apostrophes and escaped double quotes
        expect(() =>
          assertSafeSqlExpression(`"user's_col"`, 'default', drv)
        ).not.toThrow();
        expect(() =>
          assertSafeSqlExpression(`"a""'b"`, 'default', drv)
        ).not.toThrow();
      }

      // MySQL double-quoted ambiguous backslash-quote rejected for ANSI_QUOTES safety
      expect(() =>
        assertSafeSqlExpression(`"a\\"); DROP TABLE users; -- "`, 'default', 'mysql')
      ).toThrow();
      expect(() =>
        assertSafeSqlExpression(`"a\\""; DROP TABLE users; -- "`, 'default', 'mysql')
      ).toThrow();
      expect(() =>
        assertSafeSqlExpression(`"a\\\\"); DROP TABLE users; -- "`, 'default', 'mysql')
      ).toThrow();

      // Backtick-quoted identifiers in MySQL / MariaDB / SQLite
      for (const drv of ['mysql', 'mariadb', 'sqlite']) {
        expect(() =>
          assertSafeSqlExpression("`a'`); DROP TABLE users; -- '", 'default', drv)
        ).toThrow();
        expect(() =>
          assertSafeSqlExpression("`a'`); DROP TABLE users; -- `", 'default', drv)
        ).toThrow();
        expect(() =>
          assertSafeSqlExpression("`a``'`); DROP TABLE users; -- '", 'default', drv)
        ).toThrow();
        expect(() =>
          assertSafeSqlExpression("`unterminated", 'default', drv)
        ).toThrow();
        // Valid backtick identifiers with apostrophes and escaped backticks
        expect(() =>
          assertSafeSqlExpression("`user's_col`", 'default', drv)
        ).not.toThrow();
        expect(() =>
          assertSafeSqlExpression("`a``'b`", 'default', drv)
        ).not.toThrow();
      }

      // Bracketed identifiers [...] in MSSQL (with ]] escaping) and SQLite
      for (const drv of ['mssql', 'sqlite']) {
        expect(() =>
          assertSafeSqlExpression("[a']); DROP TABLE users; -- ]", 'default', drv)
        ).toThrow();
        expect(() =>
          assertSafeSqlExpression("[a']); DROP TABLE users; -- '", 'default', drv)
        ).toThrow();
        expect(() =>
          assertSafeSqlExpression("[unterminated", 'default', drv)
        ).toThrow();
        // Valid bracketed identifier containing apostrophe
        expect(() =>
          assertSafeSqlExpression("[user's_col]", 'default', drv)
        ).not.toThrow();
      }
      // MSSQL ]] escape inside [...] containing apostrophe
      expect(() =>
        assertSafeSqlExpression("[a]]']); DROP TABLE users; -- '", 'default', 'mssql')
      ).toThrow();
      expect(() =>
        assertSafeSqlExpression("[a]]'b]", 'default', 'mssql')
      ).not.toThrow();

      // PostgreSQL / DuckDB array subscripts [...] with strings containing ']' remain valid
      expect(() =>
        assertSafeSqlExpression(`(ARRAY['a]', 'b'])[1]`, 'default', 'postgres')
      ).not.toThrow();

      // End-to-end check in buildCreateTableSql across dialects
      expect(() =>
        buildCreateTableSql({
          tableName: 'evil',
          driver: 'postgres',
          columns: [
            { name: 'id', dataType: 'TEXT', isPrimaryKey: false, nullable: false, defaultValue: `"a'"); DROP TABLE users; -- '` },
          ],
        })
      ).toThrow();
      expect(() =>
        buildCreateTableSql({
          tableName: 'evil',
          driver: 'mysql',
          columns: [
            { name: 'id', dataType: 'VARCHAR(32)', isPrimaryKey: false, nullable: false, defaultValue: "`a'`); DROP TABLE users; -- '" },
          ],
        })
      ).toThrow();
      expect(() =>
        buildCreateTableSql({
          tableName: 'evil',
          driver: 'mssql',
          columns: [
            { name: 'id', dataType: 'NVARCHAR(32)', isPrimaryKey: false, nullable: false, defaultValue: "[a']); DROP TABLE users; -- '" },
          ],
        })
      ).toThrow();
    });
  });
});

describe('Phase 1 regression fixes', () => {
  it('formatSqlLiteral emits N prefix, CURRENT_TIMESTAMP, and NULL for non-finite numbers on MSSQL', () => {
    expect(formatSqlLiteral('สวัสดี', 'mssql', 'nvarchar')).toBe("N'สวัสดี'");
    expect(formatSqlLiteral('NOW()', 'mssql', 'datetime2')).toBe('CURRENT_TIMESTAMP');
    expect(formatSqlLiteral(Infinity, 'postgres', 'double precision')).toBe('NULL');
    expect(formatSqlLiteral(-Infinity, 'mssql', 'float')).toBe('NULL');
  });

  it('buildInsertSql preserves explicit null/empty values for *_id and *id non-PK columns', () => {
    const sql = buildInsertSql({
      driver: 'postgres',
      tableName: 'categories',
      columns: [
        { name: 'id', data_type: 'integer', is_primary_key: true, is_auto_increment: true, nullable: false },
        { name: 'parent_id', data_type: 'integer', is_primary_key: false, nullable: true },
        { name: 'uuid', data_type: 'text', is_primary_key: false, nullable: true },
      ],
      values: { id: null, parent_id: null, uuid: '' },
    });
    expect(sql).toBe('INSERT INTO "categories" ("parent_id", "uuid") VALUES (NULL, \'\');');
  });

  it('buildAddConstraintSql rejects SQL injection in CHECK expression', () => {
    expect(() =>
      buildAddConstraintSql({
        driver: 'postgres',
        tableName: 'users',
        name: 'chk_age',
        type: 'CHECK',
        expression: '1=1); DROP TABLE users; --',
      })
    ).toThrow();
  });
});
});

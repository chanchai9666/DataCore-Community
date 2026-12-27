import { describe, expect, it } from 'vitest';
import {
  buildAddForeignKeySql,
  buildDropForeignKeySql,
  buildSqliteCreateTableFromColumns,
} from './constraints';

describe('constraints SQL hardening', () => {
  it('rejects unsafe column type, defaultValue, checkConstraint, and collation in SQLite rebuild', () => {
    expect(() =>
      buildSqliteCreateTableFromColumns({
        tempTableName: 't_tmp',
        driver: 'sqlite',
        columns: [{ name: 'a', type: 'TEXT); DROP TABLE users; --' }],
      })
    ).toThrow();

    expect(() =>
      buildSqliteCreateTableFromColumns({
        tempTableName: 't_tmp',
        driver: 'sqlite',
        columns: [{ name: 'a', type: 'TEXT', defaultValue: "'x'; DROP TABLE users; --" }],
      })
    ).toThrow();

    expect(() =>
      buildSqliteCreateTableFromColumns({
        tempTableName: 't_tmp',
        driver: 'sqlite',
        columns: [{ name: 'a', type: 'TEXT', checkConstraint: '1=1); DROP TABLE users; --' }],
      })
    ).toThrow();

    expect(() =>
      buildSqliteCreateTableFromColumns({
        tempTableName: 't_tmp',
        driver: 'sqlite',
        columns: [{ name: 'a', type: 'TEXT', collation: 'NOCASE; DROP TABLE users' }],
      })
    ).toThrow();
  });

  it('rejects invalid referential actions in add/drop FK builders', () => {
    expect(() =>
      buildAddForeignKeySql({
        tableName: 'orders',
        driver: 'postgres',
        columns: ['user_id'],
        foreignTable: 'users',
        foreignColumns: ['id'],
        onDelete: 'CASCADE; DROP TABLE users',
      })
    ).toThrow();

    expect(() =>
      buildDropForeignKeySql({
        tableName: 'orders',
        driver: 'sqlite',
        constraintName: 'fk_orders_user',
        existingColumns: [{ name: 'id', type: 'INTEGER', isPrimaryKey: true }],
        remainingForeignKeys: [
          {
            name: 'fk_other',
            columnNames: ['org_id'],
            foreignTableName: 'orgs',
            foreignColumnNames: ['id'],
            onUpdate: 'SET NULL; DROP TABLE orgs',
          },
        ],
      })
    ).toThrow();
  });
});

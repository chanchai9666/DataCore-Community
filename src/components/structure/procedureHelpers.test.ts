import { describe, it, expect } from 'vitest';
import {
  buildCreateProcedureTemplate,
  buildDropProcedureSql,
  buildEditProcedureSql,
  buildExecuteProcedureSql,
  isProcedureSupportedForDriver,
} from './procedureHelpers';
import type { RoutineParameter, ServerCapabilities } from '../../types/db';

const makeCaps = (overrides: Partial<ServerCapabilities> = {}): ServerCapabilities => ({
  hasInformationSchema: true,
  hasRoutinesAndTriggers: true,
  hasViews: true,
  hasPgProkind: true,
  hasPgPartitionedTables: true,
  hasMssqlSequences: true,
  hasOffsetFetch: true,
  hasExplainJson: true,
  supportsUtf8mb4: true,
  ...overrides,
});

describe('procedureHelpers', () => {
  it('checks driver and server capability support accurately', () => {
    expect(isProcedureSupportedForDriver('sqlite')).toBe(false);
    expect(isProcedureSupportedForDriver('duckdb')).toBe(false);
    expect(isProcedureSupportedForDriver('mysql')).toBe(true);
    expect(isProcedureSupportedForDriver('mariadb')).toBe(true);
    expect(isProcedureSupportedForDriver('mssql')).toBe(true);
    expect(isProcedureSupportedForDriver('postgres', makeCaps({ hasPgProkind: true }))).toBe(true);
    expect(isProcedureSupportedForDriver('postgres', makeCaps({ hasPgProkind: false }))).toBe(false);
    expect(
      isProcedureSupportedForDriver('mysql', makeCaps({ hasRoutinesAndTriggers: false }))
    ).toBe(false);
  });

  it('builds dialect-specific CREATE templates', () => {
    const mysqlTpl = buildCreateProcedureTemplate({
      driver: 'mysql',
      databaseName: 'employess',
      procedureName: 'get_emp',
    });
    expect(mysqlTpl).toContain('DELIMITER $$');
    expect(mysqlTpl).toContain('CREATE PROCEDURE `employess`.`get_emp`');
    expect(mysqlTpl).toContain('DELIMITER ;');

    const pgTpl = buildCreateProcedureTemplate({
      driver: 'postgres',
      schemaName: 'public',
      procedureName: 'sync_data',
    });
    expect(pgTpl).toContain('CREATE OR REPLACE PROCEDURE "public"."sync_data"');

    const mssqlTpl = buildCreateProcedureTemplate({
      driver: 'mssql',
      schemaName: 'Sales.dbo',
      procedureName: 'sp_sync',
    });
    expect(mssqlTpl).toContain('CREATE OR ALTER PROCEDURE [Sales].[dbo].[sp_sync]');
  });

  it('converts DDL to re-runnable Edit SQL per dialect', () => {
    expect(
      buildEditProcedureSql({
        ddl: 'CREATE PROCEDURE public.my_proc() LANGUAGE plpgsql AS $$ BEGIN END; $$',
        driver: 'postgres',
        procedureName: 'my_proc',
      })
    ).toMatch(/^CREATE OR REPLACE PROCEDURE/);

    expect(
      buildEditProcedureSql({
        ddl: 'CREATE PROCEDURE dbo.sp_test AS BEGIN SELECT 1; END',
        driver: 'mssql',
        procedureName: 'sp_test',
      })
    ).toMatch(/^CREATE OR ALTER PROCEDURE/);

    const mysqlEdit = buildEditProcedureSql({
      ddl: 'CREATE PROCEDURE `sp_test`() BEGIN SELECT 1; END',
      driver: 'mysql',
      databaseName: 'employess',
      procedureName: 'sp_test',
    });
    expect(mysqlEdit).toContain('DELIMITER $$');
    expect(mysqlEdit).toContain('DROP PROCEDURE IF EXISTS `employess`.`sp_test`$$');
    expect(mysqlEdit).toContain('DELIMITER ;');
  });

  it('builds DROP PROCEDURE SQL with PostgreSQL overload signature and CASCADE', () => {
    expect(
      buildDropProcedureSql({
        procedureName: 'calc',
        schemaName: 'public',
        driver: 'postgres',
        identityArgs: 'integer, text',
        cascade: true,
      })
    ).toBe('DROP PROCEDURE IF EXISTS "public"."calc"(integer, text) CASCADE;');

    expect(
      buildDropProcedureSql({
        procedureName: 'get_emp',
        databaseName: 'employess',
        driver: 'mysql',
      })
    ).toBe('DROP PROCEDURE IF EXISTS `employess`.`get_emp`;');

    expect(
      buildDropProcedureSql({
        procedureName: 'sp_run',
        schemaName: 'Sales.dbo',
        driver: 'mssql',
      })
    ).toBe('DROP PROCEDURE IF EXISTS [Sales].[dbo].[sp_run];');
  });

  it('builds CALL / EXEC SQL with IN, OUT, INOUT, NULL, and escaping', () => {
    const mysqlParams: RoutineParameter[] = [
      { name: 'p_name', dataType: 'varchar(100)', mode: 'IN', ordinalPosition: 1 },
      { name: 'p_limit', dataType: 'int', mode: 'IN', ordinalPosition: 2 },
      { name: 'p_total', dataType: 'int', mode: 'OUT', ordinalPosition: 3 },
    ];
    const mysqlCall = buildExecuteProcedureSql({
      procedureName: 'find_emp',
      databaseName: 'employess',
      driver: 'mysql',
      parameters: mysqlParams,
      values: {
        p_name: { value: "O'Reilly", isNull: false },
        p_limit: { value: '10', isNull: false },
        p_total: { value: '', isNull: true },
      },
    });
    expect(mysqlCall).toContain('SET @p_total = NULL;');
    expect(mysqlCall).toContain("CALL `employess`.`find_emp`('O''Reilly', 10, @p_total);");
    expect(mysqlCall).toContain('SELECT @p_total AS `p_total`;');

    const mssqlParams: RoutineParameter[] = [
      { name: '@id', dataType: 'int', mode: 'IN', ordinalPosition: 1 },
      { name: '@msg', dataType: 'nvarchar(100)', mode: 'INOUT', ordinalPosition: 2 },
    ];
    const mssqlExec = buildExecuteProcedureSql({
      procedureName: 'sp_greet',
      schemaName: 'dbo',
      driver: 'mssql',
      parameters: mssqlParams,
      values: {
        '@id': { value: '', isNull: true },
        '@msg': { value: 'hi', isNull: false },
      },
    });
    expect(mssqlExec).toContain("DECLARE @dc_out_msg nvarchar(100) = N'hi';");
    expect(mssqlExec).toContain('EXEC [dbo].[sp_greet] @id = NULL, @msg = @dc_out_msg OUTPUT;');
    expect(mssqlExec).toContain('SELECT @dc_out_msg AS [msg];');
  });

  it('rejects unsafe identityArgs in buildDropProcedureSql', () => {
    expect(() =>
      buildDropProcedureSql({
        procedureName: 'my_proc',
        driver: 'postgres',
        identityArgs: 'integer); DROP TABLE users; --',
      })
    ).toThrow();

    expect(
      buildDropProcedureSql({
        procedureName: 'my_proc',
        driver: 'postgres',
        identityArgs: 'integer, text',
      })
    ).toBe('DROP PROCEDURE IF EXISTS "my_proc"(integer, text);');
  });

  it('sanitizes MSSQL parameter names and validates dataType in buildExecuteProcedureSql', () => {
    expect(() =>
      buildExecuteProcedureSql({
        procedureName: 'sp_test',
        driver: 'mssql',
        parameters: [
          { name: '@p1', mode: 'OUT', dataType: 'INT; DROP TABLE users; --', ordinalPosition: 1 },
        ],
        values: {},
      })
    ).toThrow();

    const sql = buildExecuteProcedureSql({
      procedureName: 'sp_test',
      driver: 'mssql',
      parameters: [
        { name: '@bad;name', mode: 'IN', dataType: 'INT', ordinalPosition: 1 },
      ],
      values: { '@bad;name': { value: '7', isNull: false } },
    });
    expect(sql).toContain('@bad_name = 7');
    expect(sql).not.toContain(';name');
  });
});

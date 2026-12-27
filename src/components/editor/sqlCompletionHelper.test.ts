import { describe, it, expect } from 'vitest';
import { EditorState } from '@codemirror/state';
import { MySQL, schemaCompletionSource } from '@codemirror/lang-sql';
import {
  resolveEffectiveSchemaName,
  buildEditorSqlSchema,
  extractReferencedTables,
  extractReferencedSchemas,
  createReferencedColumnCompletion,
  type SqlCompletionContext,
} from './sqlCompletionHelper';

function makeCompletionContext(
  doc: string,
  pos = doc.length,
  explicit = false,
  useSqlLanguage = false
): SqlCompletionContext {
  const state = EditorState.create({
    doc,
    extensions: useSqlLanguage ? [MySQL.language] : [],
  });
  return {
    state,
    pos,
    explicit,
    matchBefore(expr: RegExp) {
      const line = state.doc.lineAt(pos);
      const slice = line.text.slice(0, pos - line.from);
      const m = slice.match(new RegExp(`(?:${expr.source})$`, expr.flags.replace('g', '')));
      if (!m || m.index === undefined) return null;
      return { from: line.from + m.index, to: pos, text: m[0] };
    },
  };
}

describe('sqlCompletionHelper', () => {
  describe('resolveEffectiveSchemaName', () => {
    it('falls back to tab.databaseName and activeContext.databaseName for MySQL/MariaDB', () => {
      expect(
        resolveEffectiveSchemaName('mariadb', undefined, 'employees', undefined, 'POS')
      ).toBe('employees');

      expect(
        resolveEffectiveSchemaName(
          'mysql',
          undefined,
          undefined,
          { databaseName: 'employees', source: 'explorer' },
          'POS'
        )
      ).toBe('employees');

      expect(
        resolveEffectiveSchemaName('mysql', undefined, undefined, undefined, 'default_db')
      ).toBe('default_db');
    });

    it('uses schemaName only for Postgres/MSSQL/DuckDB', () => {
      expect(
        resolveEffectiveSchemaName('postgres', undefined, 'mydb', {
          databaseName: 'mydb',
          schemaName: 'analytics',
          source: 'explorer',
        })
      ).toBe('analytics');

      expect(
        resolveEffectiveSchemaName('postgres', 'public', 'mydb', undefined, 'mydb')
      ).toBe('public');
    });
  });

  describe('buildEditorSqlSchema', () => {
    it('builds nested SQLNamespace combining schemaTree databases and schemaMap', () => {
      const sqlSchema = buildEditorSqlSchema({
        connectionId: 'conn-1',
        effectiveSchemaName: 'employees',
        schemaMap: {
          employees: ['emp_no', 'first_name', 'last_name'],
          salaries: ['emp_no', 'salary', 'from_date'],
        },
        schemaTree: [
          {
            name: 'POS',
            node_type: 'database',
            children: [
              {
                name: 'orders',
                node_type: 'table',
              },
            ],
          },
          {
            name: 'employees',
            node_type: 'database',
            children: [
              { name: 'departments', node_type: 'table' },
              { name: 'employees', node_type: 'table' },
            ],
          },
        ],
        tableColumnsMap: {
          'conn-1:POS::orders': {
            loading: false,
            columns: [
              {
                name: 'order_id',
                dataType: 'int',
                isNullable: false,
                defaultValue: null,
                isPrimaryKey: true,
                ordinalPosition: 1,
              },
            ],
          },
        },
      });

      expect(sqlSchema).toEqual({
        POS: {
          orders: ['order_id'],
        },
        employees: {
          departments: [],
          employees: ['emp_no', 'first_name', 'last_name'],
          salaries: ['emp_no', 'salary', 'from_date'],
        },
      });
    });

    it('allows CodeMirror schemaCompletionSource to suggest `employees` when typing WHERE emp', () => {
      const sqlSchema = buildEditorSqlSchema({
        connectionId: 'conn-1',
        effectiveSchemaName: 'employees',
        schemaMap: {
          employees: ['emp_no', 'first_name'],
          salaries: ['emp_no', 'salary'],
        },
      });

      const doc =
        'SELECT `employees`.`emp_no`, `salaries`.`salary`\n' +
        'FROM `employees`.`employees`\n' +
        'INNER JOIN `employees`.`salaries` ON `employees`.`emp_no` = `salaries`.`emp_no`\n' +
        'WHERE emp';
      const source = schemaCompletionSource({
        dialect: MySQL,
        schema: sqlSchema,
        defaultSchema: 'employees',
      });
      const result = source(
        makeCompletionContext(doc, doc.length, false, true) as unknown as Parameters<typeof source>[0]
      );
      const labels = result && 'options' in result ? result.options.map((o) => o.label) : [];
      expect(labels).toContain('employees');
      expect(labels).toContain('salaries');
    });
  });

  describe('extractReferencedTables & createReferencedColumnCompletion', () => {
    it('extracts backtick-qualified and unqualified tables with optional aliases from FROM and JOIN', () => {
      const sql =
        'SELECT * FROM `employees`.`employees` INNER JOIN `employees`.`salaries` s ON 1=1 LEFT JOIN departments AS d ON 1=1';
      expect(extractReferencedTables(sql)).toEqual([
        { schema: 'employees', table: 'employees', alias: undefined },
        { schema: 'employees', table: 'salaries', alias: 's' },
        { table: 'departments', alias: 'd' },
      ]);
    });

    it('suggests emp_no from referenced FROM/JOIN tables when typing WHERE emp', () => {
      const sqlSchema = buildEditorSqlSchema({
        connectionId: 'conn-1',
        effectiveSchemaName: 'employees',
        schemaMap: {
          employees: ['emp_no', 'first_name'],
          salaries: ['emp_no', 'salary'],
        },
      });

      const doc =
        'SELECT `employees`.`emp_no`, `salaries`.`salary`\n' +
        'FROM `employees`.`employees`\n' +
        'INNER JOIN `employees`.`salaries` ON `employees`.`emp_no` = `salaries`.`emp_no`\n' +
        'WHERE emp';
      const source = createReferencedColumnCompletion(sqlSchema, 'employees');
      const result = source(makeCompletionContext(doc));
      const labels = result && 'options' in result ? result.options.map((o) => o.label) : [];
      expect(labels).toContain('emp_no');
      expect(labels).toContain('salary');
    });

    it('suggests columns when database and table share the same name (employees.)', () => {
      const sqlSchema = buildEditorSqlSchema({
        connectionId: 'conn-1',
        effectiveSchemaName: 'employees',
        schemaMap: {
          employees: ['emp_no', 'birth_date', 'first_name'],
          salaries: ['emp_no', 'salary'],
        },
      });

      const doc =
        'SELECT\n' +
        '  employees.\n' +
        'FROM `employees`.`employees`\n' +
        'INNER JOIN `employees`.`salaries` ON `employees`.`emp_no` = `salaries`.`emp_no`';
      const cursorPos = doc.indexOf('employees.') + 'employees.'.length;
      const source = createReferencedColumnCompletion(sqlSchema, 'employees');
      const result = source(makeCompletionContext(doc, cursorPos));
      const labels = result && 'options' in result ? result.options.map((o) => o.label) : [];
      expect(labels).toEqual(['emp_no', 'birth_date', 'first_name']);
      expect(result && 'from' in result ? result.from : undefined).toBe(cursorPos);
    });

    it('suggests columns with partial prefix after colliding qualifier (employees.emp)', () => {
      const sqlSchema = buildEditorSqlSchema({
        connectionId: 'conn-1',
        effectiveSchemaName: 'employees',
        schemaMap: {
          employees: ['emp_no', 'first_name'],
        },
      });

      const doc = 'SELECT employees.emp FROM `employees`.`employees`';
      const cursorPos = doc.indexOf('employees.emp') + 'employees.emp'.length;
      const source = createReferencedColumnCompletion(sqlSchema, 'employees');
      const result = source(makeCompletionContext(doc, cursorPos));
      const labels = result && 'options' in result ? result.options.map((o) => o.label) : [];
      expect(labels).toEqual(['emp_no', 'first_name']);
      expect(result && 'from' in result ? result.from : undefined).toBe(cursorPos - 3);
    });

    it('does not duplicate 2-part qualifiers (`employees`.`employees`.) or non-colliding tables (salaries.)', () => {
      const sqlSchema = buildEditorSqlSchema({
        connectionId: 'conn-1',
        effectiveSchemaName: 'employees',
        schemaMap: {
          employees: ['emp_no'],
          salaries: ['emp_no', 'salary'],
        },
      });
      const source = createReferencedColumnCompletion(sqlSchema, 'employees');

      const doc2Part = 'SELECT * FROM `employees`.`employees` WHERE `employees`.`employees`.emp';
      expect(source(makeCompletionContext(doc2Part))).toBeNull();

      const docNonColliding = 'SELECT salaries. FROM `employees`.`salaries`';
      const cursorSalaries = docNonColliding.indexOf('salaries.') + 'salaries.'.length;
      expect(source(makeCompletionContext(docNonColliding, cursorSalaries))).toBeNull();
    });

    it('merges namespaceSchemas so employees. suggests columns even when schemaMap and effectiveSchemaName are empty', () => {
      const sqlSchema = buildEditorSqlSchema({
        connectionId: 'conn-1',
        effectiveSchemaName: undefined,
        schemaMap: {},
        namespaceSchemas: {
          employees: {
            employees: ['emp_no', 'birth_date', 'first_name'],
            salaries: ['emp_no', 'salary'],
          },
        },
        schemaTree: [
          {
            name: 'employees',
            node_type: 'database',
            children: [
              { name: 'employees', node_type: 'table' },
              { name: 'salaries', node_type: 'table' },
            ],
          },
        ],
      });

      const doc =
        'SELECT\n  employees.\nFROM `employees`.`employees`\nINNER JOIN `employees`.`salaries` ON `employees`.`emp_no` = `salaries`.`emp_no`';
      expect(extractReferencedSchemas(doc)).toEqual(['employees']);

      const cursorPos = doc.indexOf('employees.') + 'employees.'.length;
      const source = createReferencedColumnCompletion(sqlSchema, undefined);
      const result = source(makeCompletionContext(doc, cursorPos));
      const labels = result && 'options' in result ? result.options.map((o) => o.label) : [];
      expect(labels).toEqual(['emp_no', 'birth_date', 'first_name']);

      // Also works for non-colliding table (`salaries.`) and unprefixed table (`salar`) when defaultSchema is undefined
      const docSalariesDot =
        'SELECT\n  salaries.\nFROM `employees`.`employees`\nINNER JOIN `employees`.`salaries` ON `employees`.`emp_no` = `salaries`.`emp_no`';
      const salDotPos = docSalariesDot.indexOf('salaries.') + 'salaries.'.length;
      const salDotRes = source(makeCompletionContext(docSalariesDot, salDotPos));
      const salDotLabels = salDotRes && 'options' in salDotRes ? salDotRes.options.map((o) => o.label) : [];
      expect(salDotLabels).toEqual(['emp_no', 'salary']);

      const docSalar =
        'SELECT\n  salar\nFROM `employees`.`employees`\nINNER JOIN `employees`.`salaries` ON `employees`.`emp_no` = `salaries`.`emp_no`';
      const salarPos = docSalar.indexOf('salar') + 'salar'.length;
      const salarRes = source(makeCompletionContext(docSalar, salarPos));
      const salarLabels = salarRes && 'options' in salarRes ? salarRes.options.map((o) => o.label) : [];
      expect(salarLabels).toContain('salaries');
      expect(salarLabels).toContain('salary');
    });

    it('suggests columns for table aliases (s.)', () => {
      const sqlSchema = buildEditorSqlSchema({
        connectionId: 'conn-1',
        effectiveSchemaName: 'employees',
        schemaMap: {
          salaries: ['emp_no', 'salary'],
        },
      });

      const doc = 'SELECT s. FROM `employees`.`salaries` s';
      const cursorPos = doc.indexOf('s.') + 's.'.length;
      const source = createReferencedColumnCompletion(sqlSchema, 'employees');
      const result = source(makeCompletionContext(doc, cursorPos));
      const labels = result && 'options' in result ? result.options.map((o) => o.label) : [];
      expect(labels).toEqual(['emp_no', 'salary']);
    });
  });
});

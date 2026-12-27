import type { SQLNamespace } from '@codemirror/lang-sql';
import type { EditorState } from '@codemirror/state';
import { unquoteIdentifier } from '../../api/queryBuilder';
import {
  resolveEffectiveSchemaName,
  buildEditorSqlSchema,
  extractReferencedTables as extractReferencedTablesDetailed,
  extractReferencedSchemas,
  type ReferencedTableRef,
} from './sqlIntelligence';

export function extractReferencedTables(sqlText: string, driver?: string): ReferencedTableRef[] {
  return extractReferencedTablesDetailed(sqlText, driver).map(({ schema, table, alias }) => ({
    ...(schema !== undefined ? { schema } : {}),
    table,
    alias,
  }));
}

export {
  resolveEffectiveSchemaName,
  buildEditorSqlSchema,
  extractReferencedSchemas,
  type ReferencedTableRef,
};

export interface SqlCompletionOption {
  label: string;
  type?: string;
  detail?: string;
  boost?: number;
}

export interface SqlCompletionContext {
  state: EditorState;
  pos: number;
  explicit: boolean;
  matchBefore: (expr: RegExp) => { from: number; to: number; text: string } | null;
}

export interface SqlCompletionResult {
  from: number;
  to?: number;
  options: readonly SqlCompletionOption[];
  validFor?: RegExp;
}

export type SqlCompletionSource = (
  context: SqlCompletionContext
) => SqlCompletionResult | null | Promise<SqlCompletionResult | null>;

function sliceCurrentStatement(doc: string, pos: number): string {
  const before = doc.lastIndexOf(';', Math.max(0, pos - 1));
  const after = doc.indexOf(';', pos);
  const start = before === -1 ? 0 : before + 1;
  const end = after === -1 ? doc.length : after;
  return doc.slice(start, end);
}

function getObjectValueCaseInsensitive<T>(
  obj: Record<string, T> | undefined,
  target: string
): T | undefined {
  if (!obj) return undefined;
  if (Object.prototype.hasOwnProperty.call(obj, target)) {
    return obj[target];
  }
  const lower = target.toLowerCase();
  for (const [key, val] of Object.entries(obj)) {
    if (key.toLowerCase() === lower) {
      return val;
    }
  }
  return undefined;
}

function lookupColumnsInNamespace(
  sqlSchema: SQLNamespace,
  ref: ReferencedTableRef,
  defaultSchema?: string
): string[] {
  if (Array.isArray(sqlSchema) || typeof sqlSchema !== 'object') return [];
  const root = sqlSchema as Record<string, unknown>;

  if (ref.schema) {
    const schemaObj = getObjectValueCaseInsensitive(root, ref.schema);
    if (schemaObj && typeof schemaObj === 'object' && !Array.isArray(schemaObj)) {
      const cols = getObjectValueCaseInsensitive(schemaObj as Record<string, unknown>, ref.table);
      if (Array.isArray(cols)) {
        return cols.filter((c): c is string => typeof c === 'string');
      }
    }
  }

  if (defaultSchema) {
    const schemaObj = getObjectValueCaseInsensitive(root, defaultSchema);
    if (schemaObj && typeof schemaObj === 'object' && !Array.isArray(schemaObj)) {
      const cols = getObjectValueCaseInsensitive(schemaObj as Record<string, unknown>, ref.table);
      if (Array.isArray(cols)) {
        return cols.filter((c): c is string => typeof c === 'string');
      }
    }
  }

  const direct = getObjectValueCaseInsensitive(root, ref.table);
  if (Array.isArray(direct)) {
    return direct.filter((c): c is string => typeof c === 'string');
  }

  return [];
}

function hasNamespaceChild(sqlSchema: SQLNamespace, name: string): boolean {
  if (Array.isArray(sqlSchema) || typeof sqlSchema !== 'object') return false;
  const val = getObjectValueCaseInsensitive(sqlSchema as Record<string, unknown>, name);
  return Boolean(val && typeof val === 'object' && !Array.isArray(val));
}

const SINGLE_QUALIFIER_DOT_REGEX =
  /(?:^|[\s,(=(<>!+\-*/])(`[^`]+`|"[^"]+"|\[[^\]]+\]|[A-Za-z_][\w$]*)\s*\.\s*(?:(`|")([A-Za-z_][\w$]*)?|([A-Za-z_][\w$]*))?$/;

interface QualifierDotMatch {
  qualifier: string;
  from: number;
}

function matchSingleQualifierDot(context: SqlCompletionContext): QualifierDotMatch | null {
  const lookbackStart = Math.max(0, context.pos - 200);
  const slice = context.state.sliceDoc(lookbackStart, context.pos);
  const m = slice.match(SINGLE_QUALIFIER_DOT_REGEX);
  if (!m) return null;

  const qualifier = unquoteIdentifier(m[1]);
  if (!qualifier) return null;

  const partial = m[3] ?? m[4] ?? '';
  return {
    qualifier,
    from: context.pos - partial.length,
  };
}

/**
 * Compatibility adapter for existing callers/tests. New code should use `createSmartSqlCompletion`
 * via `createSqlEditorExtensions` from `./sqlIntelligence`.
 */
export function createReferencedColumnCompletion(
  sqlSchema: SQLNamespace,
  defaultSchema?: string
): SqlCompletionSource {
  return (context: SqlCompletionContext) => {
    const stmt = sliceCurrentStatement(context.state.doc.toString(), context.pos);
    const refs = extractReferencedTables(stmt);

    // 1. Check `<qualifier>.` (table alias or colliding db/table name)
    const dotMatch = matchSingleQualifierDot(context);
    if (dotMatch) {
      const qLower = dotMatch.qualifier.toLowerCase();
      const aliasRefs = refs.filter((r) => r.alias && r.alias.toLowerCase() === qLower);
      const isCollidingNamespace = hasNamespaceChild(sqlSchema, dotMatch.qualifier);
      const defaultSchemaLower = defaultSchema?.toLowerCase();
      const externalTableRefs = refs.filter(
        (r) =>
          r.table.toLowerCase() === qLower &&
          (!defaultSchemaLower || (r.schema && r.schema.toLowerCase() !== defaultSchemaLower))
      );

      if (aliasRefs.length === 0 && !isCollidingNamespace && externalTableRefs.length === 0) {
        return null;
      }

      const targetRefs: ReferencedTableRef[] = [...aliasRefs, ...externalTableRefs];
      if (isCollidingNamespace) {
        const matchingTableRefs = refs.filter((r) => r.table.toLowerCase() === qLower);
        if (matchingTableRefs.length > 0) {
          targetRefs.push(...matchingTableRefs);
        } else {
          targetRefs.push({ schema: defaultSchema || dotMatch.qualifier, table: dotMatch.qualifier });
        }
      }

      const seen = new Set<string>();
      const options: SqlCompletionOption[] = [];
      for (const ref of targetRefs) {
        const cols = lookupColumnsInNamespace(sqlSchema, ref, defaultSchema);
        for (const col of cols) {
          if (!seen.has(col)) {
            seen.add(col);
            options.push({
              label: col,
              type: 'property',
              detail: `${ref.table} (column)`,
              boost: 1,
            });
          }
        }
      }

      if (options.length === 0) {
        return null;
      }

      return {
        from: dotMatch.from,
        options,
        validFor: /^[A-Za-z_][\w$]*$/,
      };
    }

    // 2. Top-level unprefixed column completions from FROM / JOIN tables
    const word = context.matchBefore(/[A-Za-z_][\w$]*/);
    if (!word && !context.explicit) {
      return null;
    }

    const fromPos = word ? word.from : context.pos;
    if (fromPos > 0) {
      const prevChar = context.state.sliceDoc(fromPos - 1, fromPos);
      if (prevChar === '.' || prevChar === '`' || prevChar === '"') {
        return null;
      }
    }

    if (refs.length === 0) {
      return null;
    }

    const seen = new Set<string>();
    const options: SqlCompletionOption[] = [];
    const defaultSchemaLower = defaultSchema?.toLowerCase();
    for (const ref of refs) {
      if (!defaultSchemaLower || (ref.schema && ref.schema.toLowerCase() !== defaultSchemaLower)) {
        if (!seen.has(ref.table)) {
          seen.add(ref.table);
          options.push({
            label: ref.table,
            type: 'type',
            detail: ref.schema,
          });
        }
      }
      const cols = lookupColumnsInNamespace(sqlSchema, ref, defaultSchema);
      for (const col of cols) {
        if (!seen.has(col)) {
          seen.add(col);
          options.push({
            label: col,
            type: 'property',
            detail: ref.table,
          });
        }
      }
    }

    if (options.length === 0) {
      return null;
    }

    return {
      from: fromPos,
      options,
      validFor: /^[A-Za-z_][\w$]*$/,
    };
  };
}

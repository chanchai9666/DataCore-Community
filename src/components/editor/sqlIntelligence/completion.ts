import type { EditorState } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { unquoteIdentifier } from '../../../api/queryBuilder';
import type { SqlSnippet } from '../../../types/queryHistory';
import {
  analyzeSqlContext,
  type CteRef,
  type ReferencedTableRef,
} from './analyzer';
import {
  resolveCteColumns,
  type CatalogColumn,
  type SqlSchemaCatalog,
} from './catalog';
import { getDialectFunctions } from './dialect';
import { SQL_TEMPLATES } from './templates';

export interface SqlCompletionOption {
  label: string;
  type?: string;
  detail?: string;
  boost?: number;
  apply?: string | ((view: EditorView, completion: unknown, from: number, to: number) => void);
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

export interface SmartCompletionOptions {
  driver?: string;
  defaultSchema?: string;
  snippets?: readonly SqlSnippet[];
  connectionId?: string;
  tableUsageScores?: ReadonlyMap<string, number>;
}

const SINGLE_QUALIFIER_DOT_REGEX =
  /(?:^|[\s,(=(<>!+\-*/])(`[^`]+`|"[^"]+"|\[[^\]]+\]|[A-Za-z_][\w$]*)\s*\.\s*(?:(`|")([A-Za-z_][\w$]*)?|([A-Za-z_][\w$]*))?$/;

const GENERIC_NON_JOIN_COLUMNS = new Set([
  'created_at',
  'updated_at',
  'deleted_at',
  'status',
  'state',
  'name',
  'title',
  'description',
  'notes',
  'type',
  'amount',
  'total',
]);

function matchSingleQualifierDot(
  context: SqlCompletionContext
): { qualifier: string; from: number } | null {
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

function formatColumnDetail(col: CatalogColumn, tableName?: string): string | undefined {
  const parts: string[] = [];
  if (tableName) parts.push(tableName);
  if (col.dataType) parts.push(col.dataType);
  if (col.isPrimaryKey) parts.push('PK');
  return parts.length > 0 ? parts.join(' • ') : undefined;
}

function singularizeTableName(name: string): string {
  const lower = name.toLowerCase();
  if (lower.endsWith('ies') && lower.length > 4) return `${lower.slice(0, -3)}y`;
  if (
    lower.endsWith('ses') ||
    lower.endsWith('xes') ||
    lower.endsWith('ches') ||
    lower.endsWith('shes')
  ) {
    return lower.slice(0, -2);
  }
  if (lower.endsWith('s') && !lower.endsWith('ss') && lower.length > 2) {
    return lower.slice(0, -1);
  }
  return lower;
}

function isJoinKeyCandidate(col: CatalogColumn): boolean {
  const lower = col.name.toLowerCase();
  if (col.isPrimaryKey) return true;
  if (GENERIC_NON_JOIN_COLUMNS.has(lower)) return false;
  return (
    lower === 'id' ||
    lower.endsWith('_id') ||
    lower.endsWith('_no') ||
    lower.endsWith('_code') ||
    lower.endsWith('_key')
  );
}

function buildSmartJoinOnSuggestions(
  catalog: SqlSchemaCatalog,
  rightRef: ReferencedTableRef,
  earlierRefs: ReferencedTableRef[],
  ctes: CteRef[],
  defaultSchema?: string
): SqlCompletionOption[] {
  const resolveCols = (ref: ReferencedTableRef): CatalogColumn[] => {
    const cte = !ref.schema
      ? ctes.find((c) => c.name.toLowerCase() === ref.table.toLowerCase())
      : undefined;
    if (cte) return resolveCteColumns(cte, catalog, defaultSchema);
    return catalog.lookupTable(ref, defaultSchema)?.columns ?? [];
  };

  const rightCols = resolveCols(rightRef);
  const rightQualifier = rightRef.alias || rightRef.table;
  const rightLower = rightRef.table.toLowerCase();
  const rightSingular = singularizeTableName(rightRef.table);
  const suggestions: SqlCompletionOption[] = [];
  const seen = new Set<string>();
  const fks = catalog.getForeignKeys();

  const addSuggestion = (expr: string, boost: number, detail = 'Smart JOIN ON') => {
    if (!seen.has(expr)) {
      seen.add(expr);
      suggestions.push({
        label: expr,
        type: 'text',
        detail,
        boost,
      });
    }
  };

  for (const leftRef of earlierRefs) {
    const leftQualifier = leftRef.alias || leftRef.table;
    const leftLower = leftRef.table.toLowerCase();

    // 1. Real Foreign Key constraints (highest priority)
    for (const fk of fks) {
      if (fk.fromTable.toLowerCase() === rightLower && fk.toTable.toLowerCase() === leftLower) {
        addSuggestion(
          `${rightQualifier}.${fk.fromColumn} = ${leftQualifier}.${fk.toColumn}`,
          99,
          'FK JOIN ON'
        );
      } else if (
        fk.fromTable.toLowerCase() === leftLower &&
        fk.toTable.toLowerCase() === rightLower
      ) {
        addSuggestion(
          `${rightQualifier}.${fk.toColumn} = ${leftQualifier}.${fk.fromColumn}`,
          99,
          'FK JOIN ON'
        );
      }
    }

    const leftCols = resolveCols(leftRef);
    if (leftCols.length === 0 || rightCols.length === 0) continue;

    const leftSingular = singularizeTableName(leftRef.table);

    for (const rCol of rightCols) {
      const rLower = rCol.name.toLowerCase();
      for (const lCol of leftCols) {
        const lLower = lCol.name.toLowerCase();

        // 2. PK/FK convention: left.<right>_id = right.id or right.<left>_id = left.id
        if (
          (rLower === 'id' && lLower === `${rightSingular}_id`) ||
          (lLower === 'id' && rLower === `${leftSingular}_id`)
        ) {
          addSuggestion(`${rightQualifier}.${rCol.name} = ${leftQualifier}.${lCol.name}`, 96);
          continue;
        }

        // 3. Same key column name
        if (rLower === lLower && isJoinKeyCandidate(rCol)) {
          const score = rLower === 'id' ? 88 : 94;
          addSuggestion(`${rightQualifier}.${rCol.name} = ${leftQualifier}.${lCol.name}`, score);
        }
      }
    }
  }

  return suggestions
    .sort((a, b) => (b.boost ?? 0) - (a.boost ?? 0))
    .slice(0, 6);
}

/**
 * Creates a context-aware SQL completion source powered by `analyzeSqlContext` and `SqlSchemaCatalog`.
 */
export function createSmartSqlCompletion(
  catalog: SqlSchemaCatalog,
  options: SmartCompletionOptions = {}
): (context: SqlCompletionContext) => SqlCompletionResult | null {
  const { driver, defaultSchema, snippets, connectionId, tableUsageScores } = options;
  const dialectFunctions = getDialectFunctions(driver);

  return (context: SqlCompletionContext) => {
    const doc = context.state.doc.toString();
    const analysis = analyzeSqlContext(doc, context.pos, driver);
    if (analysis.inNonCode) {
      return null;
    }

    const cteByName = new Map<string, CteRef>();
    for (const cte of analysis.ctes) {
      cteByName.set(cte.name.toLowerCase(), cte);
    }

    // 1. Qualified `<qualifier>.` completion
    const dotMatch = matchSingleQualifierDot(context);
    if (dotMatch) {
      const qLower = dotMatch.qualifier.toLowerCase();
      const optionsOut: SqlCompletionOption[] = [];
      const seen = new Set<string>();

      const pushCol = (col: CatalogColumn, detail?: string, boost = 90) => {
        if (!seen.has(col.name)) {
          seen.add(col.name);
          optionsOut.push({
            label: col.name,
            type: 'property',
            detail,
            boost,
          });
        }
      };

      // 1a. Check CTEs / derived tables (by name or alias)
      for (const ref of analysis.tables) {
        const matchesAlias = ref.alias && ref.alias.toLowerCase() === qLower;
        const matchesTable = !ref.schema && ref.table.toLowerCase() === qLower;
        if (!matchesAlias && !matchesTable) continue;
        const cte = !ref.schema ? cteByName.get(ref.table.toLowerCase()) : undefined;
        if (cte) {
          for (const col of resolveCteColumns(cte, catalog, defaultSchema)) {
            pushCol(col, formatColumnDetail(col, `${cte.name} (CTE)`), 95);
          }
        }
      }
      const directCte = cteByName.get(qLower);
      if (directCte && optionsOut.length === 0) {
        for (const col of resolveCteColumns(directCte, catalog, defaultSchema)) {
          pushCol(col, formatColumnDetail(col, `${directCte.name} (CTE)`), 95);
        }
      }

      // 1b. Check referenced tables
      const aliasRefs = analysis.tables.filter(
        (r) => r.alias && r.alias.toLowerCase() === qLower
      );
      const matchingTableRefs = analysis.tables.filter(
        (r) => r.table.toLowerCase() === qLower
      );
      const targetRefs: ReferencedTableRef[] = [...aliasRefs, ...matchingTableRefs];

      for (const ref of targetRefs) {
        const entry = catalog.lookupTable(ref, defaultSchema);
        if (!entry) continue;
        for (const col of entry.columns) {
          pushCol(col, formatColumnDetail(col, entry.table), 90);
        }
      }

      // Fallback: direct table lookup in defaultSchema if not yet in FROM
      if (optionsOut.length === 0) {
        const directEntry = catalog.lookupTable(
          { schema: defaultSchema, table: dotMatch.qualifier },
          defaultSchema
        );
        if (directEntry) {
          for (const col of directEntry.columns) {
            pushCol(col, formatColumnDetail(col, directEntry.table), 88);
          }
        }
      }

      // 1c. Namespace (`schema.` or `db.`) -> list tables if no columns matched
      if (optionsOut.length === 0 && catalog.hasNamespace(dotMatch.qualifier)) {
        for (const tbl of catalog.listTables(dotMatch.qualifier)) {
          if (!seen.has(tbl.name)) {
            seen.add(tbl.name);
            optionsOut.push({
              label: tbl.name,
              type: 'type',
              detail: tbl.schema,
              boost: 85,
            });
          }
        }
      }

      if (optionsOut.length === 0) return null;
      return {
        from: dotMatch.from,
        options: optionsOut,
        validFor: /^[A-Za-z_][\w$]*$/,
      };
    }

    // 2. Unprefixed word completion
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

    const optionsOut: SqlCompletionOption[] = [];
    const seenLabels = new Set<string>();
    const pushOption = (opt: SqlCompletionOption) => {
      const key = `${opt.type || ''}:${opt.label}`;
      if (!seenLabels.has(key)) {
        seenLabels.add(key);
        optionsOut.push(opt);
      }
    };

    // 2a. `FROM` / `JOIN` / `INTO` / `UPDATE` -> tables, CTEs, namespaces only
    if (analysis.clause === 'from_join') {
      const fkRelatedTables = new Map<string, string>();
      if (analysis.isAfterJoinKeyword && analysis.tables.length > 0) {
        const fks = catalog.getForeignKeys();
        for (const ref of analysis.tables) {
          const refLower = ref.table.toLowerCase();
          for (const fk of fks) {
            if (fk.fromTable.toLowerCase() === refLower) {
              fkRelatedTables.set(fk.toTable.toLowerCase(), `FK → ${ref.table}`);
            } else if (fk.toTable.toLowerCase() === refLower) {
              fkRelatedTables.set(fk.fromTable.toLowerCase(), `FK → ${ref.table}`);
            }
          }
        }
      }

      for (const cte of analysis.ctes) {
        pushOption({ label: cte.name, type: 'type', detail: 'CTE', boost: 92 });
      }
      for (const tbl of catalog.listTables(defaultSchema)) {
        const lowerTbl = tbl.name.toLowerCase();
        const fkDetail = fkRelatedTables.get(lowerTbl);
        const historyBoost = tableUsageScores?.get(lowerTbl) ?? 0;
        pushOption({
          label: tbl.name,
          type: 'type',
          detail: fkDetail || tbl.schema,
          boost: fkDetail ? 95 : 85 + historyBoost,
        });
      }
      for (const ns of catalog.listNamespaces()) {
        pushOption({ label: ns, type: 'namespace', detail: 'schema', boost: 70 });
      }
      return optionsOut.length > 0
        ? { from: fromPos, options: optionsOut, validFor: /^[A-Za-z_][\w$]*$/ }
        : null;
    }

    // 2b. `INSERT INTO tbl (` or `UPDATE tbl SET <lhs>` -> DML target columns
    if (analysis.clause === 'insert_columns' || analysis.clause === 'set_lhs') {
      const dmlRefs = analysis.tables.filter((r) => r.role === 'dml');
      const targetRefs = dmlRefs.length > 0 ? dmlRefs : analysis.tables;
      for (const ref of targetRefs) {
        const entry = catalog.lookupTable(ref, defaultSchema);
        if (!entry) continue;
        for (const col of entry.columns) {
          pushOption({
            label: col.name,
            type: 'property',
            detail: formatColumnDetail(col, entry.table),
            boost: 92,
          });
        }
      }
      return optionsOut.length > 0
        ? { from: fromPos, options: optionsOut, validFor: /^[A-Za-z_][\w$]*$/ }
        : null;
    }

    // 2c. `JOIN ... ON` -> Smart JOIN ON suggestions first
    if (analysis.clause === 'join_on' && analysis.lastJoinTarget) {
      const earlier = analysis.tables.filter((r) => r !== analysis.lastJoinTarget);
      const joinSuggestions = buildSmartJoinOnSuggestions(
        catalog,
        analysis.lastJoinTarget,
        earlier,
        analysis.ctes,
        defaultSchema
      );
      for (const s of joinSuggestions) {
        pushOption(s);
      }
    }

    // 2d. Columns & aliases from tables / CTEs in scope
    for (const ref of analysis.tables) {
      const qualifierLabel = ref.alias || ref.table;
      pushOption({
        label: qualifierLabel,
        type: 'type',
        detail: ref.alias ? `alias → ${ref.table}` : ref.schema,
        boost: 75,
      });

      const cte = !ref.schema ? cteByName.get(ref.table.toLowerCase()) : undefined;
      if (cte) {
        for (const col of resolveCteColumns(cte, catalog, defaultSchema)) {
          pushOption({
            label: col.name,
            type: 'property',
            detail: formatColumnDetail(col, `${cte.name} (CTE)`),
            boost: 88,
          });
        }
        continue;
      }

      const entry = catalog.lookupTable(ref, defaultSchema);
      if (!entry) continue;
      for (const col of entry.columns) {
        pushOption({
          label: col.name,
          type: 'property',
          detail: formatColumnDetail(col, entry.table),
          boost: 85,
        });
      }
    }

    // 2e. Dialect SQL functions
    for (const fn of dialectFunctions) {
      pushOption({
        label: fn.name,
        type: 'function',
        detail: fn.signature,
        boost: 40,
      });
    }

    // 2f. Matching Saved Snippets
    if (snippets && snippets.length > 0) {
      for (const snip of snippets) {
        const matchesScope =
          !snip.scope ||
          snip.scope === 'global' ||
          (connectionId && snip.connectionId === connectionId);
        if (!matchesScope || !snip.sql) continue;
        pushOption({
          label: snip.title,
          type: 'text',
          detail: 'Snippet',
          apply: snip.sql,
          boost: 30,
        });
      }
    }

    // 2g. Interactive SQL templates
    if (
      analysis.clause === 'other' ||
      analysis.clause === 'select' ||
      analysis.clause === 'where_having'
    ) {
      for (const tmpl of SQL_TEMPLATES) {
        pushOption({
          label: tmpl.label,
          type: 'keyword',
          detail: tmpl.detail,
          apply: tmpl.apply,
          boost: 25,
        });
      }
    }

    if (optionsOut.length === 0) return null;
    return {
      from: fromPos,
      options: optionsOut,
      validFor: /^[A-Za-z_][\w$]*$/,
    };
  };
}

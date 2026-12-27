import type { Extension, Range } from '@codemirror/state';
import { Decoration, type DecorationSet, EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view';
import { unquoteIdentifier } from '../../../api/queryBuilder';
import { splitSqlStatementSpans } from '../../../api/sqlSplitter';
import { analyzeSqlContext } from './analyzer';
import { resolveCteColumns, type SqlSchemaCatalog } from './catalog';

export interface SqlDiagnostic {
  from: number;
  to: number;
  severity: 'error' | 'warning';
  message: string;
}

interface DiagToken {
  kind: 'word' | 'quoted_ident' | 'string' | 'comment' | 'punct' | 'other';
  text: string;
  upper: string;
  from: number;
  to: number;
  unclosed?: boolean;
}

function scanSpanTokens(sql: string, baseOffset: number, driver?: string): DiagToken[] {
  const lower = (driver || '').toLowerCase();
  const isMysql = lower.includes('mysql') || lower.includes('mariadb');
  const isMssql = lower.includes('mssql') || lower.includes('sqlserver') || lower === 'tds';
  const isSqlite = lower.includes('sqlite');
  const allowBackslash = !driver || isMysql;
  const allowDollarQuote = !driver || lower.includes('postgres') || lower.includes('duckdb');
  const allowBracketIdent = !driver || isMssql || isSqlite;

  const tokens: DiagToken[] = [];
  let i = 0;

  while (i < sql.length) {
    const ch = sql[i];
    const next = sql[i + 1];

    if (/\s/.test(ch)) {
      i++;
      continue;
    }

    if ((ch === '-' && next === '-') || (isMysql && ch === '#')) {
      const start = i;
      const nl = sql.indexOf('\n', i);
      const end = nl === -1 ? sql.length : nl;
      tokens.push({
        kind: 'comment',
        text: sql.slice(start, end),
        upper: '',
        from: baseOffset + start,
        to: baseOffset + end,
      });
      i = end;
      continue;
    }

    if (ch === '/' && next === '*') {
      const start = i;
      i += 2;
      let depth = 1;
      while (i < sql.length && depth > 0) {
        if (sql[i] === '/' && sql[i + 1] === '*') {
          depth++;
          i += 2;
        } else if (sql[i] === '*' && sql[i + 1] === '/') {
          depth--;
          i += 2;
        } else {
          i++;
        }
      }
      tokens.push({
        kind: 'comment',
        text: sql.slice(start, i),
        upper: '',
        from: baseOffset + start,
        to: baseOffset + i,
        unclosed: depth > 0,
      });
      continue;
    }

    if (allowDollarQuote && ch === '$') {
      const m = sql.slice(i).match(/^\$([A-Za-z_][A-Za-z0-9_]*)?\$/);
      if (m) {
        const start = i;
        const tag = m[0];
        const closeIdx = sql.indexOf(tag, i + tag.length);
        const end = closeIdx === -1 ? sql.length : closeIdx + tag.length;
        tokens.push({
          kind: 'string',
          text: sql.slice(start, end),
          upper: '',
          from: baseOffset + start,
          to: baseOffset + end,
          unclosed: closeIdx === -1,
        });
        i = end;
        continue;
      }
    }

    if (ch === "'") {
      const start = i;
      i++;
      let closed = false;
      while (i < sql.length) {
        if (allowBackslash && sql[i] === '\\' && i + 1 < sql.length) {
          i += 2;
          continue;
        }
        if (sql[i] === "'") {
          if (sql[i + 1] === "'") {
            i += 2;
            continue;
          }
          i++;
          closed = true;
          break;
        }
        i++;
      }
      tokens.push({
        kind: 'string',
        text: sql.slice(start, i),
        upper: '',
        from: baseOffset + start,
        to: baseOffset + i,
        unclosed: !closed,
      });
      continue;
    }

    if (ch === '"' || ch === '`') {
      const quote = ch;
      const start = i;
      i++;
      let closed = false;
      while (i < sql.length) {
        if (sql[i] === quote) {
          if (sql[i + 1] === quote) {
            i += 2;
            continue;
          }
          i++;
          closed = true;
          break;
        }
        i++;
      }
      const text = sql.slice(start, i);
      tokens.push({
        kind: 'quoted_ident',
        text,
        upper: unquoteIdentifier(text).toUpperCase(),
        from: baseOffset + start,
        to: baseOffset + i,
        unclosed: !closed,
      });
      continue;
    }

    if (allowBracketIdent && ch === '[') {
      const start = i;
      i++;
      let closed = false;
      while (i < sql.length) {
        if (sql[i] === ']') {
          if (sql[i + 1] === ']') {
            i += 2;
            continue;
          }
          i++;
          closed = true;
          break;
        }
        i++;
      }
      const text = sql.slice(start, i);
      tokens.push({
        kind: 'quoted_ident',
        text,
        upper: unquoteIdentifier(text).toUpperCase(),
        from: baseOffset + start,
        to: baseOffset + i,
        unclosed: !closed,
      });
      continue;
    }

    if (/[A-Za-z_]/.test(ch)) {
      const start = i;
      i++;
      while (i < sql.length && /[A-Za-z0-9_$]/.test(sql[i])) i++;
      const text = sql.slice(start, i);
      tokens.push({
        kind: 'word',
        text,
        upper: text.toUpperCase(),
        from: baseOffset + start,
        to: baseOffset + i,
      });
      continue;
    }

    if ('(),.;*'.includes(ch)) {
      tokens.push({
        kind: 'punct',
        text: ch,
        upper: ch,
        from: baseOffset + i,
        to: baseOffset + i + 1,
      });
      i++;
      continue;
    }

    tokens.push({
      kind: 'other',
      text: ch,
      upper: ch,
      from: baseOffset + i,
      to: baseOffset + i + 1,
    });
    i++;
  }

  return tokens;
}

/**
 * Pure live SQL diagnostics analyzer:
 * - Unclosed string literals / block comments
 * - Unmatched / unclosed parentheses
 * - DELETE / UPDATE without WHERE
 * - Unknown qualified columns (`alias.col`) when table/CTE columns are known
 */
export function analyzeSqlDiagnostics(
  doc: string,
  catalog: SqlSchemaCatalog,
  options: { defaultSchema?: string; driver?: string } = {}
): SqlDiagnostic[] {
  const { defaultSchema, driver } = options;
  const diagnostics: SqlDiagnostic[] = [];
  const spans = splitSqlStatementSpans(doc, driver);

  for (const span of spans) {
    const tokens = scanSpanTokens(span.text, span.start, driver);
    const parenStack: DiagToken[] = [];

    for (const tok of tokens) {
      if (tok.unclosed) {
        if (tok.kind === 'string') {
          diagnostics.push({
            from: tok.from,
            to: Math.max(tok.from + 1, tok.to),
            severity: 'error',
            message: 'Unclosed string literal',
          });
        } else if (tok.kind === 'comment') {
          diagnostics.push({
            from: tok.from,
            to: Math.max(tok.from + 1, tok.to),
            severity: 'error',
            message: 'Unclosed block comment',
          });
        }
        continue;
      }

      if (tok.kind === 'string' || tok.kind === 'comment') continue;

      if (tok.text === '(') {
        parenStack.push(tok);
      } else if (tok.text === ')') {
        if (parenStack.length === 0) {
          diagnostics.push({
            from: tok.from,
            to: tok.to,
            severity: 'error',
            message: 'Unmatched closing parenthesis',
          });
        } else {
          parenStack.pop();
        }
      }
    }

    for (const open of parenStack) {
      diagnostics.push({
        from: open.from,
        to: open.to,
        severity: 'error',
        message: 'Unclosed opening parenthesis',
      });
    }

    const codeTokens = tokens.filter((t) => t.kind !== 'comment' && t.kind !== 'string');
    if (codeTokens.length === 0) continue;

    // DELETE / UPDATE missing WHERE
    const first = codeTokens[0];
    if (first.kind === 'word' && (first.upper === 'DELETE' || first.upper === 'UPDATE')) {
      let depth = 0;
      let hasWhere = false;
      for (const tok of codeTokens) {
        if (tok.text === '(') depth++;
        else if (tok.text === ')') depth = Math.max(0, depth - 1);
        else if (depth === 0 && tok.kind === 'word' && tok.upper === 'WHERE') {
          hasWhere = true;
          break;
        }
      }
      if (!hasWhere) {
        diagnostics.push({
          from: first.from,
          to: first.to,
          severity: 'warning',
          message: 'Missing WHERE clause on UPDATE/DELETE statement',
        });
      }
    }

    // Unknown qualified columns (`<qualifier>.<col>`)
    for (let i = 0; i < codeTokens.length - 2; i++) {
      const qTok = codeTokens[i];
      const dotTok = codeTokens[i + 1];
      const colTok = codeTokens[i + 2];
      if (dotTok.text !== '.') continue;
      if (qTok.kind !== 'word' && qTok.kind !== 'quoted_ident') continue;
      if (colTok.kind !== 'word' && colTok.kind !== 'quoted_ident') continue;
      // Skip 3-part `schema.table.col`
      if (codeTokens[i + 3]?.text === '.' || codeTokens[i - 1]?.text === '.') continue;

      const qualifier = qTok.kind === 'quoted_ident' ? unquoteIdentifier(qTok.text) : qTok.text;
      const colName = colTok.kind === 'quoted_ident' ? unquoteIdentifier(colTok.text) : colTok.text;
      const qLower = qualifier.toLowerCase();
      const colLower = colName.toLowerCase();

      const ctx = analyzeSqlContext(doc, colTok.from, driver);
      const matchingCteRef = ctx.tables.find(
        (r) =>
          !r.schema &&
          ((r.alias && r.alias.toLowerCase() === qLower) || r.table.toLowerCase() === qLower)
      );
      const cte = matchingCteRef
        ? ctx.ctes.find((c) => c.name.toLowerCase() === matchingCteRef.table.toLowerCase())
        : undefined;

      if (cte) {
        const cteCols = resolveCteColumns(cte, catalog, defaultSchema);
        if (cteCols.length > 0 && !cteCols.some((c) => c.name.toLowerCase() === colLower)) {
          diagnostics.push({
            from: colTok.from,
            to: colTok.to,
            severity: 'warning',
            message: `Column '${colName}' not found in '${cte.name}'`,
          });
        }
        continue;
      }

      const matchingRefs = ctx.tables.filter(
        (r) => (r.alias && r.alias.toLowerCase() === qLower) || r.table.toLowerCase() === qLower
      );
      if (matchingRefs.length === 0) continue;

      const entries = matchingRefs
        .map((r) => catalog.lookupTable(r, defaultSchema))
        .filter((e): e is NonNullable<typeof e> => Boolean(e && e.columns.length > 0));

      if (entries.length > 0) {
        const found = entries.some((e) =>
          e.columns.some((c) => c.name.toLowerCase() === colLower)
        );
        if (!found) {
          diagnostics.push({
            from: colTok.from,
            to: colTok.to,
            severity: 'warning',
            message: `Column '${colName}' not found in '${entries[0].table}'`,
          });
        }
      }
    }
  }

  return diagnostics.sort((a, b) => a.from - b.from || a.to - b.to);
}

function buildDiagnosticsDecorations(
  view: EditorView,
  catalog: SqlSchemaCatalog,
  options: { defaultSchema?: string; driver?: string }
): DecorationSet {
  const docText = view.state.doc.toString();
  const docLen = view.state.doc.length;
  const diags = analyzeSqlDiagnostics(docText, catalog, options);
  const decos: Range<Decoration>[] = [];

  for (const d of diags) {
    const from = Math.max(0, Math.min(d.from, docLen));
    const to = Math.max(0, Math.min(d.to, docLen));
    if (to <= from) continue;
    decos.push(
      Decoration.mark({
        class: d.severity === 'error' ? 'cm-sql-diag-error' : 'cm-sql-diag-warning',
        attributes: { title: d.message },
      }).range(from, to)
    );
  }

  return Decoration.set(decos, true);
}

const diagnosticsTheme = EditorView.baseTheme({
  '.cm-sql-diag-error': {
    textDecoration: 'underline wavy #ef4444',
    textUnderlineOffset: '2px',
  },
  '.cm-sql-diag-warning': {
    textDecoration: 'underline wavy #f59e0b',
    textUnderlineOffset: '2px',
  },
});

/**
 * CodeMirror extension rendering live schema-aware squiggle diagnostics.
 */
export function createSqlDiagnosticsExtension(
  catalog: SqlSchemaCatalog,
  options: { defaultSchema?: string; driver?: string } = {}
): Extension {
  const plugin = ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = buildDiagnosticsDecorations(view, catalog, options);
      }
      update(update: ViewUpdate) {
        if (update.docChanged) {
          this.decorations = buildDiagnosticsDecorations(update.view, catalog, options);
        }
      }
    },
    { decorations: (v) => v.decorations }
  );

  return [plugin, diagnosticsTheme];
}

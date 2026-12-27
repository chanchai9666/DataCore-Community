import type { Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { splitSqlStatementSpans } from '../../../api/sqlSplitter';
import { analyzeSqlContext } from './analyzer';
import { resolveCteColumns, type SqlSchemaCatalog } from './catalog';
import { resolveHoverInfo } from './hover';

/**
 * Expands the first `SELECT *` or `SELECT <alias>.*` in the active statement into explicit columns.
 */
export function expandSelectStar(
  doc: string,
  cursorPos: number,
  catalog: SqlSchemaCatalog,
  options: { defaultSchema?: string; driver?: string } = {}
): { from: number; to: number; replacement: string } | null {
  const { defaultSchema, driver } = options;
  const spans = splitSqlStatementSpans(doc, driver);
  const offset = Math.max(0, Math.min(cursorPos, doc.length));
  const activeSpan =
    spans.find((s) => offset >= s.start && offset <= s.delimEnd) ?? spans[spans.length - 1];
  if (!activeSpan) return null;

  const ctx = analyzeSqlContext(doc, offset, driver);
  if (ctx.tables.length === 0) return null;

  const stmt = activeSpan.text;
  // Match `SELECT [DISTINCT] <qualifier>.*` or `SELECT [DISTINCT] *`
  const selectStarMatch = stmt.match(
    /\bSELECT\s+(?:DISTINCT\s+)?(?:(`[^`]+`|"[^"]+"|\[[^\]]+\]|[A-Za-z_][\w$]*)\s*\.\s*)?\*/i
  );
  if (!selectStarMatch || selectStarMatch.index === undefined) return null;

  const fullMatch = selectStarMatch[0];
  const starRelStart = selectStarMatch.index + fullMatch.search(/(?:`[^`]+`|"[^"]+"|\[[^\]]+\]|[A-Za-z_][\w$]*\s*\.\s*)?\*$/);
  const starRelEnd = selectStarMatch.index + fullMatch.length;
  const rawQualifier = selectStarMatch[1]?.replace(/^[`"[]|[`"\]]$/g, '');

  const resolveRefCols = (ref: (typeof ctx.tables)[number]): string[] => {
    const cte = !ref.schema
      ? ctx.ctes.find((c) => c.name.toLowerCase() === ref.table.toLowerCase())
      : undefined;
    if (cte) return resolveCteColumns(cte, catalog, defaultSchema).map((c) => c.name);
    return catalog.lookupTable(ref, defaultSchema)?.columns.map((c) => c.name) ?? [];
  };

  let columnsOut: string[] = [];
  if (rawQualifier) {
    const qLower = rawQualifier.toLowerCase();
    const targetRef = ctx.tables.find(
      (r) => (r.alias && r.alias.toLowerCase() === qLower) || r.table.toLowerCase() === qLower
    );
    if (!targetRef) return null;
    const cols = resolveRefCols(targetRef);
    if (cols.length === 0) return null;
    columnsOut = cols.map((c) => `${rawQualifier}.${c}`);
  } else {
    const multiTable = ctx.tables.length > 1;
    for (const ref of ctx.tables) {
      const cols = resolveRefCols(ref);
      const prefix = ref.alias || ref.table;
      for (const c of cols) {
        columnsOut.push(multiTable ? `${prefix}.${c}` : c);
      }
    }
  }

  if (columnsOut.length === 0) return null;

  return {
    from: activeSpan.start + starRelStart,
    to: activeSpan.start + starRelEnd,
    replacement: columnsOut.join(', '),
  };
}

/**
 * CodeMirror extension enabling Cmd/Ctrl+Click on a table identifier to open it.
 */
export function createGoToTableExtension(
  catalog: SqlSchemaCatalog,
  options: { defaultSchema?: string; driver?: string } = {},
  onOpenTable?: (target: { table: string; schema?: string }) => void
): Extension {
  if (!onOpenTable) return [];

  return EditorView.domEventHandlers({
    mousedown(event, view) {
      if (!(event.metaKey || event.ctrlKey) || event.button !== 0) return false;
      const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
      if (pos === null) return false;

      const info = resolveHoverInfo(view.state.doc.toString(), pos, catalog, options);
      if (!info || info.kind !== 'table') return false;

      const dotIdx = info.title.indexOf('.');
      const parenIdx = info.title.indexOf(' (');
      const rawName = parenIdx > 0 ? info.title.slice(0, parenIdx) : info.title;
      const table = dotIdx >= 0 ? rawName.slice(dotIdx + 1) : rawName;
      const schema = dotIdx >= 0 ? rawName.slice(0, dotIdx) : options.defaultSchema;

      event.preventDefault();
      onOpenTable({ table, schema });
      return true;
    },
  });
}

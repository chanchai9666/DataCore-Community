import { hoverTooltip, type Tooltip } from '@codemirror/view';
import { unquoteIdentifier } from '../../../api/queryBuilder';
import { analyzeSqlContext } from './analyzer';
import { resolveCteColumns, type CatalogColumn, type SqlSchemaCatalog } from './catalog';

export interface SqlHoverInfo {
  from: number;
  to: number;
  kind: 'table' | 'cte' | 'column';
  title: string;
  subtitle?: string;
  columns?: CatalogColumn[];
  column?: CatalogColumn;
}

export interface HoverOptions {
  driver?: string;
  defaultSchema?: string;
}

function getWordSpanAt(doc: string, pos: number): { from: number; to: number; text: string } | null {
  if (pos < 0 || pos > doc.length) return null;
  let from = pos;
  let to = pos;
  while (from > 0 && /[A-Za-z0-9_$]/.test(doc[from - 1])) from--;
  while (to < doc.length && /[A-Za-z0-9_$]/.test(doc[to])) to++;
  if (from === to) return null;
  return { from, to, text: doc.slice(from, to) };
}

function getPrecedingQualifier(doc: string, wordFrom: number): string | undefined {
  let i = wordFrom - 1;
  while (i >= 0 && /\s/.test(doc[i])) i--;
  if (i < 0 || doc[i] !== '.') return undefined;
  i--;
  while (i >= 0 && /\s/.test(doc[i])) i--;
  if (i < 0) return undefined;

  const quote = doc[i];
  if (quote === '`' || quote === '"' || quote === ']') {
    const open = quote === ']' ? '[' : quote;
    const start = doc.lastIndexOf(open, i - 1);
    if (start === -1) return undefined;
    return unquoteIdentifier(doc.slice(start, i + 1));
  }

  let start = i;
  while (start > 0 && /[A-Za-z0-9_$]/.test(doc[start - 1])) start--;
  const raw = doc.slice(start, i + 1);
  return /^[A-Za-z_][\w$]*$/.test(raw) ? raw : undefined;
}

/**
 * Pure resolver for hover metadata at a document position.
 */
export function resolveHoverInfo(
  doc: string,
  pos: number,
  catalog: SqlSchemaCatalog,
  options: HoverOptions = {}
): SqlHoverInfo | null {
  const { driver, defaultSchema } = options;
  const word = getWordSpanAt(doc, pos);
  if (!word) return null;

  const analysis = analyzeSqlContext(doc, pos, driver);
  if (analysis.inNonCode) return null;

  const wordLower = word.text.toLowerCase();
  const qualifier = getPrecedingQualifier(doc, word.from);

  // 1. Qualified `<qualifier>.<word>` -> column or schema.table
  if (qualifier) {
    const qLower = qualifier.toLowerCase();

    // Check CTE alias or CTE name
    for (const ref of analysis.tables) {
      if (
        (ref.alias && ref.alias.toLowerCase() === qLower) ||
        (!ref.schema && ref.table.toLowerCase() === qLower)
      ) {
        const cte = analysis.ctes.find((c) => c.name.toLowerCase() === ref.table.toLowerCase());
        if (cte) {
          const cteCols = resolveCteColumns(cte, catalog, defaultSchema);
          const matchedCol = cteCols.find((c) => c.name.toLowerCase() === wordLower);
          if (matchedCol) {
            return {
              from: word.from,
              to: word.to,
              kind: 'column',
              title: `${cte.name}.${matchedCol.name}`,
              subtitle: 'CTE column',
              column: matchedCol,
            };
          }
        }
      }
    }

    // Check referenced tables
    for (const ref of analysis.tables) {
      const matches =
        (ref.alias && ref.alias.toLowerCase() === qLower) ||
        ref.table.toLowerCase() === qLower;
      if (!matches) continue;
      const entry = catalog.lookupTable(ref, defaultSchema);
      const col = entry?.columns.find((c) => c.name.toLowerCase() === wordLower);
      if (entry && col) {
        return {
          from: word.from,
          to: word.to,
          kind: 'column',
          title: `${entry.table}.${col.name}`,
          subtitle: entry.schema,
          column: col,
        };
      }
    }

    // Check `<schema>.<table>`
    const schemaTableEntry = catalog.lookupTable({ schema: qualifier, table: word.text }, defaultSchema);
    if (schemaTableEntry) {
      return {
        from: word.from,
        to: word.to,
        kind: 'table',
        title: schemaTableEntry.schema
          ? `${schemaTableEntry.schema}.${schemaTableEntry.table}`
          : schemaTableEntry.table,
        subtitle: `${schemaTableEntry.columns.length} columns`,
        columns: schemaTableEntry.columns,
      };
    }

    return null;
  }

  // 2. Check CTE name or alias in scope
  const directCte = analysis.ctes.find((c) => c.name.toLowerCase() === wordLower);
  if (directCte) {
    const cteCols = resolveCteColumns(directCte, catalog, defaultSchema);
    return {
      from: word.from,
      to: word.to,
      kind: 'cte',
      title: directCte.name,
      subtitle: `CTE • ${cteCols.length} columns`,
      columns: cteCols,
    };
  }

  // 3. Check table alias in scope
  const aliasRef = analysis.tables.find((r) => r.alias && r.alias.toLowerCase() === wordLower);
  if (aliasRef) {
    const entry = catalog.lookupTable(aliasRef, defaultSchema);
    if (entry) {
      return {
        from: word.from,
        to: word.to,
        kind: 'table',
        title: `${entry.table} (${aliasRef.alias})`,
        subtitle: entry.schema ? `${entry.schema} • ${entry.columns.length} columns` : `${entry.columns.length} columns`,
        columns: entry.columns,
      };
    }
  }

  // 4. Check referenced table or table in defaultSchema
  const refTable = analysis.tables.find((r) => r.table.toLowerCase() === wordLower);
  const tableEntry = refTable
    ? catalog.lookupTable(refTable, defaultSchema)
    : catalog.lookupTable({ schema: defaultSchema, table: word.text }, defaultSchema);
  if (tableEntry) {
    return {
      from: word.from,
      to: word.to,
      kind: 'table',
      title: tableEntry.schema ? `${tableEntry.schema}.${tableEntry.table}` : tableEntry.table,
      subtitle: `${tableEntry.columns.length} columns`,
      columns: tableEntry.columns,
    };
  }

  // 5. Check unqualified column from referenced tables in scope
  for (const ref of analysis.tables) {
    const entry = catalog.lookupTable(ref, defaultSchema);
    const col = entry?.columns.find((c) => c.name.toLowerCase() === wordLower);
    if (entry && col) {
      return {
        from: word.from,
        to: word.to,
        kind: 'column',
        title: `${entry.table}.${col.name}`,
        subtitle: entry.schema,
        column: col,
      };
    }
  }

  return null;
}

/**
 * CodeMirror hoverTooltip extension showing table/CTE/column metadata.
 */
export function createSqlHoverTooltip(catalog: SqlSchemaCatalog, options: HoverOptions = {}) {
  return hoverTooltip((view, pos): Tooltip | null => {
    const info = resolveHoverInfo(view.state.doc.toString(), pos, catalog, options);
    if (!info) return null;

    return {
      pos: info.from,
      end: info.to,
      above: true,
      create() {
        const dom = document.createElement('div');
        dom.style.padding = '8px 10px';
        dom.style.borderRadius = '6px';
        dom.style.backgroundColor = 'var(--bg-panel, #ffffff)';
        dom.style.color = 'var(--text-primary, #1c1c1e)';
        dom.style.border = '1px solid var(--border-color, #d6d6da)';
        dom.style.boxShadow = '0 8px 20px rgba(0, 0, 0, 0.16)';
        dom.style.fontSize = '12px';
        dom.style.maxWidth = '320px';
        dom.style.lineHeight = '1.4';

        const header = document.createElement('div');
        header.style.fontWeight = '600';
        header.textContent = info.title;
        dom.appendChild(header);

        if (info.subtitle) {
          const sub = document.createElement('div');
          sub.style.fontSize = '11px';
          sub.style.color = 'var(--text-secondary, #6e6e73)';
          sub.style.marginBottom = info.columns?.length || info.column ? '6px' : '0';
          sub.textContent = info.subtitle;
          dom.appendChild(sub);
        }

        if (info.column) {
          const details: string[] = [];
          if (info.column.dataType) details.push(info.column.dataType);
          if (info.column.isPrimaryKey) details.push('PK');
          if (info.column.isNullable === false) details.push('NOT NULL');
          else if (info.column.isNullable === true) details.push('NULL');
          if (details.length > 0) {
            const metaLine = document.createElement('div');
            metaLine.style.fontFamily = 'monospace';
            metaLine.style.fontSize = '11px';
            metaLine.textContent = details.join(' • ');
            dom.appendChild(metaLine);
          }
        } else if (info.columns && info.columns.length > 0) {
          const list = document.createElement('div');
          list.style.display = 'flex';
          list.style.flexDirection = 'column';
          list.style.gap = '2px';
          list.style.maxHeight = '220px';
          list.style.overflow = 'auto';

          const maxShow = 20;
          for (const col of info.columns.slice(0, maxShow)) {
            const row = document.createElement('div');
            row.style.display = 'flex';
            row.style.justifyContent = 'space-between';
            row.style.gap = '12px';
            row.style.fontFamily = 'monospace';
            row.style.fontSize = '11px';

            const nameSpan = document.createElement('span');
            nameSpan.textContent = col.isPrimaryKey ? `${col.name} [PK]` : col.name;
            row.appendChild(nameSpan);

            if (col.dataType) {
              const typeSpan = document.createElement('span');
              typeSpan.style.color = 'var(--text-secondary, #6e6e73)';
              typeSpan.textContent = col.dataType;
              row.appendChild(typeSpan);
            }
            list.appendChild(row);
          }

          if (info.columns.length > maxShow) {
            const more = document.createElement('div');
            more.style.fontSize = '11px';
            more.style.color = 'var(--text-secondary, #6e6e73)';
            more.style.marginTop = '2px';
            more.textContent = `+${info.columns.length - maxShow} more`;
            list.appendChild(more);
          }

          dom.appendChild(list);
        }

        return { dom };
      },
    };
  });
}

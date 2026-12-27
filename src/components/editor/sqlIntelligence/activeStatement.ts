import type { Extension, Range } from '@codemirror/state';
import { Decoration, type DecorationSet, EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view';
import { splitSqlStatementSpans } from '../../../api/sqlSplitter';

/**
 * Finds the active statement range when the document contains multiple statements.
 * Returns null for single-statement documents to avoid visual noise.
 */
export function findActiveStatementRange(
  doc: string,
  cursorPos: number,
  driver?: string
): { from: number; to: number } | null {
  const spans = splitSqlStatementSpans(doc, driver);
  if (spans.length <= 1) return null;

  const offset = Math.max(0, Math.min(cursorPos, doc.length));
  const active =
    spans.find((s) => offset >= s.start && offset <= s.delimEnd) ?? spans[spans.length - 1];
  return active ? { from: active.start, to: active.end } : null;
}

function buildActiveStatementDecorations(view: EditorView, driver?: string): DecorationSet {
  const docText = view.state.doc.toString();
  const cursorPos = view.state.selection.main.head;
  const range = findActiveStatementRange(docText, cursorPos, driver);
  if (!range) return Decoration.none;

  const startLine = view.state.doc.lineAt(Math.min(range.from, view.state.doc.length)).number;
  const endLine = view.state.doc.lineAt(Math.min(range.to, view.state.doc.length)).number;
  const decos: Range<Decoration>[] = [];
  for (let ln = startLine; ln <= endLine; ln++) {
    const line = view.state.doc.line(ln);
    decos.push(Decoration.line({ attributes: { class: 'cm-active-statement' } }).range(line.from));
  }
  return Decoration.set(decos);
}

const activeStatementTheme = EditorView.baseTheme({
  '.cm-active-statement': {
    backgroundColor: 'color-mix(in srgb, var(--accent, #2563eb) 5%, transparent)',
    boxShadow: 'inset 2px 0 0 var(--accent, #2563eb)',
  },
});

/**
 * CodeMirror extension that subtly highlights the active SQL statement in multi-statement scripts.
 */
export function createActiveStatementHighlight(driver?: string): Extension {
  const plugin = ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = buildActiveStatementDecorations(view, driver);
      }
      update(update: ViewUpdate) {
        if (update.docChanged || update.selectionSet) {
          this.decorations = buildActiveStatementDecorations(update.view, driver);
        }
      }
    },
    { decorations: (v) => v.decorations }
  );

  return [plugin, activeStatementTheme];
}

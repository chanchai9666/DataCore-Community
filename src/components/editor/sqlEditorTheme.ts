import { EditorView, Decoration, tooltips, type DecorationSet } from '@codemirror/view';
import { StateField, StateEffect } from '@codemirror/state';
import { oneDark } from '@uiw/react-codemirror';

const darkSyntaxHighlight = Array.isArray(oneDark) && oneDark.length > 1 ? oneDark[1] : [];

export const setErrorLineEffect = StateEffect.define<number | null>();

export const errorLineTheme = EditorView.baseTheme({
  '.cm-error-line': {
    backgroundColor: 'rgba(239, 68, 68, 0.15) !important',
    borderLeft: '4px solid #ef4444 !important',
  },
  '&.cm-editor.cm-focused .cm-error-line': {
    backgroundColor: 'rgba(239, 68, 68, 0.22) !important',
  },
});

export const editorFullHeightTheme = EditorView.theme({
  '&': {
    height: '100%',
  },
  '.cm-scroller': {
    overflow: 'auto',
    height: '100%',
  },
  '.cm-content': {
    minHeight: '100%',
    cursor: 'text',
  },
  '.cm-gutters': {
    minHeight: '100%',
  },
  '.cm-tooltip': {
    zIndex: 60,
  },
});

export const fixedTooltipsExtension = tooltips({
  position: 'fixed',
  ...(typeof document !== 'undefined' ? { parent: document.body } : {}),
});

export const errorLineField = StateField.define<DecorationSet>({
  create() {
    return Decoration.none;
  },
  update(decorations, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setErrorLineEffect)) {
        if (!effect.value) {
          return Decoration.none;
        }
        const lineNum = effect.value;
        if (lineNum >= 1 && lineNum <= tr.state.doc.lines) {
          const line = tr.state.doc.line(lineNum);
          return Decoration.set([
            Decoration.line({
              attributes: { class: 'cm-error-line' },
            }).range(line.from),
          ]);
        }
        return Decoration.none;
      }
    }
    return decorations.map(tr.changes);
  },
  provide: (f) => EditorView.decorations.from(f),
});

export const warmPaperEditorTheme = EditorView.theme(
  {
    '&': {
      backgroundColor: '#faf6ef',
      color: '#1f1e1b',
    },
    '.cm-gutters': {
      backgroundColor: '#f3ede2',
      color: '#6b655b',
      borderRight: '1px solid #c8beab',
    },
    '.cm-activeLine': {
      backgroundColor: 'rgba(200, 228, 184, 0.28)',
    },
    '.cm-activeLineGutter': {
      backgroundColor: '#dce5d5',
      color: '#1f1e1b',
    },
    '&.cm-focused .cm-selectionBackground, ::selection': {
      backgroundColor: '#dcebd2',
    },
    '.cm-cursor': {
      borderLeftColor: '#1f1e1b',
    },
  },
  { dark: false }
);

export const midnightCassetteEditorTheme = [
  EditorView.theme(
    {
      '&': {
        backgroundColor: '#211a30',
        color: '#f3eefc',
      },
      '.cm-content': {
        caretColor: '#ff6b8b',
      },
      '.cm-gutters': {
        backgroundColor: '#191424',
        color: '#a699c2',
        borderRight: '1px solid #362c4d',
      },
      '.cm-activeLine': {
        backgroundColor: 'rgba(255, 107, 139, 0.12)',
      },
      '.cm-activeLineGutter': {
        backgroundColor: '#2a213d',
        color: '#ff8fa7',
      },
      '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection': {
        backgroundColor: '#3b2442',
      },
      '.cm-cursor, .cm-dropCursor': {
        borderLeftColor: '#ff6b8b',
      },
      '.cm-matchingBracket, &.cm-focused .cm-matchingBracket': {
        backgroundColor: 'rgba(92, 225, 184, 0.22)',
        color: '#5ce1b8',
      },
    },
    { dark: true }
  ),
  darkSyntaxHighlight,
];

export const terracottaZineEditorTheme = EditorView.theme(
  {
    '&': {
      backgroundColor: '#fbf8f2',
      color: '#24201c',
    },
    '.cm-content': {
      caretColor: '#d95d39',
    },
    '.cm-gutters': {
      backgroundColor: '#f3ede2',
      color: '#6e6459',
      borderRight: '1px solid #24201c',
    },
    '.cm-activeLine': {
      backgroundColor: 'rgba(217, 93, 57, 0.11)',
    },
    '.cm-activeLineGutter': {
      backgroundColor: '#ebe1d0',
      color: '#24201c',
    },
    '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection': {
      backgroundColor: '#f4d9cf',
    },
    '.cm-cursor, .cm-dropCursor': {
      borderLeftColor: '#d95d39',
    },
  },
  { dark: false }
);

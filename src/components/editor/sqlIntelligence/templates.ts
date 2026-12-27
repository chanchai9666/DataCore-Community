import type { EditorView } from '@codemirror/view';

export interface SqlTemplateSpec {
  label: string;
  detail: string;
  apply: (view: EditorView, _completion: unknown, from: number, to: number) => void;
}

function makeTemplate(
  label: string,
  detail: string,
  text: string,
  placeholder: string
): SqlTemplateSpec {
  const placeholderOffset = text.indexOf(placeholder);
  return {
    label,
    detail,
    apply(view, _completion, from, to) {
      const anchor = placeholderOffset >= 0 ? from + placeholderOffset : from + text.length;
      const head = placeholderOffset >= 0 ? anchor + placeholder.length : anchor;
      view.dispatch({
        changes: { from, to, insert: text },
        selection: { anchor, head },
      });
    },
  };
}

export const SQL_TEMPLATES: readonly SqlTemplateSpec[] = [
  makeTemplate(
    'sel',
    'Template: SELECT ... FROM ... WHERE',
    'SELECT *\nFROM table_name\nWHERE condition;',
    'table_name'
  ),
  makeTemplate(
    'cte',
    'Template: WITH cte AS (...)',
    'WITH cte_name AS (\n  SELECT *\n  FROM table_name\n)\nSELECT *\nFROM cte_name;',
    'cte_name'
  ),
  makeTemplate(
    'ins',
    'Template: INSERT INTO ... VALUES',
    'INSERT INTO table_name (col1, col2)\nVALUES (val1, val2);',
    'table_name'
  ),
  makeTemplate(
    'upd',
    'Template: UPDATE ... SET ... WHERE',
    'UPDATE table_name\nSET col1 = val1\nWHERE condition;',
    'table_name'
  ),
  makeTemplate(
    'del',
    'Template: DELETE FROM ... WHERE',
    'DELETE FROM table_name\nWHERE condition;',
    'table_name'
  ),
  makeTemplate(
    'case',
    'Template: CASE WHEN ... THEN ... END',
    'CASE\n  WHEN condition THEN result\n  ELSE fallback\nEND',
    'condition'
  ),
  makeTemplate(
    'jinner',
    'Template: INNER JOIN ... ON',
    'INNER JOIN table_name alias ON alias.col = other.col',
    'table_name'
  ),
  makeTemplate(
    'jleft',
    'Template: LEFT JOIN ... ON',
    'LEFT JOIN table_name alias ON alias.col = other.col',
    'table_name'
  ),
];

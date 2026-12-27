import { StateField, type EditorState, type Extension } from '@codemirror/state';
import { showTooltip, type Tooltip } from '@codemirror/view';
import { analyzeSqlContext } from './analyzer';
import { getDialectFunctions } from './dialect';

export interface SqlSignatureHelp {
  from: number;
  fnName: string;
  signature: string;
  activeParamIndex: number;
}

/**
 * Resolves active SQL function signature help at `pos` (tracking nested parens and comma index).
 */
export function resolveSignatureHelp(
  doc: string,
  pos: number,
  driver?: string
): SqlSignatureHelp | null {
  if (pos <= 0 || pos > doc.length) return null;
  const ctx = analyzeSqlContext(doc, pos, driver);
  if (ctx.inNonCode) return null;

  const lookbackStart = Math.max(ctx.statementStart, pos - 300);
  const slice = doc.slice(lookbackStart, pos);

  let depth = 0;
  let commaCount = 0;
  let inSingle = false;
  let inDouble = false;
  let openParenLocal = -1;

  for (let i = slice.length - 1; i >= 0; i--) {
    const ch = slice[i];
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      continue;
    }
    if (inSingle || inDouble) continue;

    if (ch === ')') {
      depth++;
    } else if (ch === '(') {
      if (depth === 0) {
        openParenLocal = i;
        break;
      }
      depth--;
    } else if (ch === ',' && depth === 0) {
      commaCount++;
    }
  }

  if (openParenLocal <= 0) return null;

  let nameEnd = openParenLocal;
  while (nameEnd > 0 && /\s/.test(slice[nameEnd - 1])) nameEnd--;
  let nameStart = nameEnd;
  while (nameStart > 0 && /[A-Za-z0-9_$]/.test(slice[nameStart - 1])) nameStart--;
  const fnRaw = slice.slice(nameStart, nameEnd);
  if (!/^[A-Za-z_][\w$]*$/.test(fnRaw)) return null;

  const fnSpec = getDialectFunctions(driver).find(
    (f) => f.name.toUpperCase() === fnRaw.toUpperCase()
  );
  if (!fnSpec || !fnSpec.signature.includes('(')) return null;

  return {
    from: lookbackStart + openParenLocal,
    fnName: fnSpec.name,
    signature: fnSpec.signature,
    activeParamIndex: commaCount,
  };
}

function buildSignatureTooltip(state: EditorState, driver?: string): Tooltip | null {
  const help = resolveSignatureHelp(state.doc.toString(), state.selection.main.head, driver);
  if (!help) return null;

  return {
    pos: help.from,
    above: true,
    create() {
      const dom = document.createElement('div');
      dom.style.padding = '4px 8px';
      dom.style.borderRadius = '5px';
      dom.style.backgroundColor = 'var(--bg-panel, #ffffff)';
      dom.style.color = 'var(--text-primary, #1c1c1e)';
      dom.style.border = '1px solid var(--border-color, #d6d6da)';
      dom.style.boxShadow = '0 4px 12px rgba(0, 0, 0, 0.14)';
      dom.style.fontFamily = 'monospace';
      dom.style.fontSize = '11px';

      const openIdx = help.signature.indexOf('(');
      const closeIdx = help.signature.lastIndexOf(')');
      if (openIdx === -1 || closeIdx <= openIdx) {
        dom.textContent = help.signature;
        return { dom };
      }

      const prefix = document.createTextNode(help.signature.slice(0, openIdx + 1));
      dom.appendChild(prefix);

      const params = help.signature.slice(openIdx + 1, closeIdx).split(',');
      params.forEach((p, idx) => {
        if (idx > 0) dom.appendChild(document.createTextNode(', '));
        const span = document.createElement('span');
        span.textContent = p.trim();
        if (idx === help.activeParamIndex) {
          span.style.fontWeight = '700';
          span.style.color = 'var(--accent, #2563eb)';
        }
        dom.appendChild(span);
      });

      dom.appendChild(document.createTextNode(help.signature.slice(closeIdx)));
      return { dom };
    },
  };
}

/**
 * CodeMirror extension showing active SQL function parameter signature help.
 */
export function createSignatureHelpExtension(driver?: string): Extension {
  const field = StateField.define<Tooltip | null>({
    create(state) {
      return buildSignatureTooltip(state, driver);
    },
    update(value, tr) {
      if (!tr.docChanged && !tr.selection) return value;
      return buildSignatureTooltip(tr.state, driver);
    },
    provide: (f) => showTooltip.from(f),
  });

  return field;
}

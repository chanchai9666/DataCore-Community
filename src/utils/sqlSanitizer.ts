export const REDACTED_PASSWORD_PLACEHOLDER = '***REDACTED***';

const REDACTED_LITERAL = `'${REDACTED_PASSWORD_PLACEHOLDER}'`;

function isIdentChar(ch: string | undefined): boolean {
  return ch !== undefined && /[A-Za-z0-9_]/.test(ch);
}

function skipWs(s: string, pos: number): number {
  while (pos < s.length) {
    if (/\s/.test(s[pos])) {
      pos++;
      continue;
    }
    if (s[pos] === '/' && s[pos + 1] === '*') {
      pos += 2;
      let depth = 1;
      while (pos < s.length && depth > 0) {
        if (s[pos] === '/' && s[pos + 1] === '*') {
          depth++;
          pos += 2;
        } else if (s[pos] === '*' && s[pos + 1] === '/') {
          depth--;
          pos += 2;
        } else {
          pos++;
        }
      }
      continue;
    }
    if (s[pos] === '-' && s[pos + 1] === '-') {
      pos += 2;
      while (pos < s.length && s[pos] !== '\n') pos++;
      continue;
    }
    break;
  }
  return pos;
}

function matchWordsAt(s: string, pos: number, words: string[]): number | null {
  if (words.length === 0 || (pos > 0 && isIdentChar(s[pos - 1]))) {
    return null;
  }
  let cursor = pos;
  for (let wIdx = 0; wIdx < words.length; wIdx++) {
    if (wIdx > 0) {
      const wsStart = cursor;
      cursor = skipWs(s, cursor);
      if (cursor === wsStart) return null;
    }
    const word = words[wIdx];
    const slice = s.slice(cursor, cursor + word.length);
    if (slice.length !== word.length || slice.toUpperCase() !== word) {
      return null;
    }
    cursor += word.length;
  }
  if (cursor < s.length && isIdentChar(s[cursor])) {
    return null;
  }
  return cursor;
}

function findClosingQuoteDoubledOnly(s: string, startQuote: number, q: string): number | null {
  let i = startQuote + 1;
  while (i < s.length) {
    if (s[i] === q) {
      if (s[i + 1] === q) {
        i += 2;
        continue;
      }
      return i;
    }
    i++;
  }
  return null;
}

function findClosingQuote(s: string, startQuote: number, q: string): number | null {
  let i = startQuote + 1;
  while (i < s.length) {
    if (s[i] === '\\') {
      i += 2;
      continue;
    }
    if (s[i] === q) {
      if (s[i + 1] === q) {
        i += 2;
        continue;
      }
      return i;
    }
    i++;
  }
  // Standard-SQL fallback for passwords ending in literal backslash (e.g. 'p@ss\')
  return findClosingQuoteDoubledOnly(s, startQuote, q);
}

function findQuotedLiteralAt(s: string, pos: number): [number, number] | null {
  if (pos >= s.length) return null;
  if (s[pos] === '0' && (s[pos + 1] === 'x' || s[pos + 1] === 'X') && /[0-9a-fA-F]/.test(s[pos + 2] ?? '')) {
    let end = pos + 2;
    while (end < s.length && /[0-9a-fA-F]/.test(s[end])) end++;
    return [pos, end - 1];
  }
  // PostgreSQL / DuckDB dollar-quoted string literal ($$...$$ or $tag$...$tag$)
  if (s[pos] === '$') {
    const dollarMatch = s.slice(pos).match(/^\$([A-Za-z_][A-Za-z0-9_]*)?\$/);
    if (dollarMatch) {
      const tag = dollarMatch[0];
      const closeIdx = s.indexOf(tag, pos + tag.length);
      if (closeIdx !== -1) {
        return [pos, closeIdx + tag.length - 1];
      }
      return null;
    }
  }
  let quotePos = pos;
  const ch = s[pos];
  const isHexOrBitPrefix = (ch === 'X' || ch === 'x' || ch === 'B' || ch === 'b') && s[pos + 1] === "'";
  if (
    ((ch === 'N' || ch === 'n' || ch === 'E' || ch === 'e') && (s[pos + 1] === "'" || s[pos + 1] === '"')) ||
    isHexOrBitPrefix
  ) {
    quotePos = pos + 1;
  } else if (ch !== "'" && ch !== '"') {
    return null;
  }
  const endQuote = findClosingQuote(s, quotePos, s[quotePos]);
  if (endQuote === null) return null;
  return [isHexOrBitPrefix ? pos : quotePos, endQuote];
}

function skipPluginToken(s: string, pos: number): number | null {
  if (pos >= s.length) return null;
  const ch = s[pos];
  if (ch === "'" || ch === '"' || ch === '`') {
    const end = findClosingQuote(s, pos, ch);
    return end !== null ? end + 1 : null;
  }
  let cursor = pos;
  while (cursor < s.length && /[A-Za-z0-9_.-]/.test(s[cursor])) {
    cursor++;
  }
  return cursor > pos ? cursor : null;
}

function skipSchemaPrefixToken(s: string, pos: number): number | null {
  if (pos >= s.length) return null;
  const ch = s[pos];
  if (ch === '"' || ch === '`') {
    const end = findClosingQuote(s, pos, ch);
    return end !== null ? end + 1 : null;
  }
  if (ch === '[') {
    const end = s.indexOf(']', pos + 1);
    return end !== -1 ? end + 1 : null;
  }
  let cursor = pos;
  while (cursor < s.length && isIdentChar(s[cursor])) {
    cursor++;
  }
  return cursor > pos ? cursor : null;
}

function matchPragmaKeyAt(s: string, pos: number): number | null {
  const afterPragma = matchWordsAt(s, pos, ['PRAGMA']);
  if (afterPragma === null) return null;
  let cursor = skipWs(s, afterPragma);
  if (cursor === afterPragma) return null;

  // Optional schema prefix (e.g. PRAGMA main.key = '...', PRAGMA "attached".rekey = '...')
  const afterSchema = skipSchemaPrefixToken(s, cursor);
  if (afterSchema !== null) {
    const dotPos = skipWs(s, afterSchema);
    if (s[dotPos] === '.') {
      cursor = skipWs(s, dotPos + 1);
    }
  }

  return (
    matchWordsAt(s, cursor, ['KEY']) ??
    matchWordsAt(s, cursor, ['REKEY']) ??
    matchWordsAt(s, cursor, ['HEXKEY']) ??
    matchWordsAt(s, cursor, ['HEXREKEY'])
  );
}

const SENSITIVE_KV_KEYWORDS = [
  ['OLD_PASSWORD'],
  ['PASSWORD'],
  ['S3_SECRET_ACCESS_KEY'],
  ['S3_SESSION_TOKEN'],
  ['SESSION_TOKEN'],
  ['SECRET'],
];

function matchSensitiveKvKeyword(s: string, pos: number): number | null {
  for (const words of SENSITIVE_KV_KEYWORDS) {
    const end = matchWordsAt(s, pos, words);
    if (end !== null) return end;
  }
  return null;
}

function redactOptionalReplaceClause(out: string, afterPos: number): { out: string; nextPos: number } {
  const afterWs = skipWs(out, afterPos);
  const afterReplace = matchWordsAt(out, afterWs, ['REPLACE']);
  if (afterReplace === null) {
    return { out, nextPos: afterPos };
  }
  const litPos = skipWs(out, afterReplace);
  const lit = findQuotedLiteralAt(out, litPos);
  if (!lit) {
    return { out, nextPos: afterPos };
  }
  const [repStart, repEnd] = lit;
  const nextOut = out.slice(0, repStart) + REDACTED_LITERAL + out.slice(repEnd + 1);
  return { out: nextOut, nextPos: repStart + REDACTED_LITERAL.length };
}

/**
 * Redacts sensitive credentials (passwords, encryption keys) from SQL query strings
 * before storing them in query history or audit logs.
 * Mirrors Rust `audit_logger::redact_sensitive_sql` for full cross-dialect parity:
 * - IDENTIFIED [WITH <plugin>] (BY | AS) [PASSWORD] [N|E]'...' [REPLACE '...']
 * - SET PASSWORD [FOR <user_expr>] = [N|E]'...' [REPLACE '...']
 * - [OLD_]PASSWORD [=] [N|E]'...' and PASSWORD('...')
 * - PRAGMA key/rekey/hexkey/hexrekey = '...' and PRAGMA key('...')
 */
export function redactSensitiveSql(sql: string): string {
  if (!sql || typeof sql !== 'string') {
    return (sql as unknown as string) ?? '';
  }

  let out = sql;

  // Pass 1: IDENTIFIED [WITH <plugin>] (BY | AS) [PASSWORD] [N|E]'<secret>' [REPLACE '<old>']
  for (let i = 0; i < out.length; ) {
    const afterIdent = matchWordsAt(out, i, ['IDENTIFIED']);
    if (afterIdent !== null) {
      let cursor = skipWs(out, afterIdent);
      let sawWith = false;
      const afterWith = matchWordsAt(out, cursor, ['WITH']);
      if (afterWith !== null) {
        sawWith = true;
        const pluginStart = skipWs(out, afterWith);
        const afterPlugin = skipPluginToken(out, pluginStart);
        if (afterPlugin !== null) {
          cursor = skipWs(out, afterPlugin);
        }
      }
      let afterByOrAs = matchWordsAt(out, cursor, ['BY']);
      if (afterByOrAs === null && sawWith) {
        afterByOrAs = matchWordsAt(out, cursor, ['AS']);
      }
      if (afterByOrAs !== null) {
        let litPos = skipWs(out, afterByOrAs);
        const afterPwd = matchWordsAt(out, litPos, ['PASSWORD']);
        if (afterPwd !== null) {
          litPos = skipWs(out, afterPwd);
        }
        const lit = findQuotedLiteralAt(out, litPos);
        if (lit) {
          const [startQ, endQ] = lit;
          out = out.slice(0, startQ) + REDACTED_LITERAL + out.slice(endQ + 1);
          const replaced = redactOptionalReplaceClause(out, startQ + REDACTED_LITERAL.length);
          out = replaced.out;
          i = replaced.nextPos;
          continue;
        }
      }
    }
    i++;
  }

  // Pass 2: SET PASSWORD FOR <user_expr> = [N|E]'<secret>' [REPLACE '<old>']
  for (let i = 0; i < out.length; ) {
    const afterFor = matchWordsAt(out, i, ['SET', 'PASSWORD', 'FOR']);
    if (afterFor !== null) {
      let cursor = skipWs(out, afterFor);
      while (cursor < out.length && out[cursor] !== '=' && out[cursor] !== ';') {
        const ch = out[cursor];
        if (ch === "'" || ch === '"' || ch === '`') {
          const endQ = findClosingQuote(out, cursor, ch);
          if (endQ === null) break;
          cursor = endQ + 1;
          continue;
        }
        cursor++;
      }
      if (out[cursor] === '=') {
        const litPos = skipWs(out, cursor + 1);
        const lit = findQuotedLiteralAt(out, litPos);
        if (lit) {
          const [startQ, endQ] = lit;
          out = out.slice(0, startQ) + REDACTED_LITERAL + out.slice(endQ + 1);
          const replaced = redactOptionalReplaceClause(out, startQ + REDACTED_LITERAL.length);
          out = replaced.out;
          i = replaced.nextPos;
          continue;
        }
      }
      i = afterFor;
      continue;
    }
    i++;
  }

  // Pass 3: Sensitive keyword literals and unquoted key=value pairs:
  //   [OLD_]PASSWORD / SECRET / SESSION_TOKEN / S3_SECRET_ACCESS_KEY / S3_SESSION_TOKEN
  for (let i = 0; i < out.length; ) {
    const afterKw = matchSensitiveKvKeyword(out, i);
    if (afterKw !== null) {
      let cursor = skipWs(out, afterKw);
      if (out[cursor] === '(') {
        const litPos = skipWs(out, cursor + 1);
        const lit = findQuotedLiteralAt(out, litPos);
        if (lit) {
          const [startQ, endQ] = lit;
          out = out.slice(0, startQ) + REDACTED_LITERAL + out.slice(endQ + 1);
          i = startQ + REDACTED_LITERAL.length;
          continue;
        }
      } else if (out[cursor] === '=') {
        const eqPos = cursor;
        cursor = skipWs(out, cursor + 1);
        const lit = findQuotedLiteralAt(out, cursor);
        if (lit) {
          const [startQ, endQ] = lit;
          out = out.slice(0, startQ) + REDACTED_LITERAL + out.slice(endQ + 1);
          const replaced = redactOptionalReplaceClause(out, startQ + REDACTED_LITERAL.length);
          out = replaced.out;
          i = replaced.nextPos;
          continue;
        }
        // Unquoted key=value pair (e.g. libpq/ODBC/DuckDB ATTACH 'host=db password=secret dbname=app')
        if (eqPos === afterKw && cursor === eqPos + 1 && cursor < out.length) {
          const first = out[cursor];
          const isParam =
            first === '?' ||
            first === ':' ||
            first === '@' ||
            (first === '$' && /[A-Za-z0-9_]/.test(out[cursor + 1] ?? ''));
          if (!isParam && !/[\s;'"`,)&]/.test(first)) {
            let end = cursor;
            while (end < out.length && !/[\s;'"`,)&]/.test(out[end])) end++;
            const rawVal = out.slice(cursor, end);
            if (rawVal.length > 0 && !/^(NULL|DEFAULT|TRUE|FALSE)$/i.test(rawVal)) {
              out = out.slice(0, cursor) + REDACTED_PASSWORD_PLACEHOLDER + out.slice(end);
              i = cursor + REDACTED_PASSWORD_PLACEHOLDER.length;
              continue;
            }
          }
        }
      } else {
        const lit = findQuotedLiteralAt(out, cursor);
        if (lit) {
          const [startQ, endQ] = lit;
          out = out.slice(0, startQ) + REDACTED_LITERAL + out.slice(endQ + 1);
          const replaced = redactOptionalReplaceClause(out, startQ + REDACTED_LITERAL.length);
          out = replaced.out;
          i = replaced.nextPos;
          continue;
        }
      }
      i = afterKw;
      continue;
    }
    i++;
  }

  // Pass 4: PRAGMA [schema.](key|rekey|hexkey|hexrekey) (= '<secret>' | ('<secret>'))
  for (let i = 0; i < out.length; ) {
    const afterPragma = matchPragmaKeyAt(out, i);
    if (afterPragma !== null) {
      const wsAfterKw = skipWs(out, afterPragma);
      if (out[wsAfterKw] === '=') {
        const litPos = skipWs(out, wsAfterKw + 1);
        const lit = findQuotedLiteralAt(out, litPos);
        if (lit) {
          const [, endQ] = lit;
          // Normalize spacing around '=' to ' = ' for consistent redaction output
          out = out.slice(0, afterPragma) + ' = ' + REDACTED_LITERAL + out.slice(endQ + 1);
          i = afterPragma + 3 + REDACTED_LITERAL.length;
          continue;
        }
      } else if (out[wsAfterKw] === '(') {
        const litPos = skipWs(out, wsAfterKw + 1);
        const lit = findQuotedLiteralAt(out, litPos);
        if (lit) {
          const [startQ, endQ] = lit;
          out = out.slice(0, startQ) + REDACTED_LITERAL + out.slice(endQ + 1);
          i = startQ + REDACTED_LITERAL.length;
          continue;
        }
      }
      i = afterPragma;
      continue;
    }
    i++;
  }

  // Pass 5: URI credentials (scheme://user:pass@host)
  out = out.replace(
    /([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)([^:/?#\s'"`]+):([^/?#\s'"`]+)@/g,
    `$1$2:${REDACTED_PASSWORD_PLACEHOLDER}@`
  );

  return out;
}

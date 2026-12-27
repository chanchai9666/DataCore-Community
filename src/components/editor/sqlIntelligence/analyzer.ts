import { unquoteIdentifier } from '../../../api/queryBuilder';
import { splitSqlStatementSpans } from '../../../api/sqlSplitter';

export interface ReferencedTableRef {
  schema?: string;
  table: string;
  alias?: string;
  role?: 'from' | 'join' | 'dml';
}

export interface CteRef {
  name: string;
  columns: string[];
  starSources?: ReferencedTableRef[];
}

export type SqlClause =
  | 'select'
  | 'from_join'
  | 'join_on'
  | 'where_having'
  | 'group_order'
  | 'insert_columns'
  | 'set_lhs'
  | 'set_rhs'
  | 'other';

export interface SqlCursorContext {
  statement: string;
  statementStart: number;
  cursorOffset: number;
  inNonCode: boolean;
  clause: SqlClause;
  isAfterJoinKeyword?: boolean;
  tables: ReferencedTableRef[];
  ctes: CteRef[];
  lastJoinTarget?: ReferencedTableRef;
}

type TokenKind =
  | 'word'
  | 'quoted_ident'
  | 'string'
  | 'comment'
  | 'number'
  | 'punct'
  | 'operator';

interface SqlToken {
  kind: TokenKind;
  text: string;
  upper: string;
  from: number;
  to: number;
  unclosed?: boolean;
}

const NON_ALIAS_KEYWORDS = new Set([
  'ON',
  'USING',
  'WHERE',
  'SET',
  'INNER',
  'LEFT',
  'RIGHT',
  'FULL',
  'OUTER',
  'CROSS',
  'NATURAL',
  'JOIN',
  'STRAIGHT_JOIN',
  'GROUP',
  'ORDER',
  'HAVING',
  'LIMIT',
  'OFFSET',
  'UNION',
  'EXCEPT',
  'INTERSECT',
  'FOR',
  'LOCK',
  'INTO',
  'VALUES',
  'SELECT',
  'AS',
  'RETURNING',
  'OUTPUT',
]);

const CLAUSE_BOUNDARY_KEYWORDS = new Set([
  'SELECT',
  'FROM',
  'WHERE',
  'GROUP',
  'ORDER',
  'HAVING',
  'LIMIT',
  'OFFSET',
  'UNION',
  'EXCEPT',
  'INTERSECT',
  'VALUES',
  'SET',
  'RETURNING',
  'JOIN',
  'INNER',
  'LEFT',
  'RIGHT',
  'FULL',
  'OUTER',
  'CROSS',
  'NATURAL',
  'STRAIGHT_JOIN',
  'ON',
  'USING',
]);

function isWordStart(ch: string): boolean {
  return /[A-Za-z_]/.test(ch);
}

function isWordPart(ch: string): boolean {
  return /[A-Za-z0-9_$]/.test(ch);
}

function tokenizeSql(sql: string, dialect?: string): SqlToken[] {
  const lower = (dialect || '').toLowerCase();
  const isMysql = lower.includes('mysql') || lower.includes('mariadb');
  const isMssql = lower.includes('mssql') || lower.includes('sqlserver') || lower === 'tds';
  const isSqlite = lower.includes('sqlite');
  const allowBackslash = !dialect || isMysql;
  const allowDollarQuote =
    !dialect || lower.includes('postgres') || lower.includes('duckdb');
  const allowBracketIdent = !dialect || isMssql || isSqlite;

  const tokens: SqlToken[] = [];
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
      const text = sql.slice(start, end);
      tokens.push({ kind: 'comment', text, upper: text, from: start, to: end });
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
      const text = sql.slice(start, i);
      tokens.push({
        kind: 'comment',
        text,
        upper: text,
        from: start,
        to: i,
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
        const text = sql.slice(start, end);
        tokens.push({
          kind: 'string',
          text,
          upper: text,
          from: start,
          to: end,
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
      const text = sql.slice(start, i);
      tokens.push({
        kind: 'string',
        text,
        upper: text,
        from: start,
        to: i,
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
        from: start,
        to: i,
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
        from: start,
        to: i,
        unclosed: !closed,
      });
      continue;
    }

    if (isWordStart(ch)) {
      const start = i;
      i++;
      while (i < sql.length && isWordPart(sql[i])) i++;
      const text = sql.slice(start, i);
      tokens.push({
        kind: 'word',
        text,
        upper: text.toUpperCase(),
        from: start,
        to: i,
      });
      continue;
    }

    if (/[0-9]/.test(ch)) {
      const start = i;
      i++;
      while (i < sql.length && /[0-9.]/.test(sql[i])) i++;
      const text = sql.slice(start, i);
      tokens.push({ kind: 'number', text, upper: text, from: start, to: i });
      continue;
    }

    if ('(),.;'.includes(ch)) {
      tokens.push({ kind: 'punct', text: ch, upper: ch, from: i, to: i + 1 });
      i++;
      continue;
    }

    tokens.push({ kind: 'operator', text: ch, upper: ch, from: i, to: i + 1 });
    i++;
  }

  return tokens;
}

function isIdentToken(tok: SqlToken | undefined): tok is SqlToken {
  return Boolean(tok && (tok.kind === 'word' || tok.kind === 'quoted_ident'));
}

function tokenIdentName(tok: SqlToken): string {
  return tok.kind === 'quoted_ident' ? unquoteIdentifier(tok.text) : tok.text;
}

function findMatchingParen(tokens: SqlToken[], openIdx: number): number {
  let depth = 0;
  for (let i = openIdx; i < tokens.length; i++) {
    if (tokens[i].text === '(') depth++;
    else if (tokens[i].text === ')') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return tokens.length - 1;
}

interface ProjectionResult {
  columns: string[];
  hasStar: boolean;
  starQualifiers: string[];
}

function inferSelectProjectionColumns(bodyTokens: SqlToken[]): ProjectionResult {
  const selectIdx = bodyTokens.findIndex((t) => t.kind === 'word' && t.upper === 'SELECT');
  if (selectIdx === -1) return { columns: [], hasStar: false, starQualifiers: [] };

  let depth = 0;
  let fromIdx = bodyTokens.length;
  for (let i = selectIdx + 1; i < bodyTokens.length; i++) {
    const t = bodyTokens[i];
    if (t.text === '(') depth++;
    else if (t.text === ')') depth = Math.max(0, depth - 1);
    else if (depth === 0 && t.kind === 'word' && t.upper === 'FROM') {
      fromIdx = i;
      break;
    }
  }

  const projTokens = bodyTokens.slice(selectIdx + 1, fromIdx);
  const items: SqlToken[][] = [];
  let current: SqlToken[] = [];
  depth = 0;
  for (const t of projTokens) {
    if (t.text === '(') depth++;
    else if (t.text === ')') depth = Math.max(0, depth - 1);
    if (depth === 0 && t.text === ',') {
      if (current.length > 0) items.push(current);
      current = [];
    } else {
      current.push(t);
    }
  }
  if (current.length > 0) items.push(current);

  const cols: string[] = [];
  const seen = new Set<string>();
  let hasStar = false;
  const starQualifiers: string[] = [];

  for (let item of items) {
    if (item.length === 0) continue;
    while (
      item.length > 0 &&
      item[0].kind === 'word' &&
      (item[0].upper === 'DISTINCT' || item[0].upper === 'ALL')
    ) {
      item = item.slice(1);
    }
    if (item.length === 0) continue;
    const last = item[item.length - 1];
    if (last.text === '*') {
      hasStar = true;
      if (item.length >= 3 && item[item.length - 2].text === '.' && isIdentToken(item[item.length - 3])) {
        starQualifiers.push(tokenIdentName(item[item.length - 3]));
      }
      continue;
    }
    if (isIdentToken(last)) {
      const name = tokenIdentName(last);
      if (name && !seen.has(name)) {
        seen.add(name);
        cols.push(name);
      }
    }
  }
  return { columns: cols, hasStar, starQualifiers };
}

function buildCteFromBody(name: string, bodyTokens: SqlToken[], explicitCols: string[] | null): CteRef {
  if (explicitCols && explicitCols.length > 0) {
    return { name, columns: explicitCols };
  }
  const proj = inferSelectProjectionColumns(bodyTokens);
  if (!proj.hasStar) {
    return { name, columns: proj.columns };
  }
  const bodyTables = extractTablesFromTokens(bodyTokens, true).tables;
  const starSources =
    proj.starQualifiers.length > 0
      ? bodyTables.filter((t) => {
          const q = (t.alias || t.table).toLowerCase();
          return proj.starQualifiers.some((sq) => sq.toLowerCase() === q);
        })
      : bodyTables;
  return {
    name,
    columns: proj.columns,
    starSources: starSources.length > 0 ? starSources : bodyTables,
  };
}

function extractCtesFromTokens(codeTokens: SqlToken[]): CteRef[] {
  if (codeTokens.length === 0 || codeTokens[0].kind !== 'word' || codeTokens[0].upper !== 'WITH') {
    return [];
  }

  const ctes: CteRef[] = [];
  let i = 1;
  if (codeTokens[i]?.kind === 'word' && codeTokens[i].upper === 'RECURSIVE') {
    i++;
  }

  while (i < codeTokens.length) {
    const nameTok = codeTokens[i];
    if (!isIdentToken(nameTok)) break;
    const cteName = tokenIdentName(nameTok);
    i++;

    let explicitCols: string[] | null = null;
    if (codeTokens[i]?.text === '(') {
      const closeParen = findMatchingParen(codeTokens, i);
      explicitCols = [];
      for (let j = i + 1; j < closeParen; j++) {
        if (isIdentToken(codeTokens[j])) {
          explicitCols.push(tokenIdentName(codeTokens[j]));
        }
      }
      i = closeParen + 1;
    }

    if (codeTokens[i]?.kind === 'word' && codeTokens[i].upper === 'AS') {
      i++;
    } else {
      break;
    }

    if (codeTokens[i]?.text !== '(') break;
    const closeBody = findMatchingParen(codeTokens, i);
    const bodyTokens = codeTokens.slice(i + 1, closeBody);
    ctes.push(buildCteFromBody(cteName, bodyTokens, explicitCols));

    i = closeBody + 1;
    if (codeTokens[i]?.text === ',') {
      i++;
      continue;
    }
    break;
  }

  return ctes;
}

function parseTableRefAt(
  tokens: SqlToken[],
  startIdx: number,
  role: 'from' | 'join' | 'dml'
): { ref: ReferencedTableRef; nextIdx: number } | null {
  const first = tokens[startIdx];
  if (!isIdentToken(first)) return null;

  let idx = startIdx + 1;
  let schema: string | undefined;
  let table = tokenIdentName(first);

  if (tokens[idx]?.text === '.' && isIdentToken(tokens[idx + 1])) {
    schema = table;
    table = tokenIdentName(tokens[idx + 1]);
    idx += 2;
  }

  let alias: string | undefined;
  if (tokens[idx]?.kind === 'word' && tokens[idx].upper === 'AS' && isIdentToken(tokens[idx + 1])) {
    const candidate = tokenIdentName(tokens[idx + 1]);
    if (!NON_ALIAS_KEYWORDS.has(candidate.toUpperCase())) {
      alias = candidate;
      idx += 2;
    }
  } else if (isIdentToken(tokens[idx])) {
    const candidate = tokenIdentName(tokens[idx]);
    if (
      (tokens[idx].kind === 'quoted_ident' || !NON_ALIAS_KEYWORDS.has(candidate.toUpperCase())) &&
      tokens[idx].text !== '('
    ) {
      alias = candidate;
      idx += 1;
    }
  }

  return { ref: { schema, table, alias, role }, nextIdx: idx };
}

function parseOptionalAliasAfterParen(
  tokens: SqlToken[],
  closeParenIdx: number
): { alias: string; nextIdx: number } | null {
  let idx = closeParenIdx + 1;
  if (tokens[idx]?.kind === 'word' && tokens[idx].upper === 'AS' && isIdentToken(tokens[idx + 1])) {
    const candidate = tokenIdentName(tokens[idx + 1]);
    if (!NON_ALIAS_KEYWORDS.has(candidate.toUpperCase())) {
      return { alias: candidate, nextIdx: idx + 2 };
    }
  } else if (isIdentToken(tokens[idx])) {
    const candidate = tokenIdentName(tokens[idx]);
    if (tokens[idx].kind === 'quoted_ident' || !NON_ALIAS_KEYWORDS.has(candidate.toUpperCase())) {
      return { alias: candidate, nextIdx: idx + 1 };
    }
  }
  return null;
}

function extractTablesFromTokens(
  codeTokens: SqlToken[],
  topLevelOnly = false
): {
  tables: ReferencedTableRef[];
  derivedCtes: CteRef[];
  lastJoinTarget?: ReferencedTableRef;
} {
  const tables: ReferencedTableRef[] = [];
  const derivedCtes: CteRef[] = [];
  const seen = new Set<string>();
  let lastJoinTarget: ReferencedTableRef | undefined;

  const pushRef = (ref: ReferencedTableRef) => {
    const key = `${ref.schema || ''}\0${ref.table}\0${ref.alias || ''}`;
    if (!seen.has(key)) {
      seen.add(key);
      tables.push(ref);
    }
  };

  let depth = 0;
  for (let i = 0; i < codeTokens.length; i++) {
    const tok = codeTokens[i];
    if (tok.text === '(') {
      depth++;
      continue;
    }
    if (tok.text === ')') {
      depth = Math.max(0, depth - 1);
      continue;
    }
    if (topLevelOnly && depth > 0) continue;
    if (tok.kind !== 'word') continue;

    if (tok.upper === 'FROM' || tok.upper === 'JOIN') {
      const role = tok.upper === 'JOIN' ? 'join' : 'from';
      if (codeTokens[i + 1]?.text === '(') {
        const closeIdx = findMatchingParen(codeTokens, i + 1);
        const bodyTokens = codeTokens.slice(i + 2, closeIdx);
        const aliasInfo = parseOptionalAliasAfterParen(codeTokens, closeIdx);
        if (aliasInfo) {
          derivedCtes.push(buildCteFromBody(aliasInfo.alias, bodyTokens, null));
          const derivedRef: ReferencedTableRef = { table: aliasInfo.alias, role };
          pushRef(derivedRef);
          if (role === 'join') lastJoinTarget = derivedRef;
        }
        continue;
      }

      const parsed = parseTableRefAt(codeTokens, i + 1, role);
      if (parsed) {
        pushRef(parsed.ref);
        if (role === 'join') lastJoinTarget = parsed.ref;
        let next = parsed.nextIdx;
        while (role === 'from' && codeTokens[next]?.text === ',') {
          const commaParsed = parseTableRefAt(codeTokens, next + 1, 'from');
          if (!commaParsed) break;
          pushRef(commaParsed.ref);
          next = commaParsed.nextIdx;
        }
      }
      continue;
    }

    if (tok.upper === 'UPDATE') {
      const parsed = parseTableRefAt(codeTokens, i + 1, 'dml');
      if (parsed) pushRef(parsed.ref);
      continue;
    }

    if (tok.upper === 'INSERT' && codeTokens[i + 1]?.kind === 'word' && codeTokens[i + 1].upper === 'INTO') {
      const parsed = parseTableRefAt(codeTokens, i + 2, 'dml');
      if (parsed) pushRef(parsed.ref);
    }
  }

  return { tables, derivedCtes, lastJoinTarget };
}

function findActiveScopeTokens(codeTokens: SqlToken[], cursorOffset: number): SqlToken[] {
  const stack: { openIdx: number; isSubquery: boolean }[] = [];
  let bestRange: { start: number; end: number } | null = null;

  for (let i = 0; i < codeTokens.length; i++) {
    const t = codeTokens[i];
    if (t.text === '(') {
      const next = codeTokens[i + 1];
      const isSubquery = Boolean(
        next && next.kind === 'word' && (next.upper === 'SELECT' || next.upper === 'WITH')
      );
      stack.push({ openIdx: i, isSubquery });
    } else if (t.text === ')') {
      const top = stack.pop();
      if (top && top.isSubquery) {
        const openTok = codeTokens[top.openIdx];
        if (cursorOffset > openTok.from && cursorOffset <= t.from) {
          if (!bestRange || top.openIdx + 1 > bestRange.start) {
            bestRange = { start: top.openIdx + 1, end: i };
          }
        }
      }
    }
  }

  // Handle unclosed subquery parentheses when cursor is still typing inside `(SELECT ...`
  for (const unclosed of stack) {
    if (!unclosed.isSubquery) continue;
    const openTok = codeTokens[unclosed.openIdx];
    if (cursorOffset > openTok.from) {
      if (!bestRange || unclosed.openIdx + 1 > bestRange.start) {
        bestRange = { start: unclosed.openIdx + 1, end: codeTokens.length };
      }
    }
  }

  return bestRange ? codeTokens.slice(bestRange.start, bestRange.end) : codeTokens;
}

function detectClauseBeforeCursor(beforeTokens: SqlToken[]): {
  clause: SqlClause;
  isAfterJoinKeyword?: boolean;
} {
  if (beforeTokens.length === 0) return { clause: 'other' };

  let parenDepth = 0;
  let openParenIdx = -1;
  for (let i = beforeTokens.length - 1; i >= 0; i--) {
    const t = beforeTokens[i];
    if (t.text === ')') parenDepth++;
    else if (t.text === '(') {
      if (parenDepth === 0) {
        openParenIdx = i;
        break;
      }
      parenDepth--;
    }
  }

  if (openParenIdx >= 3) {
    const slice = beforeTokens.slice(Math.max(0, openParenIdx - 5), openParenIdx);
    const hasInsertInto = slice.some(
      (t, idx) =>
        t.kind === 'word' &&
        t.upper === 'INSERT' &&
        slice[idx + 1]?.kind === 'word' &&
        slice[idx + 1].upper === 'INTO'
    );
    if (hasInsertInto) {
      return { clause: 'insert_columns' };
    }
  }

  let depth = 0;
  let sawEqualsAfterSet = false;
  let sawCommaAfterSet = false;
  for (let i = beforeTokens.length - 1; i >= 0; i--) {
    const t = beforeTokens[i];
    if (t.text === ')') {
      depth++;
      continue;
    }
    if (t.text === '(') {
      if (depth > 0) {
        depth--;
        continue;
      }
      break;
    }
    if (depth > 0) continue;

    if (t.text === '=' && !sawCommaAfterSet) {
      sawEqualsAfterSet = true;
    } else if (t.text === ',' && !sawEqualsAfterSet) {
      sawCommaAfterSet = true;
    }

    if (t.kind !== 'word') continue;

    if (t.upper === 'SET') {
      return { clause: sawEqualsAfterSet && !sawCommaAfterSet ? 'set_rhs' : 'set_lhs' };
    }
    if (t.upper === 'ON') {
      return { clause: 'join_on' };
    }
    if (t.upper === 'WHERE' || t.upper === 'HAVING') {
      return { clause: 'where_having' };
    }
    if (t.upper === 'GROUP' || t.upper === 'ORDER' || t.upper === 'PARTITION') {
      return { clause: 'group_order' };
    }
    if (t.upper === 'FROM' || t.upper === 'JOIN' || t.upper === 'INTO' || t.upper === 'UPDATE') {
      const isJoin = t.upper === 'JOIN';
      if (t.upper === 'FROM' || isJoin) {
        const afterKw = beforeTokens.slice(i + 1);
        const lastMeaningful = afterKw[afterKw.length - 1];
        if (!lastMeaningful || lastMeaningful.text === ',' || lastMeaningful.text === '.') {
          return { clause: 'from_join', isAfterJoinKeyword: isJoin };
        }
        if (afterKw.length === 1 && isIdentToken(afterKw[0])) {
          return { clause: 'from_join', isAfterJoinKeyword: isJoin };
        }
        if (
          afterKw.length === 3 &&
          isIdentToken(afterKw[0]) &&
          afterKw[1].text === '.' &&
          isIdentToken(afterKw[2])
        ) {
          return { clause: 'from_join', isAfterJoinKeyword: isJoin };
        }
        return { clause: 'other' };
      }
      return { clause: 'from_join' };
    }
    if (t.upper === 'SELECT') {
      return { clause: 'select' };
    }
    if (CLAUSE_BOUNDARY_KEYWORDS.has(t.upper)) {
      return { clause: 'other' };
    }
  }

  return { clause: 'other' };
}

/**
 * Analyzes the SQL statement around `cursorPos`, returning clause, scoped referenced tables,
 * CTEs (with SELECT * propagation), derived tables, and string/comment state.
 */
export function analyzeSqlContext(
  doc: string,
  cursorPos: number,
  driver?: string
): SqlCursorContext {
  const spans = splitSqlStatementSpans(doc, driver);
  const offset = Math.max(0, Math.min(cursorPos, doc.length));
  const activeSpan =
    spans.find((s) => offset >= s.start && offset <= s.delimEnd) ??
    spans[spans.length - 1];

  const statement = activeSpan ? activeSpan.text : '';
  const statementStart = activeSpan ? activeSpan.start : 0;
  const cursorOffset = Math.max(0, offset - statementStart);

  const tokens = tokenizeSql(statement, driver);

  const inNonCode = tokens.some((t) => {
    if (t.kind !== 'string' && t.kind !== 'comment') return false;
    if (t.unclosed) {
      return cursorOffset > t.from;
    }
    const isLineComment =
      t.kind === 'comment' && (t.text.startsWith('--') || t.text.startsWith('#'));
    if (isLineComment) {
      return cursorOffset > t.from && cursorOffset <= t.to;
    }
    return cursorOffset > t.from && cursorOffset < t.to;
  });

  const codeTokens = tokens.filter((t) => t.kind !== 'comment');
  const statementCtes = extractCtesFromTokens(codeTokens);
  const scopeTokens = findActiveScopeTokens(codeTokens, cursorOffset);
  const beforeTokens = scopeTokens.filter(
    (t) => t.to <= cursorOffset || (t.from < cursorOffset && cursorOffset <= t.to)
  );

  const { tables, derivedCtes, lastJoinTarget } = extractTablesFromTokens(scopeTokens, true);
  const ctes = [...statementCtes, ...derivedCtes];
  const { clause, isAfterJoinKeyword } = detectClauseBeforeCursor(beforeTokens);

  return {
    statement,
    statementStart,
    cursorOffset,
    inNonCode,
    clause,
    isAfterJoinKeyword,
    tables,
    ctes,
    lastJoinTarget,
  };
}

/**
 * Extracts table references (and optional aliases) from `FROM`, `JOIN`, `UPDATE`, and `INSERT INTO`
 * while ignoring strings and comments.
 */
export function extractReferencedTables(
  sqlText: string,
  driver?: string
): ReferencedTableRef[] {
  const tokens = tokenizeSql(sqlText, driver).filter((t) => t.kind !== 'comment');
  return extractTablesFromTokens(tokens, false).tables;
}

/**
 * Extracts unique schema/database names referenced via `<schema>.<table>`.
 */
export function extractReferencedSchemas(sqlText: string, driver?: string): string[] {
  const seen = new Set<string>();
  const schemas: string[] = [];
  for (const ref of extractReferencedTables(sqlText, driver)) {
    if (ref.schema && !seen.has(ref.schema)) {
      seen.add(ref.schema);
      schemas.push(ref.schema);
    }
  }
  return schemas;
}

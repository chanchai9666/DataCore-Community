/**
 * Splits multiple SQL statements while respecting:
 * - Single quotes ('...') with '' and \' escaping
 * - Double quotes ("...") with "" and \" escaping
 * - Backtick quotes (`...`) with `` escaping
 * - PostgreSQL dollar-quoted strings ($$ ... $$ and $tag$ ... $tag$)
 * - Single-line comments (-- ...)
 * - Nested block comments (/* ... /* ... *\/ ... *\/)
 * - MySQL/MariaDB DELIMITER directives (DELIMITER $$ ... END$$ DELIMITER ;)
 * - MySQL/MSSQL compound BEGIN...END blocks in CREATE/ALTER routines
 */
function isSqlIdentChar(ch: string | undefined): boolean {
  return ch !== undefined && /[A-Za-z0-9_$]/.test(ch);
}

function peekNextUpperWord(sql: string, fromIdx: number): string | null {
  let j = fromIdx;
  while (j < sql.length && /\s/.test(sql[j])) j++;
  if (!isSqlIdentChar(sql[j])) return null;
  let end = j;
  while (end < sql.length && isSqlIdentChar(sql[end])) end++;
  return sql.slice(j, end).toUpperCase();
}

function isRoutineHeader(headWords: string[]): boolean {
  if (headWords.length < 2) return false;
  const first = headWords[0];
  if (first !== 'CREATE' && first !== 'ALTER') return false;
  return headWords.some(
    (w) => w === 'PROCEDURE' || w === 'PROC' || w === 'FUNCTION' || w === 'TRIGGER'
  );
}

export interface SqlStatementSpan {
  text: string;
  start: number;
  end: number;
  delimEnd: number;
}

export function splitSqlStatementSpans(sql: string, dialect?: string): SqlStatementSpan[] {
  const lowerDialect = dialect?.toLowerCase() ?? '';
  const isMysql = lowerDialect.includes('mysql') || lowerDialect.includes('mariadb');
  const isMssql = lowerDialect.includes('mssql') || lowerDialect.includes('sqlserver');
  const isSqlite = lowerDialect.includes('sqlite');
  const isPostgresOrDuck =
    !dialect || lowerDialect.includes('postgres') || lowerDialect.includes('duckdb');
  const allowBackslashEscape = dialect ? isMysql : true;
  const allowEString = isPostgresOrDuck;
  const allowDollarQuote = isPostgresOrDuck;
  const allowHashComment = isMysql;
  const allowBracketIdent = isMssql || isSqlite;
  const allowNestedBlockComment = !dialect || isPostgresOrDuck || isMssql;
  const trackCompoundBeginEnd = isMysql || isMssql;

  const statements: SqlStatementSpan[] = [];
  let current = '';
  let segmentStart = 0;
  let activeDelimiter = ';';
  let inSingleQuote = false;
  let singleQuoteBackslashEscape = false;
  let inDoubleQuote = false;
  let inBacktick = false;
  let inBracket = false;
  let dollarTag: string | null = null;
  let inLineComment = false;
  let blockCommentDepth = 0;

  let stmtHeadWords: string[] = [];
  let prevUpperWord = '';
  let beginDepth = 0;
  let caseDepth = 0;
  let inMssqlDeclareBatch = false;

  const flushCurrent = (delimEnd: number, nextSegmentStart: number) => {
    const trimmed = current.trim();
    if (trimmed.length > 0) {
      const leadingWs = current.length - current.trimStart().length;
      const start = segmentStart + leadingWs;
      statements.push({
        text: trimmed,
        start,
        end: start + trimmed.length,
        delimEnd,
      });
    }
    current = '';
    segmentStart = nextSegmentStart;
    stmtHeadWords = [];
    prevUpperWord = '';
    beginDepth = 0;
    caseDepth = 0;
    inMssqlDeclareBatch = false;
  };

  for (let i = 0; i < sql.length; i++) {
    const char = sql[i];
    const next = sql[i + 1];

    // 1. Single-line comment (-- ... or MySQL # ...)
    if (inLineComment) {
      current += char;
      if (char === '\n') {
        inLineComment = false;
      }
      continue;
    }

    // 2. Block comment (/* ... */, supporting nested depth only for dialects that allow it)
    if (blockCommentDepth > 0) {
      if (allowNestedBlockComment && char === '/' && next === '*') {
        blockCommentDepth++;
        current += '/*';
        i++;
        continue;
      }
      if (char === '*' && next === '/') {
        blockCommentDepth--;
        current += '*/';
        i++;
        continue;
      }
      current += char;
      continue;
    }

    // 3. PostgreSQL / DuckDB dollar-quoted strings ($$ ... $$ or $tag$ ... $tag$)
    if (dollarTag !== null) {
      if (sql.startsWith(dollarTag, i)) {
        current += dollarTag;
        i += dollarTag.length - 1;
        dollarTag = null;
        continue;
      }
      current += char;
      continue;
    }

    // 4. Single-quoted string ('...')
    if (inSingleQuote) {
      current += char;
      if (singleQuoteBackslashEscape && char === '\\' && next !== undefined) {
        current += next;
        i++;
        continue;
      }
      if (char === "'") {
        if (next === "'") {
          current += "'";
          i++;
        } else {
          inSingleQuote = false;
          singleQuoteBackslashEscape = false;
        }
      }
      continue;
    }

    // 5. Double-quoted identifier ("...")
    if (inDoubleQuote) {
      current += char;
      if (allowBackslashEscape && char === '\\' && next !== undefined) {
        current += next;
        i++;
        continue;
      }
      if (char === '"') {
        if (next === '"') {
          current += '"';
          i++;
        } else {
          inDoubleQuote = false;
        }
      }
      continue;
    }

    // 6. Backtick identifier (`...`)
    if (inBacktick) {
      current += char;
      if (char === '`') {
        if (next === '`') {
          current += '`';
          i++;
        } else {
          inBacktick = false;
        }
      }
      continue;
    }

    // 6b. Bracketed identifier ([...]) for MSSQL / SQLite
    if (inBracket) {
      current += char;
      if (char === ']') {
        if (isMssql && next === ']') {
          current += ']';
          i++;
        } else {
          inBracket = false;
        }
      }
      continue;
    }

    // 7. Check for start of comments
    if (char === '-' && next === '-') {
      inLineComment = true;
      current += '--';
      i++;
      continue;
    }

    if (allowHashComment && char === '#') {
      inLineComment = true;
      current += '#';
      continue;
    }

    if (char === '/' && next === '*') {
      blockCommentDepth = 1;
      current += '/*';
      i++;
      continue;
    }

    // 7b. MSSQL standalone GO batch separator line
    if (isMssql && (i === 0 || sql[i - 1] === '\n')) {
      const lineEndIdx = sql.indexOf('\n', i);
      const lineSlice = lineEndIdx === -1 ? sql.slice(i) : sql.slice(i, lineEndIdx);
      if (/^[ \t]*GO(?:[ \t]+\d+)?[ \t]*(?:--.*)?\r?$/i.test(lineSlice)) {
        const nextStart = lineEndIdx === -1 ? sql.length : lineEndIdx + 1;
        flushCurrent(i, nextStart);
        i = lineEndIdx === -1 ? sql.length - 1 : lineEndIdx;
        continue;
      }
    }

    // 7c. MySQL / MariaDB DELIMITER directive line (client-side delimiter switch, not sent to server)
    if (isMysql && (i === 0 || sql[i - 1] === '\n')) {
      const lineEndIdx = sql.indexOf('\n', i);
      const lineSlice = lineEndIdx === -1 ? sql.slice(i) : sql.slice(i, lineEndIdx);
      const delimMatch = lineSlice.match(
        /^[ \t]*DELIMITER[ \t]+(\S+)[ \t]*(?:(?:--|#)[^\r\n]*)?\r?$/i
      );
      if (delimMatch) {
        const nextStart = lineEndIdx === -1 ? sql.length : lineEndIdx + 1;
        flushCurrent(i, nextStart);
        activeDelimiter = delimMatch[1];
        i = lineEndIdx === -1 ? sql.length - 1 : lineEndIdx;
        continue;
      }
    }

    // 8. Check for start of PostgreSQL / DuckDB dollar-quoted strings
    if (allowDollarQuote && char === '$') {
      const match = sql.slice(i).match(/^\$([A-Za-z_][A-Za-z0-9_]*)?\$/);
      if (match) {
        dollarTag = match[0];
        current += dollarTag;
        i += dollarTag.length - 1;
        continue;
      }
    }

    // 8b. Check for PostgreSQL / DuckDB E'...' escape string literal
    if (
      allowEString &&
      (char === 'E' || char === 'e') &&
      next === "'" &&
      (i === 0 || !/[A-Za-z0-9_]/.test(sql[i - 1]))
    ) {
      inSingleQuote = true;
      singleQuoteBackslashEscape = true;
      current += char + "'";
      i++;
      continue;
    }

    // 9. Check for start of quotes
    if (char === "'") {
      inSingleQuote = true;
      singleQuoteBackslashEscape = allowBackslashEscape;
      current += char;
      continue;
    }
    if (char === '"') {
      inDoubleQuote = true;
      current += char;
      continue;
    }
    if (char === '`') {
      inBacktick = true;
      current += char;
      continue;
    }
    if (allowBracketIdent && char === '[') {
      inBracket = true;
      current += char;
      continue;
    }

    // 10. Statement delimiter (respect custom DELIMITER, compound BEGIN...END, or T-SQL DECLARE @var batch)
    if (
      (activeDelimiter !== ';' || (beginDepth === 0 && !inMssqlDeclareBatch)) &&
      sql.startsWith(activeDelimiter, i)
    ) {
      const nextStart = i + activeDelimiter.length;
      flushCurrent(nextStart, nextStart);
      i += activeDelimiter.length - 1;
      continue;
    }

    // 11. Track routine headers and BEGIN...END depth for semicolon-delimited routines
    if (
      trackCompoundBeginEnd &&
      activeDelimiter === ';' &&
      isSqlIdentChar(char) &&
      (i === 0 || !isSqlIdentChar(sql[i - 1]))
    ) {
      let wordEnd = i + 1;
      while (wordEnd < sql.length && isSqlIdentChar(sql[wordEnd])) {
        wordEnd++;
      }
      const word = sql.slice(i, wordEnd).toUpperCase();
      if (stmtHeadWords.length < 6) {
        stmtHeadWords.push(word);
      }

      // Preserve T-SQL batch scope for top-level DECLARE @var until GO or end of script
      if (isMssql && beginDepth === 0 && word === 'DECLARE' && /^\s+@/.test(sql.slice(wordEnd))) {
        inMssqlDeclareBatch = true;
      }

      if (isRoutineHeader(stmtHeadWords)) {
        if (word === 'BEGIN') {
          const nextWord = peekNextUpperWord(sql, wordEnd);
          if (
            nextWord !== 'TRANSACTION' &&
            nextWord !== 'TRAN' &&
            nextWord !== 'WORK' &&
            nextWord !== 'DISTRIBUTED' &&
            nextWord !== 'DIALOG' &&
            nextWord !== 'CONVERSATION'
          ) {
            beginDepth++;
          }
        } else if (word === 'CASE' && prevUpperWord !== 'END') {
          caseDepth++;
        } else if (word === 'END') {
          const nextWord = peekNextUpperWord(sql, wordEnd);
          if (
            nextWord === 'IF' ||
            nextWord === 'LOOP' ||
            nextWord === 'WHILE' ||
            nextWord === 'REPEAT'
          ) {
            // MySQL compound control-flow terminator; does not close BEGIN
          } else if (nextWord === 'CASE') {
            if (caseDepth > 0) {
              caseDepth--;
            }
          } else if (caseDepth > 0) {
            caseDepth--;
          } else if (beginDepth > 0) {
            beginDepth--;
          }
        }
      }

      prevUpperWord = word;
      current += sql.slice(i, wordEnd);
      i = wordEnd - 1;
      continue;
    }

    current += char;
  }

  flushCurrent(sql.length, sql.length);

  return statements;
}

export function splitSqlStatements(sql: string, dialect?: string): string[] {
  return splitSqlStatementSpans(sql, dialect).map((s) => s.text);
}

/**
 * Extracts the single SQL statement under or immediately preceding `cursorOffset`.
 * Falls back to the last statement when the cursor is in trailing whitespace after all statements.
 */
export function extractStatementAtCursor(
  sql: string,
  cursorOffset: number,
  dialect?: string
): string {
  const spans = splitSqlStatementSpans(sql, dialect);
  if (spans.length === 0) return '';
  const offset = Math.max(0, Math.min(cursorOffset, sql.length));
  for (const span of spans) {
    if (offset <= span.delimEnd) {
      return span.text;
    }
  }
  return spans[spans.length - 1].text;
}

/**
 * Returns true if the SQL text contains client-side batch/delimiter directives
 * (e.g. MySQL `DELIMITER //` or MSSQL `GO`) that must not be sent verbatim to the server.
 */
export function hasClientSqlDirective(sql: string, dialect?: string): boolean {
  const norm = (dialect || '').toLowerCase();
  if (norm.includes('mysql') || norm.includes('mariadb')) {
    return /^[ \t]*DELIMITER[ \t]+\S+/im.test(sql);
  }
  if (norm.includes('mssql') || norm.includes('sqlserver') || norm === 'tds') {
    return /^[ \t]*GO(?:[ \t]+\d+)?[ \t]*(?:--.*)?\r?$/im.test(sql);
  }
  return false;
}

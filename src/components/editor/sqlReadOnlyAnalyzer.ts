const READ_ONLY_WRITE_KEYWORDS = new Set([
  'INSERT',
  'UPDATE',
  'DELETE',
  'DROP',
  'ALTER',
  'CREATE',
  'TRUNCATE',
  'REPLACE',
  'MERGE',
  'UPSERT',
  'GRANT',
  'REVOKE',
]);

const READ_ONLY_ADMIN_KEYWORDS = new Set([
  'SET',
  'DO',
  'PRAGMA',
  'EXEC',
  'EXECUTE',
  'CALL',
  'COPY',
  'ATTACH',
  'DETACH',
  'VACUUM',
  'REINDEX',
  'LOAD',
  'EXPORT',
  'IMPORT',
  'COMMENT',
  'LOCK',
  'RENAME',
  'RESET',
  'DISCARD',
  'PREPARE',
  'DEALLOCATE',
  'BULK',
  'DBCC',
  'SHUTDOWN',
  'RECONFIGURE',
  'BACKUP',
  'RESTORE',
]);

export function tokenizeSqlForReadOnly(
  sql: string,
  driver?: string
): Array<Array<{ word: string; depth: number }>> {
  const lowerDriver = (driver || '').toLowerCase();
  const isMysql = lowerDriver.includes('mysql') || lowerDriver.includes('mariadb');
  const isMssql = lowerDriver.includes('mssql') || lowerDriver.includes('sqlserver');
  const isPgOrDuck = !driver || lowerDriver.includes('postgres') || lowerDriver.includes('duckdb');
  const allowBracket = isMssql || lowerDriver.includes('sqlite');

  const statements: Array<Array<{ word: string; depth: number }>> = [[]];
  let i = 0;
  const len = sql.length;
  let depth = 0;
  let inMysqlConditional = false;

  while (i < len) {
    const ch = sql[i];
    const next = sql[i + 1];

    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (inMysqlConditional && ch === '*' && next === '/') {
      inMysqlConditional = false;
      i += 2;
      continue;
    }
    if (ch === '-' && next === '-') {
      i += 2;
      while (i < len && sql[i] !== '\n') i++;
      continue;
    }
    if (isMysql && ch === '#') {
      i++;
      while (i < len && sql[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && next === '*') {
      if (isMysql && sql[i + 2] === '!') {
        i += 3;
        while (i < len && /[0-9]/.test(sql[i])) i++;
        inMysqlConditional = true;
        continue;
      }
      i += 2;
      let commentDepth = 1;
      while (i < len && commentDepth > 0) {
        if (!isMysql && sql[i] === '/' && sql[i + 1] === '*') {
          commentDepth++;
          i += 2;
          continue;
        }
        if (sql[i] === '*' && sql[i + 1] === '/') {
          commentDepth--;
          i += 2;
          continue;
        }
        i++;
      }
      continue;
    }
    if (isPgOrDuck && ch === '$') {
      const m = sql.slice(i).match(/^\$([A-Za-z_][A-Za-z0-9_]*)?\$/);
      if (m) {
        const tag = m[0];
        i += tag.length;
        const closeIdx = sql.indexOf(tag, i);
        i = closeIdx !== -1 ? closeIdx + tag.length : len;
        continue;
      }
    }
    const isPgEscapeStr =
      isPgOrDuck &&
      (ch === 'E' || ch === 'e') &&
      next === "'" &&
      (i === 0 || !/[A-Za-z0-9_]/.test(sql[i - 1]));
    if (ch === "'" || isPgEscapeStr) {
      const allowBackslash = isMysql || isPgEscapeStr;
      i += isPgEscapeStr ? 2 : 1;
      while (i < len) {
        if (allowBackslash && sql[i] === '\\' && i + 1 < len) {
          i += 2;
          continue;
        }
        if (sql[i] === "'") {
          if (sql[i + 1] === "'") {
            i += 2;
            continue;
          }
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    if (ch === '"' || ch === '`') {
      const q = ch;
      const allowBackslash = isMysql && q === '"';
      i++;
      while (i < len) {
        if (allowBackslash && sql[i] === '\\' && i + 1 < len) {
          i += 2;
          continue;
        }
        if (sql[i] === q) {
          if (sql[i + 1] === q) {
            i += 2;
            continue;
          }
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    if (allowBracket && ch === '[') {
      i++;
      while (i < len) {
        if (sql[i] === ']') {
          if (isMssql && sql[i + 1] === ']') {
            i += 2;
            continue;
          }
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    if (ch === '(') {
      depth++;
      i++;
      continue;
    }
    if (ch === ')') {
      depth = Math.max(0, depth - 1);
      i++;
      continue;
    }
    if (ch === ';') {
      if (statements[statements.length - 1].length > 0) {
        statements.push([]);
      }
      i++;
      continue;
    }
    if (/[A-Za-z0-9_]/.test(ch)) {
      const start = i;
      while (i < len && /[A-Za-z0-9_]/.test(sql[i])) i++;
      const word = sql.slice(start, i).toUpperCase();
      if (isMssql && depth === 0 && word === 'GO') {
        if (statements[statements.length - 1].length > 0) {
          statements.push([]);
        }
        continue;
      }
      statements[statements.length - 1].push({ word, depth });
      continue;
    }
    i++;
  }

  return statements.filter((s) => s.length > 0);
}

export function isWriteQuery(sql: string, driver?: string): boolean {
  if (!sql || !sql.trim()) return false;
  const isMssql =
    (driver || '').toLowerCase().includes('mssql') ||
    (driver || '').toLowerCase().includes('sqlserver');
  const statements = tokenizeSqlForReadOnly(sql, driver);

  for (const stmt of statements) {
    const first = stmt[0]?.word;
    if (!first) continue;

    if (READ_ONLY_WRITE_KEYWORDS.has(first) || READ_ONLY_ADMIN_KEYWORDS.has(first)) {
      return true;
    }
    if (first === 'WITH' && stmt.some((t) => READ_ONLY_WRITE_KEYWORDS.has(t.word))) {
      return true;
    }
    if (
      (first === 'SELECT' || first === 'WITH') &&
      stmt.some(
        (t) =>
          t.depth === 0 &&
          (t.word === 'INTO' || t.word === 'OUTFILE' || t.word === 'DUMPFILE')
      )
    ) {
      return true;
    }
    if (first === 'BEGIN' || first === 'START') {
      const hasReadWrite = stmt.some(
        (t, idx) => t.word === 'READ' && stmt[idx + 1]?.word === 'WRITE'
      );
      if (
        hasReadWrite ||
        stmt
          .slice(1)
          .some((t) => READ_ONLY_WRITE_KEYWORDS.has(t.word) || READ_ONLY_ADMIN_KEYWORDS.has(t.word))
      ) {
        return true;
      }
    }
    if (
      first === 'EXPLAIN' &&
      stmt
        .slice(1)
        .some(
          (t) =>
            t.word === 'ANALYZE' ||
            t.word === 'ANALYSE' ||
            READ_ONLY_WRITE_KEYWORDS.has(t.word) ||
            READ_ONLY_ADMIN_KEYWORDS.has(t.word)
        )
    ) {
      return true;
    }
    if (
      isMssql &&
      stmt.some(
        (t) =>
          t.depth === 0 &&
          (READ_ONLY_WRITE_KEYWORDS.has(t.word) || READ_ONLY_ADMIN_KEYWORDS.has(t.word))
      )
    ) {
      return true;
    }
  }
  return false;
}

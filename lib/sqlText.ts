/**
 * SQL text helpers: split scripts into statements, classify them, quote names,
 * and map DuckDB error messages back to positions in the SQL.
 */

export interface SqlStatement {
  /** The statement, including comments in front of it, without its semicolon. */
  text: string;
  /** Offsets of `text` in the script it was split from. */
  from: number;
  to: number;
}

const WORD = /[\p{L}_][\p{L}\p{N}_$]*/uy;
const DOLLAR_QUOTE = /\$(?:[\p{L}_][\p{L}\p{N}_]*)?\$/uy;
const LEADING_COMMENTS = /^(?:\s|--.*\n|\/\*[\s\S]*?\*\/)+/;

function wordAt(sql: string, offset: number): string {
  WORD.lastIndex = offset;
  return WORD.exec(sql)?.[0] ?? '';
}

/**
 * Offset just past the string, quoted name or comment that starts at `i`, or
 * `i` itself when none starts there. Unterminated ones run to the end.
 */
function skipOpaque(sql: string, i: number): number {
  const c = sql[i];

  if (c === "'" || c === '"') {
    // E'...' strings also allow backslash escapes
    const backslashEscapes = c === "'" && /(^|[^\p{L}\p{N}_])e$/iu.test(sql.slice(Math.max(0, i - 2), i));
    for (let j = i + 1; j < sql.length; j++) {
      if (backslashEscapes && sql[j] === '\\') j++;
      else if (sql[j] === c && sql[j + 1] === c) j++;
      else if (sql[j] === c) return j + 1;
    }
    return sql.length;
  }

  if (sql.startsWith('--', i)) {
    const end = sql.indexOf('\n', i);
    return end === -1 ? sql.length : end;
  }

  if (sql.startsWith('/*', i)) {
    // Block comments nest
    let depth = 1;
    let j = i + 2;
    while (j < sql.length && depth > 0) {
      if (sql.startsWith('/*', j)) { depth++; j += 2; }
      else if (sql.startsWith('*/', j)) { depth--; j += 2; }
      else j++;
    }
    return j;
  }

  // Names can contain dollar signs, just not start with them
  if (c === '$' && !/[\p{L}\p{N}_$]/u.test(sql[i - 1] ?? '')) {
    DOLLAR_QUOTE.lastIndex = i;
    const tag = DOLLAR_QUOTE.exec(sql)?.[0];
    if (tag) {
      const end = sql.indexOf(tag, i + tag.length);
      return end === -1 ? sql.length : end + tag.length;
    }
  }

  return i;
}

/** Split a script on its semicolons, dropping parts that contain no SQL. */
export function splitStatements(sql: string): SqlStatement[] {
  const statements: SqlStatement[] = [];
  let start = 0;
  let hasCode = false;

  const endStatement = (end: number) => {
    if (hasCode) {
      const raw = sql.slice(start, end);
      const from = start + (raw.length - raw.trimStart().length);
      const text = raw.trim();
      statements.push({ text, from, to: from + text.length });
    }
    hasCode = false;
  };

  for (let i = 0; i < sql.length;) {
    const past = skipOpaque(sql, i);
    if (past > i) {
      const isComment = sql[i] === '-' || sql[i] === '/';
      if (!isComment) hasCode = true;
      i = past;
      continue;
    }
    if (sql[i] === ';') {
      endStatement(i);
      start = i + 1;
    } else if (!/\s/.test(sql[i])) {
      hasCode = true;
    }
    i++;
  }
  endStatement(sql.length);
  return statements;
}

/**
 * The statement the cursor is in. Between statements, that is the one ending on
 * the cursor's line, otherwise the next one.
 */
export function statementAt(sql: string, offset: number): SqlStatement | null {
  let previous: SqlStatement | null = null;
  for (const statement of splitStatements(sql)) {
    if (offset < statement.from) {
      const onPreviousLine = previous !== null && !sql.slice(previous.to, offset).includes('\n');
      return onPreviousLine ? previous : statement;
    }
    if (offset <= statement.to) return statement;
    previous = statement;
  }
  return previous;
}

/**
 * What statements that leave tables and their data alone do, by keyword:
 * `query` reads data, `metadata` describes it, `session` affects the connection.
 */
const READ_STATEMENTS: Record<string, 'query' | 'metadata' | 'session' | undefined> = {
  SELECT: 'query', FROM: 'query', VALUES: 'query', TABLE: 'query', PIVOT: 'query', UNPIVOT: 'query',
  DESCRIBE: 'metadata', DESC: 'metadata', SHOW: 'metadata', SUMMARIZE: 'metadata',
  EXPLAIN: 'session', PRAGMA: 'session', CALL: 'session', SET: 'session', RESET: 'session', USE: 'session',
  LOAD: 'session', INSTALL: 'session',
};

const WRITE_VERBS: Record<string, true | undefined> = { INSERT: true, UPDATE: true, DELETE: true, MERGE: true };

/** The keyword that decides what a statement does; for `WITH …` that is the verb after the CTEs. */
export function statementKeyword(sql: string): string {
  let depth = 0;
  let withDepth = -1;
  for (let i = 0; i < sql.length;) {
    const past = skipOpaque(sql, i);
    if (past > i) {
      i = past;
      continue;
    }
    const word = wordAt(sql, i).toUpperCase();
    if (word) {
      if (withDepth === -1) {
        if (word !== 'WITH') return word;
        withDepth = depth;
      } else if (depth === withDepth && (READ_STATEMENTS[word] === 'query' || WRITE_VERBS[word])) {
        return word;
      }
      i += word.length;
      continue;
    }
    if (sql[i] === '(') depth++;
    else if (sql[i] === ')') depth--;
    i++;
  }
  return withDepth === -1 ? '' : 'WITH';
}

/** Whether a statement leaves tables and their data alone. */
export function isReadStatement(sql: string): boolean {
  const keyword = statementKeyword(sql);
  if (keyword === 'EXPLAIN') {
    // EXPLAIN ANALYZE executes the statement it explains
    const code = sql.replace(LEADING_COMMENTS, '');
    const analyze = /^EXPLAIN\s+(?:ANALYZE\b|\([^)]*\bANALYZE\b[^)]*\))/i.exec(code)?.[0];
    if (analyze) return isReadStatement(code.slice(analyze.length));
  }
  return READ_STATEMENTS[keyword] !== undefined;
}

/** Whether a statement's result can be read again as `FROM (statement)`, e.g. to chart it. */
export function isSubquery(sql: string): boolean {
  const kind = READ_STATEMENTS[statementKeyword(sql)];
  return kind === 'query' || kind === 'metadata';
}

/** Parenthesize a query. The line breaks keep a trailing `--` comment from hiding the parenthesis. */
export function asSubquery(sql: string): string {
  return `(\n${sql}\n)`;
}

export function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

export function quoteLiteral(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

// duckdb_keywords() entries that cannot name a table or column unquoted. A Set
// because it is probed with arbitrary names, which may exist on Object.prototype.
const RESERVED_WORDS = new Set((
  'all analyse analyze and anti any array as asc asof asymmetric at authorization binary both case cast check collate ' +
  'collation column columns concurrently constraint create cross default deferrable desc describe distinct do else end ' +
  'except false fetch for foreign freeze from full generated glob group having ilike in initially inner intersect into ' +
  'is isnull join lambda lateral leading left like limit map natural not notnull null offset on only or order outer ' +
  'overlaps pivot pivot_longer pivot_wider placing positional primary qualify references returning right select semi ' +
  'show similar some struct summarize symmetric table tablesample then to trailing true try_cast union unique unpack ' +
  'unpivot using variadic verbose when where window with'
).split(' '));

/** A name as people write it: quoted only when DuckDB requires it. */
export function formatIdent(name: string): string {
  return /^[a-z_][a-z0-9_]*$/i.test(name) && !RESERVED_WORDS.has(name.toLowerCase()) ? name : quoteIdent(name);
}

/** The part of `sql` a DuckDB error message points at, or null when it names no position. */
export function locateError(message: string, sql: string): { from: number; to: number } | null {
  const offset = errorOffset(message, sql);
  if (offset === null || sql.length === 0) return null;
  if (offset >= sql.length) return { from: sql.length - 1, to: sql.length };
  return { from: offset, to: offset + Math.max(1, wordAt(sql, offset).length) };
}

function errorOffset(message: string, sql: string): number | null {
  if (message.includes('syntax error at end of input')) return sql.trimEnd().length;

  // LINE 2: ...excerpt of that line...
  //                ^
  const match = /^LINE (\d+): (.*)\n( *)\^/m.exec(message);
  if (!match) return null;
  const lineNumber = Number(match[1]);
  const lines = sql.split('\n');
  if (lineNumber > lines.length) return null;

  const line = lines[lineNumber - 1];
  const lineStart = lines.slice(0, lineNumber - 1).reduce((sum, text) => sum + text.length + 1, 0);
  let excerpt = match[2];
  let column = match[3].length - `LINE ${lineNumber}: `.length;
  if (excerpt.startsWith('...') && !line.startsWith('...')) {
    // Long lines are cut at both ends; find where the excerpt sits in the line
    excerpt = excerpt.slice(3);
    column -= 3;
    const probe = excerpt.endsWith('...') && !line.endsWith('...') ? excerpt.slice(0, -3) : excerpt;
    const position = line.indexOf(probe);
    if (position === -1) return null;
    column += position;
  }
  return column < 0 || column > line.length ? null : lineStart + column;
}

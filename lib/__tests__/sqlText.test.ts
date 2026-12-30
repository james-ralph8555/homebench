// @vitest-environment node
import { beforeAll, describe, expect, it } from 'vitest';
import type { Table } from 'apache-arrow';
import { openTestDatabase } from '../../test/duckdb';
import {
  asSubquery,
  formatIdent,
  isReadStatement,
  isSubquery,
  locateError,
  splitStatements,
  statementAt,
} from '../sqlText';

let query: (sql: string) => Table;
beforeAll(async () => {
  ({ query } = await openTestDatabase());
  query('CREATE TABLE sales AS SELECT 1 AS id, 2 AS amount');
});

const texts = (sql: string) => splitStatements(sql).map(({ text }) => text);

describe('splitStatements', () => {
  it('splits only on semicolons that end a statement', () => {
    const statements = [
      `SELECT 'a;b' AS v`,
      `SELECT ';' AS "x;y"`,
      `SELECT 1 -- not; here\n + 1 AS v`,
      `SELECT /* nor; /* nested; */ here; */ 2 AS v`,
      `SELECT $$a;b$$ AS v, $tag$ $$; $tag$ AS w`,
      `SELECT E'it\\'s; ok' AS v`,
      `SELECT 'it''s; ok' AS v`,
      // Names can contain dollar signs, and tags can be long
      `SELECT 1 AS a$b$, 2 AS c$b$`,
      `SELECT $${'long'.repeat(20)}$a;b$${'long'.repeat(20)}$ AS v`,
    ];
    const script = statements.join(';\n');
    expect(texts(script)).toEqual(statements);
    // DuckDB agrees that each part is one complete statement
    for (const statement of texts(script)) expect(query(statement).numRows).toBe(1);
  });

  it('reports where each statement sits in the script', () => {
    const script = '\n  SELECT 1 ;;\n-- done\n\nSELECT 2; -- the end';
    expect(texts(script)).toEqual(['SELECT 1', '-- done\n\nSELECT 2']);
    for (const { text, from, to } of splitStatements(script)) expect(script.slice(from, to)).toBe(text);
  });

  it('finds nothing to run in blank or commented-out text', () => {
    expect(texts('')).toEqual([]);
    expect(texts('-- SELECT 1;\n/* SELECT 2; */ ;')).toEqual([]);
  });
});

describe('statementAt', () => {
  const script = 'SELECT 1; SELECT 2;\n\nSELECT 3';
  const at = (offset: number) => statementAt(script, offset)?.text;

  it('picks the statement around the cursor', () => {
    expect(at(0)).toBe('SELECT 1');
    expect(at(script.indexOf('2'))).toBe('SELECT 2');
    expect(at(script.length)).toBe('SELECT 3');
  });

  it('belongs to the statement it follows on the same line, else to the next one', () => {
    expect(at(script.indexOf('\n'))).toBe('SELECT 2');
    expect(at(script.indexOf('\n') + 1)).toBe('SELECT 3');
    expect(statementAt('  -- nothing', 3)).toBeNull();
  });
});

describe('statement classification', () => {
  it('recognizes what changes data, behind comments and CTEs too', () => {
    expect(isReadStatement('-- note\nCREATE TABLE t (a INT)')).toBe(false);
    expect(isReadStatement('WITH s AS (SELECT 1) INSERT INTO t SELECT * FROM s')).toBe(false);
    expect(isReadStatement('COPY t TO \'x.csv\'')).toBe(false);
    expect(isReadStatement('BEGIN')).toBe(false);
    expect(isReadStatement('WITH d AS (SELECT 1 AS "delete") SELECT * FROM d')).toBe(true);
    expect(isReadStatement('(SELECT 1) UNION (SELECT 2)')).toBe(true);
    expect(isReadStatement('/* c */ from sales')).toBe(true);
    expect(isReadStatement("SELECT 'update t'")).toBe(true);
  });

  it('knows that EXPLAIN ANALYZE runs what it explains', () => {
    expect(isReadStatement('EXPLAIN DELETE FROM sales')).toBe(true);
    expect(isReadStatement('EXPLAIN ANALYZE SELECT * FROM sales')).toBe(true);
    expect(isReadStatement('-- slow?\nexplain analyze DELETE FROM sales')).toBe(false);
    expect(isReadStatement('EXPLAIN (ANALYZE, FORMAT json) INSERT INTO sales VALUES (1, 2)')).toBe(false);
  });

  it('only calls statements subqueries that DuckDB accepts as one', () => {
    const accepted = ['SELECT 1', 'FROM sales', 'TABLE sales', 'VALUES (1)', 'WITH a AS (SELECT 1) SELECT * FROM a', 'SHOW TABLES', 'DESCRIBE sales', 'SUMMARIZE sales', 'SELECT 1 -- comment'];
    for (const sql of accepted) {
      expect(isSubquery(sql), sql).toBe(true);
      expect(query(`SELECT * FROM ${asSubquery(sql)}`).numRows, sql).toBeGreaterThan(0);
    }
    for (const sql of ['EXPLAIN SELECT 1', 'PRAGMA table_info(sales)', 'SET threads = 1', 'INSERT INTO sales VALUES (1, 2)']) {
      expect(isSubquery(sql), sql).toBe(false);
    }
  });
});

describe('formatIdent', () => {
  it('quotes exactly the names DuckDB cannot read unquoted', () => {
    for (const name of ['region', 'Order Date', 'order', 'group', '2024', 'a"b', 'año', 'constructor', 'pivot', 'value']) {
      const column = query(`SELECT 1 AS ${formatIdent(name)}`).schema.fields[0].name;
      expect(column).toBe(name);
      query(`CREATE OR REPLACE TABLE ${formatIdent(name)} (${formatIdent(name)} INT)`);
      expect(query(`SELECT ${formatIdent(name)} FROM ${formatIdent(name)}`).numCols).toBe(1);
    }
    expect(formatIdent('region')).toBe('region');
  });
});

describe('locateError', () => {
  const marked = (sql: string): string | null => {
    let message = '';
    try {
      query(sql);
    } catch (error) {
      message = String((error as Error).message);
    }
    expect(message, 'the query should fail').not.toBe('');
    const range = locateError(message, sql);
    return range && sql.slice(range.from, range.to);
  };

  it('marks the name or token DuckDB complains about', () => {
    expect(marked('SELECT nope FROM sales')).toBe('nope');
    expect(marked('SELECT *\nFROM sales\nWHERE missing_col = 1')).toBe('missing_col');
    expect(marked('SELECT * FROM missing_table')).toBe('missing_table');
    expect(marked('SELECT id,, amount FROM sales')).toBe(',');
  });

  it('finds the position in a long line, which the message shortens', () => {
    const columns = Array.from({ length: 40 }, (_, i) => `id + ${i} AS column_${i}`).join(', ');
    expect(marked(`SELECT ${columns}, bogus_col FROM sales`)).toBe('bogus_col');
    expect(marked(`SELECT bogus_col, ${columns} FROM sales`)).toBe('bogus_col');
    expect(marked(`SELECT ${columns}, bogus_col, ${columns} FROM sales`)).toBe('bogus_col');
  });

  it('marks the end of an unfinished statement and nothing without a position', () => {
    expect(marked('SELECT 1 +')).toBe('+');
    expect(locateError('Out of Memory Error: failed to allocate', 'SELECT 1')).toBeNull();
  });
});

// @vitest-environment node
import { beforeAll, describe, expect, it } from 'vitest';
import { Field, Interval, IntervalUnit, List, makeData, tableFromIPC, Table, Vector } from 'apache-arrow';
import { openTestDatabase } from '../../test/duckdb';
import { cellValue, formatCell, formatJson, jsonValue, namedColumns, toDelimited, toIpc } from '../arrowValues';

let query: (sql: string) => Table;
beforeAll(async () => {
  ({ query } = await openTestDatabase());
});

describe('formatCell', () => {
  // DuckDB's own cast to text is the reference
  it.each([
    '1234567.89::DECIMAL(18, 2)',
    '-0.05::DECIMAL(4, 2)',
    '-12.345::DECIMAL(38, 3)',
    '7::DECIMAL(9, 0)',
    '9007199254740993::BIGINT',
    '170141183460469231731687303715884105727::HUGEINT',
    '1.1::FLOAT',
    '1234.5678::FLOAT',
    '0.1::DOUBLE + 0.2::DOUBLE',
    'true',
    "DATE '2024-02-29'",
    "DATE '1969-12-31'",
    "TIMESTAMP '2024-01-02 03:04:05'",
    "TIMESTAMP '2024-01-02 03:04:05.678901'",
    "TIMESTAMP '1960-01-01 00:00:00.5'",
    "TIMESTAMP_S '2024-01-02 03:04:05'",
    "TIMESTAMP_MS '2024-01-02 03:04:05.12'",
    "TIMESTAMPTZ '2024-01-02 03:04:05+00'",
    "TIME '03:04:05.5'",
    'INTERVAL 90 MINUTE',
    "INTERVAL '14 months 3 days 01:00:00'",
    "INTERVAL '-1 day'",
    "'6b1f7f0e-5d0e-4b6e-9d53-0e7c2b1a7f2a'::UUID",
    "'b'::ENUM('a', 'b')",
    '[1.50, NULL, 2.25]::DECIMAL(4, 2)[]',
    "[DATE '2024-01-02']",
    "{'day': DATE '2024-01-02', 'price': 1.50::DECIMAL(4, 2)}",
    "MAP {'k': 1.50::DECIMAL(4, 2)}",
    "MAP([DATE '2024-01-02', DATE '2024-01-03'], [INTERVAL 1 DAY, NULL])",
    '[INTERVAL 1 DAY, NULL, INTERVAL 2 MONTH]',
    "{'gap': INTERVAL 3 DAY, 'rest': [INTERVAL 1 YEAR]}",
    '[[1, 2], [], NULL, [3]]',
    '[1.5, 2.5]::DOUBLE[2]',
    "[{'a': [1::DECIMAL(3, 1)]}, NULL]",
    "'\\xAA\\x01'::BLOB",
  ])('shows %s like DuckDB does', (expression) => {
    // The second row catches values read from the wrong place in the buffer
    const table = query(`SELECT NULL AS v, NULL AS text UNION ALL SELECT ${expression}, (${expression})::VARCHAR ORDER BY v NULLS FIRST`);
    const [value, text] = [table.getChild('v')!, table.getChild('text')!];
    expect(formatCell(value, 0)).toBeNull();
    expect(formatCell(value, 1)).toBe(text.get(1));
  });

  it('finds the parts of nested values in every chunk of a result', () => {
    const table = query(`
      SELECT * FROM (
        SELECT i, [i, i + 1] AS list, {'gap': to_days(i::INTEGER)} AS struct, MAP([i], [to_days(i::INTEGER)]) AS map, [i, i]::BIGINT[2] AS pair
        FROM range(1, 6001) t(i)
      ) ORDER BY i`);
    expect(table.batches.length).toBeGreaterThan(1);
    const texts = (row: number) => ['list', 'struct', 'map', 'pair'].map((name) => formatCell(table.getChild(name)!, row));
    expect(texts(1)).toEqual(['[2, 3]', "{'gap': 2 days}", '{2=2 days}', '[2, 2]']);
    expect(texts(5999)).toEqual(['[6000, 6001]', "{'gap': 6000 days}", '{6000=6000 days}', '[6000, 6000]']);
  });
});

describe('toIpc', () => {
  it('carries intervals to other tabs unharmed', () => {
    // Laid out like DuckDB's: months, days, nanoseconds. DuckDB's own table cannot
    // be used because Node loads Arrow twice, once for DuckDB and once for the app.
    const values = Int32Array.from({ length: 400 }, (_, i) => (i % 4 === 1 ? (i + 3) / 4 : 0));
    const type = new Interval(IntervalUnit.MONTH_DAY_NANO);
    const intervals = makeData({ type, length: 100, nullCount: 0, data: values });
    const lists = makeData({
      type: new List(new Field('item', type, true)),
      length: 100,
      nullCount: 0,
      valueOffsets: Int32Array.from({ length: 101 }, (_, i) => i),
      child: intervals,
    });
    const received = tableFromIPC(toIpc(new Table({ gap: new Vector([intervals]), gaps: new Vector([lists]) })));
    expect(formatCell(received.getChild('gap')!, 99)).toBe('100 days');
    expect(formatCell(received.getChild('gaps')!, 99)).toBe('[100 days]');
  });
});

describe('cellValue', () => {
  it('sorts numbers of every type as numbers', () => {
    const table = query('SELECT 10.50::DECIMAL(6, 2) AS d, 9::BIGINT AS b, 9007199254740993::BIGINT AS big, 3::HUGEINT AS h');
    const values = table.schema.fields.map((_, i) => cellValue(table.getChildAt(i)!, 0));
    expect(values).toEqual([10.5, 9, BigInt('9007199254740993'), 3]);
  });
});

describe('toDelimited', () => {
  it('keeps both columns when a join returns the same name twice', () => {
    query("CREATE TABLE a AS SELECT 1 AS id, 'left' AS name");
    query("CREATE TABLE b AS SELECT 1 AS id, 'right' AS name");
    const table = query('SELECT a.name, b.name FROM a JOIN b USING (id)');
    expect(toDelimited(namedColumns(table), ',')).toBe('name,name\nleft,right');
  });

  it('quotes fields that contain the delimiter, quotes or line breaks', () => {
    const columns = namedColumns(query(`SELECT 'a,b' AS x, 'say "hi"' AS y, 'two' || chr(10) || 'lines' AS z, NULL AS n`));
    expect(toDelimited(columns, ',')).toBe('x,y,z,n\n"a,b","say ""hi""","two\nlines",');
    expect(toDelimited(columns, '\t')).toBe('x\ty\tz\tn\na,b\t"say ""hi"""\t"two\nlines"\t');
  });
});

describe('jsonValue', () => {
  it('keeps the structure and the types of nested values', () => {
    const table = query(`
      SELECT * FROM (
        SELECT {'a': 1, 'b': [{'day': DATE '2024-01-02', 'ok': true, 'price': 1.50::DECIMAL(4, 2)}, NULL], 'm': MAP {'k': [1.5]}} AS v
        UNION ALL SELECT {'a': NULL, 'b': [], 'm': NULL}
        UNION ALL SELECT NULL
      )
    `);
    const column = table.getChild('v')!;
    expect([0, 1, 2].map((row) => jsonValue(column, row))).toEqual([
      { a: 1, b: [{ day: '2024-01-02', ok: true, price: 1.5 }, null], m: { k: [1.5] } },
      { a: null, b: [], m: null },
      null,
    ]);
  });

  it('writes numbers JSON cannot hold as text', () => {
    const table = query("SELECT 9007199254740993 AS large, 'NaN'::DOUBLE AS nan, 42::BIGINT AS small");
    expect(namedColumns(table).map(({ vector }) => jsonValue(vector, 0))).toEqual(['9007199254740993', 'NaN', 42]);
  });
});

describe('formatJson', () => {
  it('keeps short parts on one line and stays valid JSON', () => {
    const value = { tags: ['a', 'b'], none: [], user: { name: 'A rather long name', address: { city: 'Oslo', zip: '10002', street: 'x' } } };
    const text = formatJson(value);
    expect(text).toBe(`{
  "tags": ["a", "b"],
  "none": [],
  "user": {
    "name": "A rather long name",
    "address": {
      "city": "Oslo",
      "zip": "10002",
      "street": "x"
    }
  }
}`);
    expect(JSON.parse(text)).toEqual(value);
    expect(JSON.parse(formatJson({ a: 'line\nbreak', b: 1 }))).toEqual({ a: 'line\nbreak', b: 1 });
  });
});

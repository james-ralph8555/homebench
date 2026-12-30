// @vitest-environment node
import type { Table } from 'apache-arrow';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { openTestDatabase } from '../../test/duckdb';
import { filterSql, formatNumber, loadColumnOverview, type ColumnOverview, type Overview } from '../columnOverview';

let query: (sql: string) => Table;
vi.mock('../durableOperations', () => ({
  executeTemporaryScript: async (statements: string[], { onResult }: { onResult: (result: { table: Table }) => void }) => {
    for (const sql of statements) onResult({ table: query(sql) });
    query('DROP TABLE IF EXISTS temp.overview');
  },
}));

beforeAll(async () => {
  ({ query } = await openTestDatabase());
  query(`CREATE TABLE "my sales" AS SELECT
    i::INTEGER AS id,
    (1 + i % 5)::TINYINT AS stars,
    i / 8 AS price,
    DATE '2024-01-01' + (i % 3)::INTEGER AS day,
    TIMESTAMP '2024-01-01' + INTERVAL (i) HOUR AS at,
    CASE WHEN i % 4 = 0 THEN NULL ELSE ['DE', 'US'][1 + i % 2] END AS country,
    i % 2 = 0 AS online,
    [i] AS items
  FROM range(100) t(i)`);
});

async function overview(sql: string): Promise<Overview & { byName: Record<string, ColumnOverview> }> {
  let latest: Overview | undefined;
  await loadColumnOverview(sql, query(sql).schema, { signal: new AbortController().signal, onProgress: (next) => { latest = next; } });
  return { ...latest!, byName: Object.fromEntries(latest!.columns.map((column) => [column.name, column])) };
}
const histogram = ({ distribution }: ColumnOverview) => (distribution?.kind === 'histogram' ? distribution.bars : []);

describe('loadColumnOverview', () => {
  it('describes every column of a table', async () => {
    const { rowCount, isPartial, isEstimated, byName } = await overview('SELECT *\nFROM "my sales";');
    expect({ rowCount, isPartial, isEstimated }).toEqual({ rowCount: 100, isPartial: false, isEstimated: false });
    expect(byName.id).toMatchObject({ type: 'INTEGER', missing: 0, distinct: 100, min: '0', max: '99', mean: 49.5, median: 49.5 });
    expect(byName.country).toMatchObject({ missing: 25, distinct: 2, distribution: { kind: 'values', values: [{ value: 'US', count: 50 }, { value: 'DE', count: 25 }] } });
    expect(byName.online.distribution).toEqual({ kind: 'values', values: [{ value: 'false', count: 50 }, { value: 'true', count: 50 }] });
    expect(byName.items).toMatchObject({ type: 'BIGINT[]', missing: 0, distribution: null });
  });

  it('writes limits for reading, and exactly where rounding would change them', async () => {
    const { byName } = await overview('SELECT 1234567 AS id, 0.123456789::DOUBLE AS share, 12345678901234567890::HUGEINT AS big');
    expect([byName.id.min, byName.share.max, byName.big.max]).toEqual(['1,234,567', '0.1235', '12345678901234567890']);
  });

  it('gives whole numbers and days a bar each while there are few', async () => {
    const { byName } = await overview('FROM "my sales"');
    expect(histogram(byName.stars)).toEqual([1, 2, 3, 4, 5].map((stars) => ({ label: String(stars), count: 20 })));
    expect(histogram(byName.day)).toEqual([
      { label: '2024-01-01', count: 34 }, { label: '2024-01-02', count: 33 }, { label: '2024-01-03', count: 33 },
    ]);
  });

  it('counts every value in exactly one bar', async () => {
    const { byName } = await overview('FROM "my sales"');
    for (const name of ['id', 'price', 'at']) {
      const bars = histogram(byName[name]);
      expect(bars).toHaveLength(24);
      expect(bars.reduce((sum, { count }) => sum + count, 0)).toBe(100);
    }
    expect(histogram(byName.id)[0].label).toBe('0 to 4');
    expect(histogram(byName.at)[0].label).toBe('2024-01-01 00:00 to 2024-01-01 04:07');
  });

  it('tells columns with the same name in a query apart', async () => {
    const { columns } = await overview("SELECT 1 AS id, 'a' AS id -- why");
    expect(columns.map(({ name, type, distinct }) => ({ name, type, distinct }))).toEqual([
      { name: 'id', type: 'INTEGER', distinct: 1 }, { name: 'id', type: 'VARCHAR', distinct: 1 },
    ]);
  });

  it('copes with no rows, no values, and values that are not finite', async () => {
    const { rowCount, columns } = await overview('SELECT * FROM "my sales" WHERE id < 0');
    expect(rowCount).toBe(0);
    expect(columns.map(({ name, min, distinct }) => [name, min, distinct])).toEqual(columns.map(({ name }) => [name, null, name === 'items' ? null : 0]));
    const { byName } = await overview("SELECT unnest(['NaN', 'inf', '1', '1'])::DOUBLE AS odd, NULL AS nothing, unnest(['infinity', '2024-01-01', '2024-01-01', '2024-01-01'])::DATE AS day");
    expect(byName.odd).toMatchObject({ mean: 1, median: 1, distinct: 3 });
    expect(histogram(byName.odd)).toEqual([{ label: '1', count: 2 }]);
    expect(byName.nothing).toMatchObject({ missing: 4, distinct: 0 });
    expect(histogram(byName.day)).toEqual([{ label: '2024-01-01', count: 3 }]);
  });
});

describe('filterSql', () => {
  it.each([
    ['FROM "my sales"', { name: 'country', type: 'VARCHAR' }, 'US', 50],
    ['SELECT country AS "a""b" FROM "my sales" -- all', { name: 'a"b', type: 'VARCHAR' }, 'US', 50],
    ["SELECT 'it''s' AS note", { name: 'note', type: 'VARCHAR' }, "it's", 1],
    ['FROM "my sales"', { name: 'online', type: 'BOOLEAN' }, 'true', 50],
    ['FROM "my sales"', { name: 'day', type: 'DATE' }, '2024-01-01', 34],
  ])('finds the rows of %s where %o is %s', (sql, column, value, count) => {
    expect(query(filterSql(sql, column, value)).numRows).toBe(count);
  });
});

describe('formatNumber', () => {
  it.each([[1234567, '1,234,567'], [0.123456, '0.1235'], [1234.5678, '1,234.6'], [49.95, '49.95'], [-3, '-3']])('writes %d as %s', (value, text) => {
    expect(formatNumber(value)).toBe(text);
  });
});

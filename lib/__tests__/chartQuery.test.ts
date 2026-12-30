// @vitest-environment node
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { Table } from 'apache-arrow';
import { openTestDatabase } from '../../test/duckdb';
import { toDelimited } from '../arrowValues';
import { loadChart, profileSource } from '../chartData';
import { chartedData } from '../chartExportUtils';
import {
  buildChartQuery,
  chartAggregates,
  chartFields,
  findMissingField,
  suggestChart,
  suggestCharts,
  suggestDashboard,
  withChartType,
  type ChartColumn,
  type ChartConfig,
  type ChartSource,
  type ChartType,
} from '../chartQuery';
import { buildFigure } from '../plotlyTransform';
import type { CatalogTable } from '../schemaCatalog';

const TYPES: ChartType[] = ['bar', 'line', 'area', 'scatter', 'pie', 'histogram', 'box', 'heatmap', 'number'];
const ORDERS: ChartSource = { kind: 'table', name: 'my orders' };

let query: (sql: string) => Table;
let columns: ChartColumn[];

/** Every query the code under test has sent */
const sent: string[] = [];
// The app reaches DuckDB through a browser worker; here it runs in-process
vi.mock('../durableOperations', () => ({ executeReadQuery: async (sql: string) => { sent.push(sql); return query(sql); } }));

// A new list of tables stands for changed data, so nothing is reused
const profile = (source: ChartSource) => profileSource(source, []);

const rowsOf = (table: Table) => table.toArray().map((row) => row.toJSON());
const chart = (type: ChartType, changes: Partial<ChartConfig> = {}): ChartConfig => ({ ...suggestChart(type, columns)!, series: undefined, ...changes });
const run = (config: ChartConfig, maxPoints = 500) => {
  expect(findMissingField(config, columns)).toBeNull();
  return query(buildChartQuery(ORDERS, config, columns, maxPoints));
};

beforeAll(async () => {
  ({ query } = await openTestDatabase());
  query(`CREATE TABLE "my orders" AS SELECT
    range AS order_id,
    DATE '2023-01-01' + (range % 700)::INTEGER AS order_date,
    to_timestamp(epoch(TIMESTAMP '2024-01-01') + 60 * (range % 3000)) AS paid_at,
    ['North', 'South', 'East', NULL][1 + (hash(range) % 4)::INTEGER] AS region,
    'customer ' || (range % 300) AS customer,
    1 + (hash(range + 7) % 20)::INTEGER AS units,
    (hash(range + 9) % 10000 / 100.0)::DECIMAL(10, 2) AS "unit price",
    CASE WHEN range % 50 = 0 THEN 'nan'::DOUBLE ELSE hash(range + 11) % 100000 / 100.0 END AS revenue,
    range % 3 = 0 AS is_online,
    [range] AS tags
  FROM range(20000)`);
  ({ columns } = await profile(ORDERS));
});

describe('profileSource', () => {
  it('describes the columns of a table', async () => {
    const { rowCount } = await profile(ORDERS);
    expect(rowCount).toBe(20000);
    expect(Object.fromEntries(columns.map(({ name, kind }) => [name, kind]))).toEqual({
      order_id: 'numeric',
      order_date: 'datetime',
      paid_at: 'datetime',
      region: 'category',
      customer: 'category',
      units: 'numeric',
      'unit price': 'numeric',
      revenue: 'numeric',
      is_online: 'category',
      tags: 'other',
    });
    expect(columns.find(({ name }) => name === 'order_date')?.range).toEqual([Date.UTC(2023, 0, 1), Date.UTC(2023, 0, 700)]);
  });

  it('gives repeated column names of a query names of their own', async () => {
    const { columns: joined } = await profile({ kind: 'query', sql: 'SELECT 1 AS id, 2 AS id' });
    expect(joined.map(({ name }) => name)).toEqual(['id', 'id_1']);
  });
});

describe('buildChartQuery', () => {
  it('sums over the whole table, not only the rows it may draw', () => {
    const drawn = rowsOf(run(chart('bar', { x: 'region', y: 'units' }), 10));
    const expected = rowsOf(query('SELECT region AS x, sum(units)::DOUBLE AS y FROM "my orders" GROUP BY ALL ORDER BY y DESC'));
    expect(drawn.map(({ x, y }) => ({ x, y }))).toEqual(expected);
    expect(drawn.map(({ x }) => x)).toContain(null);
  });

  it('keeps the largest categories and says how many there are', () => {
    const drawn = rowsOf(run(chart('bar', { x: 'customer', aggregate: 'count', y: undefined, limit: 5 })));
    expect(drawn).toHaveLength(5);
    expect(drawn[0].x_total).toBe(300);
    const byName = rowsOf(run(chart('bar', { x: 'customer', aggregate: 'count', y: undefined, limit: 5, sort: 'label' })));
    expect(byName.map(({ x }) => x)).toEqual(drawn.map(({ x }) => x).sort());
  });

  it('groups dates into buckets that fit the chart, in order', () => {
    const drawn = rowsOf(run(chart('bar', { x: 'order_date', y: 'units' })));
    const expected = rowsOf(query(`SELECT date_trunc('month', order_date)::DATE::VARCHAR AS x, sum(units)::DOUBLE AS y FROM "my orders" GROUP BY ALL ORDER BY x`));
    expect(drawn.map(({ x, y }) => ({ x, y }))).toEqual(expected);
    // A line has room for more points
    expect(run(chart('line', { x: 'order_date', y: 'units' })).numRows).toBeGreaterThan(expected.length);
  });

  it('reads time zones as UTC without the ICU extension', () => {
    const drawn = rowsOf(run(chart('line', { x: 'paid_at', aggregate: 'count', y: undefined, timeGrain: 'hour' })));
    expect(drawn[0].x).toBe('2024-01-01 00:00:00');
    expect(drawn).toHaveLength(50);
  });

  it('leaves NaN and infinity out of measures', async () => {
    const source: ChartSource = { kind: 'query', sql: "SELECT * FROM (VALUES ('a', 1.5::DOUBLE), ('a', 'nan'), ('a', 'inf'), ('b', 'nan')) t(k, v)" };
    const { columns: sourceColumns } = await profile(source);
    for (const aggregate of ['sum', 'avg', 'median', 'min', 'max'] as const) {
      const config = { ...suggestChart('bar', sourceColumns)!, x: 'k', y: 'v', aggregate };
      const drawn = rowsOf(query(buildChartQuery(source, config, sourceColumns, 100)));
      expect(drawn.map(({ x, y }) => [x, y]), aggregate).toEqual([['a', 1.5], ['b', null]]);
    }
  });

  it('adds up small series so that stacks keep their height', () => {
    const config = chart('bar', { x: 'region', y: 'units', series: 'customer' });
    const drawn = rowsOf(run(config));
    const heights = new Map<string | null, number>();
    for (const { x, y } of drawn) heights.set(x, (heights.get(x) ?? 0) + y);
    const expected = rowsOf(query('SELECT region AS x, sum(units)::DOUBLE AS y FROM "my orders" GROUP BY ALL ORDER BY y DESC'));
    expect([...heights].map(([x, y]) => ({ x, y }))).toEqual(expected);
    expect(drawn.filter(({ x }) => x === 'North')).toHaveLength(13);
    expect(drawn.filter(({ merged }) => merged !== null).every(({ merged, series }) => merged === 288 && series === null)).toBe(true);
    // Averages do not add up to anything, and next to each other the merged series would dwarf the rest
    for (const changes of [{ aggregate: 'avg' }, { stacked: false }, { type: 'line' }] as const) {
      expect(rowsOf(run({ ...config, ...changes })).filter(({ x }) => x === 'North')).toHaveLength(12);
    }
  });

  it('ranks series by what is shown of them', async () => {
    // `rare` is the largest series overall, but only in a category that is cut off
    const source: ChartSource = { kind: 'query', sql: `
      SELECT 'c' || (range % 3) AS category, 's' || (range % 13) AS part, 1000 - range % 13 AS n FROM range(39)
      UNION ALL SELECT 'small' || range, 'rare', 900 FROM range(20)` };
    const { columns: sourceColumns } = await profile(source);
    const config = { ...suggestChart('bar', sourceColumns)!, x: 'category', y: 'n', series: 'part', limit: 3, aggregate: 'max' as const };
    const drawn = rowsOf(query(buildChartQuery({ ...source }, { ...config, aggregate: 'sum' }, sourceColumns, 100)));
    expect(new Set(drawn.map(({ x }) => x))).toEqual(new Set(['c0', 'c1', 'c2']));
    expect(drawn.map(({ series }) => series)).not.toContain('rare');
    expect(drawn[0].series_total).toBe(13);
  });

  it('merges small slices so a pie still adds up to the total', () => {
    const drawn = rowsOf(run(chart('pie', { x: 'customer', y: 'units', limit: 4 })));
    const [{ total }] = rowsOf(query('SELECT sum(units)::DOUBLE AS total FROM "my orders"'));
    expect(drawn).toHaveLength(5);
    expect(drawn[4].merged).toBe(296);
    expect(drawn.reduce((sum, { y }) => sum + y, 0)).toBe(total);
  });

  it('names months, quarters and years where dates are not on a time axis', () => {
    const slices = rowsOf(run(chart('pie', { x: 'order_date', y: 'units', limit: 3 })));
    expect(slices[0].x).toMatch(/^202\d-\d\d$/);
    const quarters = rowsOf(run(chart('heatmap', { x: 'order_date', series: 'region', y: 'units', timeGrain: 'quarter', sort: 'label' })));
    expect(quarters[0].x).toBe('2023 Q1');
    const expected = rowsOf(query(`SELECT sum(units)::DOUBLE AS y FROM "my orders" WHERE order_date < '2023-04-01' AND region = 'East'`));
    expect(quarters.find(({ x, series }) => x === '2023 Q1' && series === 'East')?.y).toBe(expected[0].y);
    const split = chart('bar', { x: 'region', y: 'units', series: 'order_date' });
    const { data } = buildFigure({ table: run(split), config: split, columns, theme: 'dark', useWebGL: false });
    expect(data.map(({ name }) => name)).toEqual(['2023 Q1', '2023 Q2', '2023 Q3', '2023 Q4', '2024 Q1', '2024 Q2', '2024 Q3', '2024 Q4']);
  });

  it('draws the same random sample of points every time', () => {
    const config = chart('scatter', { x: 'units', y: 'unit price', series: 'region', size: 'units' });
    const first = rowsOf(run(config));
    expect(first).toHaveLength(500);
    expect(first[0].x_total).toBe(20000);
    expect(rowsOf(run(config))).toEqual(first);
  });

  it('counts every finite value in exactly one histogram bin', () => {
    const drawn = rowsOf(run(chart('histogram', { x: 'revenue', bins: 10 })));
    // One row in fifty is NaN
    expect(drawn.reduce((sum, { y }) => sum + y, 0)).toBe(19600);
    const units = rowsOf(run(chart('histogram', { x: 'units' })));
    expect(units.map(({ upper }) => upper)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
    expect(units.every(({ y }) => y > 0)).toBe(true);
  });

  it('bins whole numbers beyond the range of BIGINT', async () => {
    for (const type of ['UBIGINT', 'HUGEINT']) {
      const source: ChartSource = { kind: 'query', sql: `SELECT (range::HUGEINT * 1000000000000000000)::${type} AS v FROM range(18)` };
      const { columns: sourceColumns } = await profile(source);
      const config = suggestChart('histogram', sourceColumns)!;
      const drawn = rowsOf(query(buildChartQuery(source, config, sourceColumns, 100)));
      expect(drawn.reduce((sum, { y }) => sum + y, 0), type).toBe(18);
    }
  });

  it('computes box plots from all rows', () => {
    const [drawn] = rowsOf(run(chart('box', { x: undefined, y: 'unit price' })));
    const [expected] = rowsOf(query(`SELECT median("unit price"::DOUBLE) AS q2, quantile_cont("unit price"::DOUBLE, 0.25) AS q1, max("unit price")::DOUBLE AS upper FROM "my orders"`));
    expect(drawn).toMatchObject({ n: 20000, ...expected });
  });

  it('has nothing to show for a number without values', async () => {
    const source: ChartSource = { kind: 'query', sql: "SELECT * FROM (VALUES ('nan'::DOUBLE), (NULL)) t(v)" };
    const { columns: sourceColumns } = await profile(source);
    const config = suggestChart('number', sourceColumns)!;
    expect(query(buildChartQuery(source, config, sourceColumns, 100)).numRows).toBe(0);
    expect(rowsOf(query(buildChartQuery(source, { ...config, aggregate: 'count' }, sourceColumns, 100)))).toEqual([{ y: 2 }]);
  });

  it('charts a query with a trailing comment and awkward column names', async () => {
    const source: ChartSource = { kind: 'query', sql: 'SELECT region AS "the ""region""", count(*) AS n FROM "my orders" GROUP BY ALL -- done' };
    const { columns: sourceColumns } = await profile(source);
    const [config] = suggestCharts(sourceColumns);
    expect(config).toMatchObject({ type: 'bar', x: 'the "region"', y: 'n' });
    expect(query(buildChartQuery(source, config, sourceColumns, 100)).numRows).toBe(4);
  });

  it('produces valid SQL and a figure for every chart type, measure and split', () => {
    for (const type of TYPES) {
      const base = suggestChart(type, columns)!;
      for (const aggregate of chartAggregates(type).length > 0 ? chartAggregates(type) : [base.aggregate]) {
        for (const series of type === 'heatmap' ? ['region', 'order_date'] : [undefined, 'region', 'is_online', 'units', 'order_date']) {
          for (const x of type === 'histogram' ? ['units'] : ['region', 'order_date', 'paid_at', 'units', 'is_online']) {
            const config = { ...base, aggregate, series, x };
            const table = run(config);
            const figure = buildFigure({ table, config, columns, theme: 'dark', useWebGL: true });
            expect(figure.data.length > 0 || figure.number !== undefined, JSON.stringify(config)).toBe(true);
            // Decimals and big integers must have become numbers on the way
            expect(() => JSON.stringify(figure), JSON.stringify(config)).not.toThrow();
          }
        }
      }
    }
  }, 60_000);
});

describe('suggestions', () => {
  it('never measures identifiers and averages prices', () => {
    for (const config of suggestCharts(columns)) expect(config.y, config.type).not.toBe('order_id');
    expect(suggestCharts(columns)[0]).toMatchObject({ type: 'line', x: 'order_date', y: 'revenue', aggregate: 'sum' });
    const prices: ChartColumn[] = [
      { name: 'product', type: 'VARCHAR', kind: 'category', distinct: 5 },
      { name: 'unit_price', type: 'DOUBLE', kind: 'numeric', distinct: 90 },
    ];
    expect(suggestCharts(prices)[0]).toMatchObject({ type: 'bar', x: 'product', y: 'unit_price', aggregate: 'avg' });
  });

  it('always offers something, even for a single text column', () => {
    const [config] = suggestCharts([{ name: 'note', type: 'VARCHAR', kind: 'category', distinct: 5000 }]);
    expect(config).toMatchObject({ type: 'bar', x: 'note', aggregate: 'count' });
  });

  it('suggests dashboards whose rows are full, for any columns', () => {
    const text: ChartColumn = { name: 'note', type: 'VARCHAR', kind: 'category', distinct: 5000 };
    const amount: ChartColumn = { name: 'amount', type: 'DOUBLE', kind: 'numeric', distinct: 90 };
    for (const sourceColumns of [columns, [text], [amount], [text, amount], columns.slice(0, 4)]) {
      let used = 0;
      for (const { config, width } of suggestDashboard(sourceColumns)) {
        expect(findMissingField(config, sourceColumns)).toBeNull();
        expect(config.y).not.toBe('order_id');
        used += width;
        expect(used, 'a card does not fit the rest of its row').toBeLessThanOrEqual(12);
        if (used === 12) used = 0;
      }
      expect(used, 'the last row has a gap').toBe(0);
    }
  });

  it('keeps the chosen columns when the new chart type can use them', () => {
    const bar = chart('bar', { x: 'region', y: 'units', aggregate: 'median' });
    expect(withChartType(bar, 'line', columns)).toMatchObject({ x: 'region', y: 'units', aggregate: 'median' });
    // Medians do not add up to a whole
    expect(withChartType(bar, 'pie', columns)).toMatchObject({ x: 'region', y: 'units', aggregate: 'sum' });
    // The measure is what a histogram bins, and comes back as the measure
    const histogram = withChartType(bar, 'histogram', columns);
    expect(histogram).toMatchObject({ x: 'units' });
    expect(withChartType(histogram, 'box', columns)).toMatchObject({ x: 'region', y: 'units' });
    expect(withChartType(histogram, 'bar', columns)).toMatchObject({ x: 'region', y: 'units', aggregate: 'median' });
  });

  it('can be switched from any chart type to any other', () => {
    for (const from of TYPES) {
      for (const to of TYPES) {
        const config = withChartType(suggestChart(from, columns)!, to, columns);
        const used = chartFields(config).flatMap(({ field }) => config[field] ?? []);
        expect(findMissingField(config, columns), `${from} to ${to}`).toBeNull();
        expect(new Set(used).size, `${from} to ${to}: ${used}`).toBe(used.length);
      }
    }
  });
});

describe('loadChart', () => {
  /** The catalog is a new list after every change */
  const readCatalog = (): CatalogTable[] => [{ name: 'my orders', kind: 'table', columns: [], rowCount: 20000, comment: null }];

  it('reads the same data once, and again after it changed', async () => {
    const config = chart('bar', { x: 'region', y: 'units' });
    const tables = readCatalog();
    sent.length = 0;
    await Promise.all([loadChart(ORDERS, config, tables, 100), loadChart(ORDERS, config, tables, 100)]);
    await loadChart(ORDERS, chart('pie', { x: 'region', y: 'units' }), tables, 100);
    // Two queries describe the source, and each chart has one of its own
    expect(sent).toHaveLength(4);
    await loadChart(ORDERS, config, readCatalog(), 100);
    expect(sent).toHaveLength(7);
  });

  it('tries again after a failure', async () => {
    const tables = readCatalog();
    const source: ChartSource = { kind: 'query', sql: 'SELECT * FROM late' };
    const config = { ...chart('bar'), x: 'k', y: undefined, aggregate: 'count' as const };
    await expect(loadChart(source, config, tables, 100)).rejects.toThrow('late');
    query("CREATE TABLE late AS SELECT 'a' AS k");
    expect((await loadChart(source, config, tables, 100)).table.numRows).toBe(1);
  });

  it('says what a saved chart is missing', async () => {
    const tables = readCatalog();
    await expect(loadChart(ORDERS, chart('bar'), [], 100)).rejects.toThrow('The table "my orders" no longer exists.');
    await expect(loadChart(ORDERS, chart('bar', { x: 'country', y: 'units' }), tables, 100)).rejects.toThrow('"country"');
    // Still there, but no longer a number
    await expect(loadChart(ORDERS, chart('bar', { x: 'region', y: 'customer' }), tables, 100)).rejects.toThrow('"customer"');
  });
});

describe('chartedData', () => {
  it('names the columns after what they show and leaves out bookkeeping', () => {
    const header = (config: ChartConfig) => toDelimited(chartedData({ table: run(config), config }), ',').split('\n')[0];
    expect(header(chart('bar', { x: 'region', y: 'units', series: 'is_online' }))).toBe('region,is_online,Sum of units');
    expect(header(chart('bar', { x: 'region', y: 'units', series: 'customer' }))).toBe('region,customer,Sum of units,merged values of customer');
    // The same column twice
    expect(header(chart('scatter', { x: 'units', y: 'units' }))).toBe('units,units_1');
    expect(header(chart('histogram', { x: 'units' }))).toBe('units up to,rows');
    expect(header(chart('scatter', { x: 'units', y: 'revenue' }))).toBe('units,revenue');
  });
});

describe('buildFigure', () => {
  const figure = (config: ChartConfig, maxPoints?: number) =>
    buildFigure({ table: run(config, maxPoints), config, columns, theme: 'light', useWebGL: false });

  it('centers whole-number bins on their numbers', () => {
    const [trace] = figure(chart('histogram', { x: 'units' })).data;
    expect(trace).toMatchObject({ width: 1, x: Array.from({ length: 20 }, (_, i) => i + 1) });
  });

  it('puts dates on a time axis and names missing categories', () => {
    expect(figure(chart('line', { x: 'order_date', y: 'units' })).layout.xaxis).toMatchObject({ type: 'date' });
    const [trace] = figure(chart('bar', { x: 'region', y: 'units' })).data;
    expect('x' in trace && trace.x).toContain('(none)');
  });

  it('says what it leaves out', () => {
    expect(figure(chart('bar', { x: 'customer', y: 'units', limit: 5 })).notes).toEqual(['Showing the 5 largest of 300 values of customer']);
    expect(figure(chart('scatter', { x: 'units', y: 'revenue' }), 100).notes).toEqual(['Showing a random sample of 100 of 19,600 points']);
    expect(figure(chart('bar', { x: 'region', y: 'units' })).notes).toEqual([]);
    expect(figure(chart('bar', { x: 'region', y: 'units', series: 'customer' })).notes).toEqual(['Showing the 12 largest of 300 values of customer, the rest as Other']);
    expect(figure(chart('line', { x: 'order_date', y: 'units', series: 'customer', aggregate: 'max' })).notes).toContain('Showing the 12 largest of 300 values of customer');
  });

  it('keeps missing and merged series apart', () => {
    const { data } = figure(chart('bar', { x: 'is_online', aggregate: 'count', y: undefined, series: 'customer' }));
    expect(data.map(({ name }) => name).pop()).toBe('Other (288)');
    const regions = figure(chart('bar', { x: 'is_online', aggregate: 'count', y: undefined, series: 'region' }));
    expect(regions.data.map(({ name }) => name).sort()).toEqual(['(none)', 'East', 'North', 'South']);
  });

  it('shortens large numbers and gives them in full as well', () => {
    const number = (value: string) => {
      const config = chart('number', { aggregate: 'max', y: 'v' });
      const { number: text, notes } = buildFigure({ table: query(`SELECT (${value})::DOUBLE AS y`), config, columns, theme: 'dark', useWebGL: false });
      return [text, ...notes];
    };
    expect(number('4211532.55')).toEqual(['4.21M', '4,211,532.55']);
    expect(number('-3.5e9')).toEqual(['-3.5B', '-3,500,000,000']);
    expect(number('148189.1')).toEqual(['148,189', '148,189.1']);
    expect(number('5000')).toEqual(['5,000']);
    expect(number('999.987')).toEqual(['999.99']);
    expect(number('0.01234')).toEqual(['0.0123']);
    expect(number('0')).toEqual(['0']);
  });

  it('says how many values have no place in a pie', async () => {
    const source: ChartSource = { kind: 'query', sql: "SELECT * FROM (VALUES ('a', 5), ('b', 0), ('c', -3), ('d', NULL)) t(k, v)" };
    const { columns: sourceColumns } = await profile(source);
    const config = suggestChart('pie', sourceColumns)!;
    const table = query(buildChartQuery(source, config, sourceColumns, 100));
    const { data, notes } = buildFigure({ table, config, columns: sourceColumns, theme: 'dark', useWebGL: false });
    expect(data).toMatchObject([{ labels: ['a'], values: [5] }]);
    expect(notes).toEqual(['Leaving out 3 values of k without a positive Sum of v']);
  });
});

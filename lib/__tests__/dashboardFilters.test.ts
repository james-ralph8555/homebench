// @vitest-environment node
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { Table } from 'apache-arrow';
import { openTestDatabase } from '../../test/duckdb';
import { loadChart, profileSource } from '../chartData';
import { buildChartQuery, sourceSql, type ChartColumn, type ChartConfig, type ChartSource, type TimeGrain } from '../chartQuery';
import {
  chooseMark, describeCondition, filterColumns, filterSource, isChosenIn, numberRangeSql, overlaps, resolveLatest, setFilter, suggestPeriods, valuesSql,
  type Choice, type DashboardFilter, type FilterCondition,
} from '../dashboardFilters';
import { buildFigure, markChosen } from '../plotlyTransform';

const ORDERS: ChartSource = { kind: 'table', name: 'my orders' };
const VISITS: ChartSource = { kind: 'query', sql: 'SELECT * FROM visits -- all of them' };

let query: (sql: string) => Table;
let orders: ChartColumn[];
let visits: ChartColumn[];
vi.mock('../durableOperations', () => ({ executeReadQuery: async (sql: string) => query(sql) }));

const rowsOf = (sql: string) => query(sql).toArray().map((row) => row.toJSON());
const countOf = (source: ChartSource) => Number(rowsOf(`SELECT count(*)::DOUBLE AS n FROM ${sourceSql(source)} AS s`)[0].n);
const config = (changes: Partial<ChartConfig>): ChartConfig => ({
  type: 'bar', aggregate: 'count', timeGrain: 'auto', sort: 'value', stacked: true, horizontal: false, logScale: false, ...changes,
});
const figureOf = (settings: ChartConfig, columns = orders) =>
  buildFigure({ table: query(buildChartQuery(ORDERS, settings, columns, 5000)), config: settings, columns, theme: 'dark', useWebGL: false });

beforeAll(async () => {
  ({ query } = await openTestDatabase());
  query(`CREATE TABLE "my orders" AS SELECT
    range AS order_id,
    DATE '2023-11-20' + (range % 500)::INTEGER AS order_date,
    to_timestamp(epoch(TIMESTAMP '2024-08-30 22:00:00') + 97 * 3600 * (range % 60)) AS paid_at,
    TIMESTAMP '2023-09-30 23:59:59.75' + to_milliseconds((range % 70) * 97 * 3600250) AS shipped_at,
    shipped_at::TIMESTAMP_NS AS scanned_at,
    CASE WHEN range % 3 = 0 THEN DATE '9999-12-31' ELSE order_date END AS valid_until,
    [NULL, 'North', '', 'O''Hara "East"'][1 + (hash(range) % 4)::INTEGER] AS region,
    1 + (hash(range + 7) % 90)::INTEGER AS units,
    (hash(range + 9) % 10000 / 100.0)::DECIMAL(10, 2) AS price,
    CASE WHEN range % 50 = 0 THEN 'nan'::DOUBLE WHEN range % 51 = 0 THEN NULL ELSE hash(range + 11) % 1000 / 7.0 END AS weight,
    2020 + (range % 4)::INTEGER AS year,
    CASE WHEN range % 7 > 0 THEN range % 3 = 0 END AS is_online
  FROM range(3000)`);
  query("CREATE TABLE visits AS SELECT DATE '2024-05-30' + range::INTEGER AS visited_on, 'North' AS \"Region\" FROM range(40)");
  orders = (await profileSource(ORDERS, [])).columns;
  visits = (await profileSource(VISITS, [])).columns;
});

describe('choosing a mark', () => {
  const grains: TimeGrain[] = ['none', 'second', 'minute', 'hour', 'day', 'week', 'month', 'quarter', 'year'];
  const times = ['order_date', 'paid_at', 'shipped_at', 'scanned_at'];
  const dimensions = ['region', 'units', 'price', 'year', 'is_online', ...times];
  const groups: [string, Partial<ChartConfig>][] = [
    ...dimensions.map((x): [string, Partial<ChartConfig>] => [`bars by ${x}`, { x, limit: 200 }]),
    ...times.flatMap((x) => grains.map((timeGrain): [string, Partial<ChartConfig>] => [`bars by ${timeGrain} of ${x}`, { x, timeGrain }])),
    ['bars by year of dates that never come', { x: 'valid_until', timeGrain: 'year' }],
    ['bars by month and region', { x: 'order_date', timeGrain: 'month', series: 'region' }],
    ['bars by region and week of a date', { x: 'region', series: 'order_date', stacked: false }],
    ['slices by region', { type: 'pie', x: 'region' }],
    ['slices by quarter', { type: 'pie', x: 'order_date', timeGrain: 'quarter', limit: 20 }],
    ['points by week', { type: 'line', x: 'order_date', timeGrain: 'week' }],
  ];

  it.each(groups)('leaves the rows behind %s', (_name, changes) => {
    const { data, choicesAt } = figureOf(config(changes));
    let marks = 0;
    data.forEach((trace, t) => {
      const { y, values = [] } = trace as { y?: number[]; values?: number[] };
      const counts = y ?? values;
      counts.forEach((rows, point) => {
        // Some have thousands, and each takes a query
        if (point % Math.ceil(counts.length / 50) > 0) return;
        const choices = choicesAt!(t, point);
        expect(choices).toHaveLength(changes.series ? 2 : 1);
        expect([choices.map(({ condition }) => describeCondition(condition)), countOf(filterSource(ORDERS, orders, choices).source)])
          .toEqual([expect.anything(), rows]);
        marks++;
      });
    });
    expect(marks).toBeGreaterThan(1);
  });

  it('leaves the rows behind each cell of a heatmap', () => {
    const { data: [trace], choicesAt } = figureOf(config({ type: 'heatmap', x: 'order_date', timeGrain: 'month', series: 'region' }));
    const { z } = trace as unknown as { z: (number | null)[][] };
    z.forEach((row, r) => row.forEach((rows, c) => {
      expect(countOf(filterSource(ORDERS, orders, choicesAt!(0, r * row.length + c)).source)).toBe(rows ?? 0);
    }));
    expect(z.flat().length).toBeGreaterThan(10);
  });

  it.each<Partial<ChartConfig>>([{ x: 'region' }, { x: 'order_date', timeGrain: 'quarter' }, { x: 'paid_at', timeGrain: 'none' }])('leaves the rows behind each box of %j', (changes) => {
    const settings = config({ type: 'box', y: 'units', ...changes });
    const { data, choicesAt } = figureOf(settings);
    const rows = rowsOf(buildChartQuery(ORDERS, settings, orders, 5000)).map(({ n }) => n);
    expect(rows.length).toBeGreaterThan(3);
    expect(data.map((_, box) => countOf(filterSource(ORDERS, orders, choicesAt!(box, 0)).source))).toEqual(rows);
  });

  // Whole numbers, decimals, and fractions whose edges no decimal can express
  it.each(['units', 'price', 'weight'])('leaves the rows behind each bar of a histogram of %s', (x) => {
    const { data: [trace], choicesAt } = figureOf(config({ type: 'histogram', x, bins: 13 }));
    const { y } = trace as unknown as { y: number[] };
    expect(y.map((_, bin) => countOf(filterSource(ORDERS, orders, choicesAt!(0, bin)).source))).toEqual(y);
  });

  it('does not offer the rest of a pie or a stack', () => {
    const pie = figureOf(config({ type: 'pie', x: 'units', limit: 3 }));
    expect([0, 3].map((slice) => pie.choicesAt!(0, slice).length)).toEqual([1, 0]);
    const stack = figureOf(config({ x: 'region', series: 'units' }));
    const [merged] = stack.data.flatMap((trace, i) => (String(trace.name).startsWith('Other') ? [i] : []));
    expect(stack.choicesAt!(merged, 0).map(({ column }) => column)).toEqual(['region']);
  });
});

describe('chooseMark', () => {
  const north: Choice = { column: 'region', condition: { kind: 'values', values: ['North'] } };
  const south: Choice = { column: 'region', condition: { kind: 'values', values: ['South'] } };
  const march: Choice = { column: 'day', condition: { kind: 'dates', grain: 'month', from: '2025-03-01', to: '2025-03-01' } };
  const june: Choice = { column: 'day', condition: { kind: 'dates', grain: 'month', from: '2025-06-01', to: '2025-06-01' } };
  const wordsOf = (filters: DashboardFilter[]) => filters.map(({ column, condition, chartId = 'all' }) => `${chartId} ${column}: ${describeCondition(condition)}`);

  it('replaces what was chosen in the chart, and clears it when chosen again', () => {
    const chosen = chooseMark(chooseMark([], 1, [north, march]), 1, [south]);
    expect(wordsOf(chosen)).toEqual(['1 region: South']);
    expect(chooseMark(chosen, 1, [south])).toEqual([]);
  });

  it('keeps what was chosen elsewhere, except for the same column', () => {
    const chosen = chooseMark(chooseMark([], 1, [north]), 2, [march]);
    expect(wordsOf(chosen)).toEqual(['1 region: North', '2 day: Mar 2025']);
    expect(wordsOf(chooseMark(chosen, 2, [south]))).toEqual(['2 region: South']);
  });

  it('narrows down filters that were set for all charts, until those change', () => {
    const year: DashboardFilter = { column: 'day', condition: { kind: 'dates', grain: 'year', from: '2025-01-01', to: '2025-01-01' } };
    const chosen = chooseMark([year], 1, [north, march]);
    expect(wordsOf(chosen)).toEqual(['all day: 2025', '1 region: North', '1 day: Mar 2025']);
    expect(wordsOf(chooseMark(chosen, 1, [north, march]))).toEqual(['all day: 2025']);
    expect(wordsOf(setFilter(chosen, { column: 'Day' }, { kind: 'latest', count: 7, unit: 'day' }))).toEqual(['all day: last 7 days', '1 region: North']);
    expect(wordsOf(setFilter(chosen, { column: 'day' }, null))).toEqual(['1 region: North', '1 day: Mar 2025']);
    expect(wordsOf(setFilter(chosen, { column: 'region', chartId: 1 }, south.condition))).toEqual(['all day: 2025', '1 region: South', '1 day: Mar 2025']);
    // Set for all charts instead of chosen in one
    expect(wordsOf(setFilter(chosen, { column: 'region' }, south.condition))).toEqual(['all day: 2025', '1 day: Mar 2025', 'all region: South']);
  });

  it('adds values and takes them away again, and extends periods', () => {
    const both = chooseMark(chooseMark([], 1, [north, june]), 1, [south, march], true);
    expect(wordsOf(both)).toEqual(['1 region: North, South', '1 day: Mar 2025 – Jun 2025']);
    expect(wordsOf(chooseMark(chooseMark([], 1, [north]), 1, [north, march], true))).toEqual(['1 day: Mar 2025']);
  });
});

describe('markChosen', () => {
  it('fades what was not chosen, also when the chart has other time buckets by now', () => {
    const settings = config({ x: 'order_date', timeGrain: 'month' });
    const chosen: Choice = { column: 'order_date', condition: { kind: 'dates', grain: 'quarter', from: '2024-01-01', to: '2024-01-01' } };
    const [{ x, marker }] = markChosen(figureOf(settings), [chosen]).data as unknown as { x: string[]; marker: { opacity: number[] } }[];
    expect(x.filter((_, i) => marker.opacity[i] === 1)).toEqual(['2024-01-01', '2024-02-01', '2024-03-01']);
  });

  it('puts a background behind the chosen part of lines, whatever each of them covers', () => {
    const spansOf = (changes: Partial<ChartConfig>, chosen: Choice) =>
      markChosen(figureOf(config({ type: 'line', ...changes })), [chosen]).layout.shapes?.map(({ x0, x1 }) => [x0, x1]);
    const spring: Choice = { column: 'order_date', condition: { kind: 'dates', grain: 'month', from: '2024-03-01', to: '2024-05-01' } };
    expect(spansOf({ x: 'order_date', timeGrain: 'month', series: 'region' }, spring)).toEqual([['2024-03-01', '2024-05-01']]);
    // Categories in between were not chosen
    const values = ['North', `O'Hara "East"`];
    expect(spansOf({ x: 'region' }, { column: 'region', condition: { kind: 'values', values } })).toEqual(values.map((value) => [value, value]));
    expect(spansOf({ x: 'region' }, { column: 'region', condition: { kind: 'values', values: ['gone'] } })).toBeUndefined();
  });

  it('can mark every type of chart', () => {
    for (const type of ['bar', 'line', 'area', 'pie', 'histogram', 'box', 'heatmap'] as const) {
      const figure = figureOf(config({ type, x: type === 'histogram' ? 'units' : 'order_date', y: 'price', series: type === 'heatmap' ? 'is_online' : undefined }));
      const [choice] = figure.choicesAt!(0, 0);
      expect(JSON.stringify(markChosen(figure, [choice]))).not.toBe(JSON.stringify(figure));
      expect(markChosen(figure, [])).toBe(figure);
    }
  });

  it('knows which periods and numbers have something in common', () => {
    const period = (grain: TimeGrain, from?: string, to = from): FilterCondition => ({ kind: 'dates', grain, from, to });
    const expectOverlap = (a: FilterCondition, b: FilterCondition) => {
      expect(overlaps(a, b)).toBe(overlaps(b, a));
      return expect(overlaps(a, b));
    };
    expectOverlap(period('month', '2024-02-01'), period('day', '2024-02-29')).toBe(true);
    expectOverlap(period('month', '2024-02-01'), period('day', '2024-03-01')).toBe(false);
    expectOverlap(period('week', '2024-02-26'), period('month', '2024-03-01')).toBe(true);
    expectOverlap({ kind: 'dates', grain: 'day', from: '2024-02-10' }, period('hour', '2030-01-01 05:00:00')).toBe(true);
    // Neighbours in a histogram, and whole numbers at its edges
    expectOverlap({ kind: 'numbers', above: 5, max: 10 }, { kind: 'numbers', above: 10, max: 15 }).toBe(false);
    expectOverlap({ kind: 'numbers', above: 5, max: 10 }, { kind: 'numbers', min: 10, max: 10 }).toBe(true);
    expectOverlap({ kind: 'numbers', max: 5 }, { kind: 'numbers', min: 5 }).toBe(true);
    expectOverlap({ kind: 'numbers', min: 5 }, { kind: 'values', values: ['5'] }).toBe(false);
  });
});

describe('filtering charts', () => {
  const march: DashboardFilter = { column: 'order_date', condition: { kind: 'dates', grain: 'month', from: '2024-03-01', to: '2024-04-01' } };

  it('filters all charts but the one that shows what was chosen in it', () => {
    const filter: DashboardFilter = { column: 'region', chartId: 1, condition: { kind: 'values', values: ['North'] } };
    const isChosen = (changes: Partial<ChartConfig>, id = 1) => isChosenIn(filter, { id, config: config(changes) });
    expect(isChosen({ x: 'region' })).toBe(true);
    expect(isChosen({ x: 'region' }, 2)).toBe(false);
    expect(isChosen({ x: 'order_date', series: 'region' })).toBe(true);
    // Changed since then, to something that cannot show it
    expect(isChosen({ type: 'line', x: 'order_date', series: 'region' })).toBe(false);
    expect(isChosen({ type: 'scatter', x: 'units', y: 'price', series: 'region' })).toBe(false);
    expect(isChosen({ x: 'units' })).toBe(false);
  });

  it('filters other sources by the same name in any case, or by their only date', () => {
    const north: DashboardFilter = { column: 'region', condition: { kind: 'values', values: ['North', null] } };
    expect(countOf(filterSource(VISITS, visits, [north]).source)).toBe(40);
    const june: DashboardFilter = { ...march, condition: { kind: 'dates', grain: 'month', from: '2024-06-01', to: '2024-06-01' } };
    expect(countOf(filterSource(VISITS, visits, [june]).source)).toBe(30);
  });

  it('says what it cannot filter by', () => {
    const units: DashboardFilter = { column: 'units', condition: { kind: 'numbers', min: 5 } };
    expect(filterSource(VISITS, visits, [units, march]).notFilteredBy).toEqual(['units']);
    // Two dates could both be meant
    const paid: DashboardFilter = { ...march, column: 'visited_on' };
    expect(filterSource(ORDERS, orders, [paid, { ...paid, chartId: 1 }])).toEqual({ source: ORDERS, notFilteredBy: ['visited_on'] });
  });

  it('fits the time buckets to what is left', async () => {
    const tables = [{ name: 'my orders', kind: 'table' as const, rowCount: 3000, columns: [] }];
    const settings = config({ x: 'order_date' });
    const xOf = async (filters: DashboardFilter[]) => (await loadChart(ORDERS, settings, tables as never, 5000, filters)).table.getChild('x')!.toArray() as string[];
    expect((await xOf([])).every((day) => day.endsWith('-01'))).toBe(true);
    expect(await xOf([{ ...march, condition: { kind: 'dates', grain: 'day', from: '2024-03-10', to: '2024-03-12' } }])).toEqual(['2024-03-10', '2024-03-11', '2024-03-12']);
  });

  it('counts the last days and months back from the newest date of all charts', () => {
    // The orders end on 2025-04-02, the visits on 2024-07-08
    const from = (condition: FilterCondition) => (resolveLatest([{ column: 'order_date', condition }], [visits, orders])[0].condition as { from?: string }).from;
    expect(from({ kind: 'latest', count: 7, unit: 'day' })).toBe('2025-03-27');
    expect(from({ kind: 'latest', count: 3, unit: 'month' })).toBe('2025-02-01');
  });
});

describe('offering filters', () => {
  it('lists dates first, and joins columns with the same name', () => {
    const columns = filterColumns([{ source: ORDERS, columns: orders }, { source: VISITS, columns: visits }]);
    expect(columns.map(({ name }) => name)).toEqual([
      'order_date', 'paid_at', 'shipped_at', 'scanned_at', 'valid_until', 'visited_on', 'region', 'is_online', 'order_id', 'units', 'price', 'weight', 'year',
    ]);
    const region = columns.find(({ name }) => name === 'region')!;
    const all = rowsOf(valuesSql(region, '', 10));
    expect(all.reduce((sum, { n }) => sum + n, 0)).toBe(3040);
    expect(all.map(({ value }) => value)).toEqual(expect.arrayContaining([null, '', 'North', `O'Hara "East"`]));
    expect(rowsOf(valuesSql(region, `O'HARA`, 10)).map(({ value }) => value)).toEqual([`O'Hara "East"`]);
    // Without NaN, which counts as larger than everything
    const [{ max }] = rowsOf(numberRangeSql(columns.find(({ name }) => name === 'weight')!));
    expect(max).toBeLessThan(143);
  });

  it('suggests periods that are shorter than the data', () => {
    const range = (from: string, to: string): [number, number] => [Date.parse(from), Date.parse(to)];
    const wordsOf = (dates: [number, number]) => suggestPeriods(dates).map(describeCondition);
    expect(wordsOf(range('2025-03-01', '2025-03-05'))).toEqual([]);
    expect(wordsOf(range('2025-01-01', '2025-06-30'))).toEqual(['last 7 days', 'last 30 days', 'last 3 months']);
    expect(wordsOf(range('2023-06-01', '2025-06-30'))).toEqual(['last 7 days', 'last 30 days', 'last 3 months', 'last 12 months', '2025', '2024', '2023']);
  });
});

describe('describeCondition', () => {
  it.each<[FilterCondition, string]>([
    [{ kind: 'values', values: [null, ''] }, '(none), (empty)'],
    [{ kind: 'values', values: ['a', 'b', 'c', 'd'] }, 'a, b, 2 more'],
    [{ kind: 'numbers', min: 2024, max: 2024 }, '2024'],
    [{ kind: 'numbers', above: 0.1 + 0.2, max: 1 }, '0.3 – 1'],
    [{ kind: 'numbers', max: 12345.5 }, 'up to 12,345.5'],
    [{ kind: 'dates', grain: 'quarter', from: '2024-04-01', to: '2024-04-01' }, '2024 Q2'],
    [{ kind: 'dates', grain: 'week', from: '2024-04-01', to: '2024-04-01' }, 'week of Apr 1, 2024'],
    [{ kind: 'dates', grain: 'hour', from: '2024-04-01 13:00:00', to: '2024-04-01 13:00:00' }, 'Apr 1, 2024, 13:00'],
    [{ kind: 'dates', grain: 'day', from: '2024-04-01' }, 'from Apr 1, 2024'],
  ])('puts %j into words', (condition, words) => {
    expect(describeCondition(condition)).toBe(words);
  });
});

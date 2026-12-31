/**
 * Filters of the dashboard.
 *
 * A filter narrows down the source of every chart whose data has its column. The
 * charts know nothing of it: their groups, time buckets and limits follow from the
 * rows that are left.
 */

import { sourceSql, timeSql, type ChartColumn, type ChartConfig, type ChartSource, type ColumnKind, type TimeGrain } from './chartQuery';
import { quoteIdent, quoteLiteral } from './sqlText';

export type FilterCondition =
  /** One of these values, as text. Null stands for missing ones. */
  | { kind: 'values'; values: (string | null)[] }
  /** Numbers from `min` to `max`. `above` is a `min` that does not belong to it. */
  | { kind: 'numbers'; min?: number; above?: number; max?: number }
  /** Whole days, months etc. (`grain`), from the one that begins at `from` to the one that begins at `to` */
  | { kind: 'dates'; grain: TimeGrain; from?: string; to?: string }
  /** The last days or months of the data */
  | { kind: 'latest'; count: number; unit: 'day' | 'month' };

/** A limit to some values of a column, for example those a bar stands for */
export interface Choice {
  column: string;
  condition: FilterCondition;
}

/**
 * Every column can have a filter that was set for all charts, and one that was chosen
 * in a chart and narrows it down further.
 */
export interface DashboardFilter extends Choice {
  /** The chart it was chosen in, which goes on showing the other values too */
  chartId?: number;
}

const isSameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** The columns whose values can be chosen in a chart */
function choosableColumns({ type, x, series }: ChartConfig): (string | undefined)[] {
  switch (type) {
    case 'bar':
    case 'heatmap':
      return [x, series];
    case 'number':
    case 'scatter':
      return [];
    default:
      return [x];
  }
}

/**
 * Whether a filter was chosen in this chart. The chart then marks what was chosen, instead
 * of hiding the rest. Charts that were changed since then may not be able to.
 */
export function isChosenIn({ chartId, column }: DashboardFilter, { id, config }: { id: number; config: ChartConfig }): boolean {
  return chartId === id && choosableColumns(config).includes(column);
}

// =============================================================================
// DATES
// =============================================================================

const SECOND_MS = 1000;
const DAY_MS = 86_400_000;

/** `YYYY-MM-DD[ hh:mm:ss[.ffffff]]` in UTC */
const parseMoment = (text: string) => new Date(`${text.slice(0, 10)}T${text.slice(11) || '00:00:00'}Z`);

/** When the time bucket ends that begins at `start`, in epoch milliseconds. */
function bucketEnd(start: string, grain: TimeGrain): number {
  const date = parseMoment(start);
  const [year, month, day] = [date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()];
  switch (grain) {
    case 'year':
      return Date.UTC(year + 1, 0);
    case 'quarter':
      return Date.UTC(year, month + 3);
    case 'month':
      return Date.UTC(year, month + 1);
    case 'week':
      return Date.UTC(year, month, day + 7);
    case 'day':
      return Date.UTC(year, month, day + 1);
    case 'hour':
      return date.getTime() + 3600 * SECOND_MS;
    case 'minute':
      return date.getTime() + 60 * SECOND_MS;
    case 'second':
      return date.getTime() + SECOND_MS;
    case 'none':
      return date.getTime() + 1;
  }
}

/** The opposite of `parseMoment`. ISO dates have a sign and more digits after the year 9999, which often stands for "forever". */
const formatMoment = (moment: number) => new Date(moment).toISOString().replace(/^\+0*/, '').replace('T', ' ').replace('Z', '');

/** The first and last day of a period as `YYYY-MM-DD`, as far as it has limits. */
export function daysOf({ from, to, grain }: Extract<FilterCondition, { kind: 'dates' }>): { first?: string; last?: string } {
  return { first: from?.slice(0, 10), last: to && new Date(bucketEnd(to, grain) - 1).toISOString().slice(0, 10) };
}

// =============================================================================
// APPLYING FILTERS
// =============================================================================

/**
 * The column of a source that a filter is about: the one with its name. Sources
 * without it but with only one date are filtered by that, because tables rarely
 * agree on what to call it.
 */
export function findFilteredColumn({ column: name, condition }: Choice, columns: readonly ChartColumn[]): ChartColumn | undefined {
  const column = columns.find((candidate) => isSameName(candidate.name, name));
  switch (condition.kind) {
    case 'values':
      return column?.kind === 'other' ? undefined : column;
    case 'numbers':
      return column?.kind === 'numeric' ? column : undefined;
    default: {
      if (column?.kind === 'datetime') return column;
      const dates = columns.filter(({ kind }) => kind === 'datetime');
      return dates.length === 1 ? dates[0] : undefined;
    }
  }
}

/**
 * A column of dates or times, and a moment as a value of the same type. DuckDB can skip most of a
 * large table then, which it cannot for the result of a function or a conversion.
 */
function comparableTime(column: ChartColumn, moment: string): { value: string; limit: string } {
  const [day, time = ''] = moment.split(' ');
  const name = quoteIdent(column.name);
  if (column.type === 'DATE' && /^[0:.]*$/.test(time)) return { value: name, limit: `DATE ${quoteLiteral(day)}` };
  if (column.type.includes('TIME ZONE')) return { value: name, limit: `TIMESTAMPTZ ${quoteLiteral(`${day} ${time || '00:00:00'}+00`)}` };
  return { value: column.type === 'TIMESTAMP' ? name : timeSql(column), limit: `TIMESTAMP ${quoteLiteral(moment)}` };
}

function conditionSql(column: ChartColumn, condition: Exclude<FilterCondition, { kind: 'latest' }>): string {
  const name = quoteIdent(column.name);
  switch (condition.kind) {
    case 'values': {
      const texts = condition.values.filter((value) => value !== null);
      const tests = texts.length > 0 ? [`${name}::VARCHAR IN (${texts.map(quoteLiteral).join(', ')})`] : [];
      if (texts.length < condition.values.length) tests.push(`${name} IS NULL`);
      return tests.length > 1 ? `(${tests.join(' OR ')})` : tests[0] ?? 'true';
    }
    case 'numbers': {
      // From text, because DuckDB would read the digits as a decimal and round again
      const compare = (operator: string, limit: number | undefined) => (limit === undefined ? [] : [`${name}::DOUBLE ${operator} '${limit}'::DOUBLE`]);
      return [...compare('>=', condition.min), ...compare('>', condition.above), ...compare('<=', condition.max)].join(' AND ') || 'true';
    }
    case 'dates': {
      const { from, to, grain } = condition;
      const compare = (operator: string, moment: string | undefined) => {
        if (moment === undefined) return [];
        const { value, limit } = comparableTime(column, moment);
        return [`${value} ${operator} ${limit}`];
      };
      const upTo = grain === 'none' ? compare('<=', to) : compare('<', to && formatMoment(bucketEnd(to, grain)));
      return [...compare('>=', from), ...upTo].join(' AND ') || 'true';
    }
  }
}

/** The first of the last days or months up to a moment, in epoch milliseconds. */
function firstOfLatest({ count, unit }: { count: number; unit: 'day' | 'month' }, last: number): string {
  const date = new Date(last);
  if (unit === 'day') date.setUTCDate(date.getUTCDate() - count + 1);
  else date.setUTCMonth(date.getUTCMonth() - count + 1, 1);
  return date.toISOString().slice(0, 10);
}

/**
 * Turn `latest` into dates, counted back from the newest one in any of the sources,
 * so that all charts show the same period.
 */
export function resolveLatest(filters: readonly DashboardFilter[], sources: readonly (readonly ChartColumn[])[]): DashboardFilter[] {
  return filters.map((filter) => {
    if (filter.condition.kind !== 'latest') return filter;
    const last = Math.max(...sources.map((columns) => findFilteredColumn(filter, columns)?.range?.[1] ?? -Infinity));
    const from = Number.isFinite(last) ? firstOfLatest(filter.condition, last) : undefined;
    return { ...filter, condition: { kind: 'dates', grain: 'day', from } };
  });
}

export interface FilteredSource {
  source: ChartSource;
  /** The columns of filters that do not apply, for lack of such a column */
  notFilteredBy: string[];
}

/** Narrow down a source to the rows that pass the filters. `latest` has to be resolved before. */
export function filterSource(source: ChartSource, columns: readonly ChartColumn[], filters: readonly Choice[]): FilteredSource {
  const conditions: string[] = [];
  const notFilteredBy: string[] = [];
  for (const filter of filters) {
    const column = findFilteredColumn(filter, columns);
    if (column && filter.condition.kind !== 'latest') conditions.push(conditionSql(column, filter.condition));
    else if (!notFilteredBy.includes(filter.column)) notFilteredBy.push(filter.column);
  }
  if (conditions.length === 0) return { source, notFilteredBy };
  return { source: { kind: 'query', sql: `SELECT *\nFROM ${sourceSql(source)} AS source\nWHERE ${conditions.join('\n  AND ')}` }, notFilteredBy };
}

// =============================================================================
// CHOOSING MARKS OF A CHART
// =============================================================================

/** When the time bucket with this label begins. Charts call them `2025`, `2025 Q1`, `2025-03`, or by their first day. */
function bucketStart(label: string): string {
  const [, year, quarter] = /^(\d+) Q([1-4])$/.exec(label) ?? [];
  if (quarter) return `${year}-${String(Number(quarter) * 3 - 2).padStart(2, '0')}-01`;
  if (/^\d+$/.test(label)) return `${label}-01-01`;
  return /^\d+-\d\d$/.test(label) ? `${label}-01` : label;
}

/** The rows behind a mark at this value of a column. */
export function choiceOf({ name, kind }: Pick<ChartColumn, 'name' | 'kind'>, grain: TimeGrain, value: string | number | null): Choice {
  if (value === null || kind === 'category' || kind === 'other') return { column: name, condition: { kind: 'values', values: [value === null ? null : String(value)] } };
  if (kind === 'numeric') return { column: name, condition: { kind: 'numbers', min: Number(value), max: Number(value) } };
  const start = bucketStart(String(value));
  return { column: name, condition: { kind: 'dates', grain, from: start, to: start } };
}

type NumberRange = Extract<FilterCondition, { kind: 'numbers' }>;
type DateRange = Extract<FilterCondition, { kind: 'dates' }>;

const lowest = ({ min, above }: NumberRange) => above ?? min ?? -Infinity;

/** Whether some value can pass both conditions. */
export function overlaps(a: FilterCondition, b: FilterCondition): boolean {
  if (a.kind === 'values' && b.kind === 'values') return a.values.some((value) => b.values.includes(value));
  if (a.kind === 'numbers' && b.kind === 'numbers') {
    const beginsWithin = (range: NumberRange, { max = Infinity }: NumberRange) => lowest(range) < max || (range.above === undefined && lowest(range) === max);
    return beginsWithin(a, b) && beginsWithin(b, a);
  }
  if (a.kind === 'dates' && b.kind === 'dates') {
    const start = ({ from }: DateRange) => (from === undefined ? -Infinity : parseMoment(from).getTime());
    const end = ({ to, grain }: DateRange) => (to === undefined ? Infinity : bucketEnd(to, grain));
    return start(a) < end(b) && start(b) < end(a);
  }
  return false;
}

/** Add to a condition: other values, or everything up to another number or date. Null if nothing is left. */
function extend(condition: FilterCondition, added: FilterCondition): FilterCondition | null {
  if (condition.kind === 'values' && added.kind === 'values') {
    // Choosing a value again takes it away
    const values = overlaps(condition, added)
      ? condition.values.filter((value) => !added.values.includes(value))
      : [...condition.values, ...added.values.filter((value) => !condition.values.includes(value))];
    return values.length > 0 ? { kind: 'values', values } : null;
  }
  if (condition.kind === 'numbers' && added.kind === 'numbers') {
    const lower = lowest(added) < lowest(condition) ? added : condition;
    const upper = (added.max ?? Infinity) > (condition.max ?? Infinity) ? added : condition;
    return { kind: 'numbers', min: lower.min, above: lower.above, max: upper.max };
  }
  if (condition.kind === 'dates' && added.kind === 'dates' && condition.grain === added.grain) {
    const [from, to] = [[condition.from ?? '', added.from ?? ''].sort()[0], [condition.to ?? '9', added.to ?? '9'].sort()[1]];
    return { kind: 'dates', grain: condition.grain, from: from || undefined, to: to === '9' ? undefined : to };
  }
  return added;
}

/**
 * The filters after someone chose a mark of a chart. It takes the place of what was
 * chosen there before, or adds to it. Choosing the only chosen mark again clears it.
 * What was chosen of the same column in another chart gives way.
 */
export function chooseMark(filters: readonly DashboardFilter[], chartId: number, choices: readonly Choice[], isAdding = false): DashboardFilter[] {
  const own = filters.filter((filter) => filter.chartId === chartId);
  const isSame = (a: Choice, b: Choice) => a.column === b.column && JSON.stringify(a.condition) === JSON.stringify(b.condition);
  const isChosen = own.length === choices.length && choices.every((choice) => own.some((filter) => isSame(filter, choice)));
  const others = filters.filter((filter) => (
    filter.chartId === undefined || (filter.chartId !== chartId && !choices.some(({ column }) => isSameName(column, filter.column)))
  ));
  if (isChosen) return others;
  return [...others, ...choices.flatMap(({ column, condition }) => {
    const previous = isAdding ? own.find((filter) => filter.column === column)?.condition : undefined;
    const next = previous ? extend(previous, condition) : condition;
    return next ? [{ column, chartId, condition: next }] : [];
  })];
}

/**
 * The filters after someone set, changed or removed (`null`) the one of a column that
 * is for all charts, or that was chosen in a chart.
 */
export function setFilter(filters: readonly DashboardFilter[], target: Pick<DashboardFilter, 'column' | 'chartId'>, condition: FilterCondition | null): DashboardFilter[] {
  const isTarget = ({ column, chartId }: DashboardFilter) => chartId === target.chartId && isSameName(column, target.column);
  if (!condition) return filters.filter((filter) => !isTarget(filter));
  // What was chosen may not be among the values a new filter lets through
  const kept = target.chartId === undefined
    ? filters.filter(({ column, chartId }) => chartId === undefined || !isSameName(column, target.column))
    : filters;
  return kept.some(isTarget)
    ? kept.map((filter) => (isTarget(filter) ? { ...filter, condition } : filter))
    : [...kept, { ...target, condition }];
}

// =============================================================================
// COLUMNS TO FILTER BY
// =============================================================================

/** A column that charts can be filtered by */
export interface FilterColumn {
  name: string;
  kind: Exclude<ColumnKind, 'other'>;
  /** Where the charts get it from */
  sources: ChartSource[];
  /** First and last moment of dates, in epoch milliseconds */
  range?: [number, number];
}

const KIND_ORDER = ['datetime', 'category', 'numeric', 'other'];

/** The first and last moment of a column as epoch milliseconds, where both are known. */
const joinRanges = (a?: [number, number], b?: [number, number]): [number, number] | undefined =>
  a && b ? [Math.min(a[0], b[0]), Math.max(a[1], b[1])] : a ?? b;

/** The columns of all sources, dates first. Those that share a name and kind count as one. */
export function filterColumns(profiles: readonly { source: ChartSource; columns: readonly ChartColumn[] }[]): FilterColumn[] {
  const found = new Map<string, FilterColumn>();
  for (const { source, columns } of profiles) {
    for (const { name, kind, range } of columns) {
      if (kind === 'other') continue;
      const key = `${kind} ${name.toLowerCase()}`;
      const known = found.get(key);
      found.set(key, {
        name: known?.name ?? name,
        kind,
        sources: [...(known?.sources ?? []), source],
        range: joinRanges(known?.range, range),
      });
    }
  }
  return [...found.values()].sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind));
}

/** The most frequent values of a column with their number of rows, `value` and `n`, optionally only those that contain a text. */
export function valuesSql({ name, sources }: FilterColumn, search: string, limit: number): string {
  const column = quoteIdent(name);
  const counts = sources.map((source) => `SELECT ${column}::VARCHAR AS value, count(*) AS n FROM ${sourceSql(source)} AS source GROUP BY ALL`);
  return `SELECT value, sum(n)::DOUBLE AS n
FROM (${counts.join('\n  UNION ALL ')})
${search ? `WHERE contains(lower(value), lower(${quoteLiteral(search)}))\n` : ''}GROUP BY ALL
ORDER BY n DESC, value
LIMIT ${limit}`;
}

/** Periods worth offering for dates in this range, the shortest first: the last days or months, and single years. */
export function suggestPeriods([first, last]: [number, number]): FilterCondition[] {
  const latest = ([[7, 'day', 7], [30, 'day', 30], [3, 'month', 92], [12, 'month', 366]] as const)
    .filter(([, , days]) => last - first > days * DAY_MS)
    .map(([count, unit]): FilterCondition => ({ kind: 'latest', count, unit }));
  const [firstYear, lastYear] = [first, last].map((moment) => new Date(moment).getUTCFullYear());
  if (firstYear === lastYear) return latest;
  const years = Array.from({ length: Math.min(lastYear - firstYear + 1, 6) }, (_, i) => `${lastYear - i}-01-01`);
  return [...latest, ...years.map((start): FilterCondition => ({ kind: 'dates', grain: 'year', from: start, to: start }))];
}

/** The smallest and largest number of a column, `min` and `max`. */
export function numberRangeSql({ name, sources }: FilterColumn): string {
  const column = `${quoteIdent(name)}::DOUBLE`;
  const numbers = sources.map((source) => `SELECT ${column} AS value FROM ${sourceSql(source)} AS source WHERE isfinite(${column})`);
  return `SELECT min(value) AS min, max(value) AS max FROM (${numbers.join('\n  UNION ALL ')})`;
}

// =============================================================================
// WORDING
// =============================================================================

/** How to call a value in a list, where nothing at all would be shown for some. */
export const nameValue = (value: string | null) => (value === null ? '(none)' : value === '' ? '(empty)' : value);
/** Numbers of four digits can be years, so they get no comma. */
const formatNumber = (value: number) =>
  Number(value.toPrecision(12)).toLocaleString('en-US', { maximumFractionDigits: 6, useGrouping: Math.abs(value) >= 10_000 });

function formatBucket(start: string, grain: TimeGrain): string {
  const date = parseMoment(start);
  const format = (options: Intl.DateTimeFormatOptions) => date.toLocaleString('en-US', { timeZone: 'UTC', ...options });
  const day = format({ year: 'numeric', month: 'short', day: 'numeric' });
  switch (grain) {
    case 'year':
      return format({ year: 'numeric' });
    case 'quarter':
      return `${format({ year: 'numeric' })} Q${Math.floor(date.getUTCMonth() / 3) + 1}`;
    case 'month':
      return format({ year: 'numeric', month: 'short' });
    case 'week':
      return `week of ${day}`;
    case 'day':
      return day;
    default:
      return start.length > 10 ? `${day}, ${start.slice(11).replace(/(:\d\d):00(\.0*)?$/, '$1')}` : day;
  }
}

const formatRange = (from: string | undefined, to: string | undefined): string =>
  from === undefined ? `up to ${to}` : to === undefined ? `from ${from}` : from === to ? from : `${from} – ${to}`;

/** What passes a condition, in a few words. */
export function describeCondition(condition: FilterCondition): string {
  switch (condition.kind) {
    case 'values': {
      const [first, second, ...rest] = condition.values.map(nameValue);
      return [first, second, rest.length > 0 && `${rest.length} more`].filter(Boolean).join(', ');
    }
    case 'numbers': {
      const { min, above, max } = condition;
      const lower = min ?? above;
      return formatRange(lower === undefined ? undefined : formatNumber(lower), max === undefined ? undefined : formatNumber(max));
    }
    case 'dates': {
      const { from, to, grain } = condition;
      return formatRange(from && formatBucket(from, grain), to && formatBucket(to, grain));
    }
    case 'latest':
      return `last ${condition.count} ${condition.unit}s`;
  }
}

/**
 * Charts as SQL.
 *
 * Grouping, binning and statistics run inside DuckDB over the whole source, so
 * a chart is right for tables of any size and the browser only receives what it
 * draws. The queries return plain columns (`x`, `y`, `series`, …) holding text,
 * doubles or booleans; `lib/plotlyTransform.ts` turns them into a figure.
 */

import { asSubquery, quoteIdent } from './sqlText';

export type ChartType = 'bar' | 'line' | 'area' | 'scatter' | 'pie' | 'histogram' | 'box' | 'heatmap' | 'number';
export type Aggregate = 'sum' | 'avg' | 'median' | 'min' | 'max' | 'count' | 'count_distinct';
export type TimeGrain = 'none' | 'second' | 'minute' | 'hour' | 'day' | 'week' | 'month' | 'quarter' | 'year';
export type ColumnKind = 'numeric' | 'datetime' | 'category' | 'other';
export type ChartField = 'x' | 'y' | 'series' | 'size';

export type ChartSource = { kind: 'table'; name: string } | { kind: 'query'; sql: string };

/** How much of a dashboard row a chart takes up, in twelfths */
export type ChartWidth = 3 | 4 | 6 | 12;

export interface ChartColumn {
  name: string;
  /** DuckDB type name */
  type: string;
  kind: ColumnKind;
  /** Approximate number of distinct values */
  distinct: number;
  /** First and last moment of a datetime column, in epoch milliseconds */
  range?: [number, number];
}

export interface ChartConfig {
  type: ChartType;
  /** Categories, positions or, for histograms, the values to count */
  x?: string;
  /** The measured column; unused when counting rows */
  y?: string;
  /** Splits the chart by the values of a column; the rows of a heatmap */
  series?: string;
  size?: string;
  aggregate: Aggregate;
  /** Width of the buckets a datetime `x` is grouped into */
  timeGrain: TimeGrain | 'auto';
  sort: 'value' | 'label';
  /** Categories to show, largest first */
  limit?: number;
  bins?: number;
  stacked: boolean;
  horizontal: boolean;
  logScale: boolean;
  /** Text left undefined is derived from the other settings */
  title?: string;
  xTitle?: string;
  yTitle?: string;
  /** Undefined shows a legend when there is more than one series */
  showLegend?: boolean;
}

export interface FieldSpec {
  field: ChartField;
  label: string;
  kinds: readonly ColumnKind[];
  required: boolean;
}

const DEFAULT_CONFIG: Omit<ChartConfig, 'type'> = {
  aggregate: 'sum',
  timeGrain: 'auto',
  sort: 'value',
  stacked: true,
  horizontal: false,
  logScale: false,
};

const MAX_SERIES = 12;
const MAX_HEATMAP_ROWS = 40;
/** Dates and numbers along a heatmap are not ranked, only kept to a drawable number */
const MAX_HEATMAP_COLUMNS = 500;
export const DEFAULT_BINS = 30;
export const DEFAULT_LIMITS: Partial<Record<ChartType, number>> = { bar: 25, pie: 8, heatmap: 40 };

// =============================================================================
// WHAT A CHART TYPE NEEDS
// =============================================================================

export function columnKind(type: string): ColumnKind {
  if (/\[\d*\]$|^(STRUCT|MAP|UNION|BLOB|INTERVAL|JSON|NULL)/.test(type)) return 'other';
  if (/^(U?(TINY|SMALL|BIG|HUGE)INT|U?INTEGER|FLOAT|DOUBLE|DECIMAL|VARINT|BIGNUM)/.test(type)) return 'numeric';
  if (/^(DATE|TIMESTAMP)/.test(type)) return 'datetime';
  return 'category';
}

const ANY_KIND: readonly ColumnKind[] = ['category', 'datetime', 'numeric'];
const NUMERIC: readonly ColumnKind[] = ['numeric'];

/** The columns a chart takes, in the order to ask for them. */
export function chartFields({ type, aggregate }: Pick<ChartConfig, 'type' | 'aggregate'>): FieldSpec[] {
  const dimension = (field: ChartField, label: string, required = true): FieldSpec => ({ field, label, kinds: ANY_KIND, required });
  const measure = (label: string): FieldSpec[] =>
    aggregate === 'count' ? [] : [{ field: 'y', label, kinds: aggregate === 'count_distinct' ? ANY_KIND : NUMERIC, required: true }];

  switch (type) {
    case 'scatter':
      return [
        dimension('x', 'X axis'),
        { field: 'y', label: 'Y axis', kinds: NUMERIC, required: true },
        dimension('series', 'Color', false),
        { field: 'size', label: 'Size', kinds: NUMERIC, required: false },
      ];
    case 'histogram':
      return [{ field: 'x', label: 'Values', kinds: NUMERIC, required: true }];
    case 'box':
      return [{ field: 'y', label: 'Values', kinds: NUMERIC, required: true }, dimension('x', 'Group by', false)];
    case 'pie':
      return [dimension('x', 'Slices'), ...measure('Size')];
    case 'heatmap':
      return [dimension('x', 'Columns'), dimension('series', 'Rows'), ...measure('Color')];
    case 'number':
      return measure('Value');
    case 'bar':
      return [dimension('x', 'Category'), ...measure('Value'), dimension('series', 'Split by', false)];
    case 'line':
    case 'area':
      return [dimension('x', 'X axis'), ...measure('Value'), dimension('series', 'Split by', false)];
  }
}

const AGGREGATES: readonly Aggregate[] = ['sum', 'avg', 'median', 'min', 'max', 'count', 'count_distinct'];

/** Ways to combine the rows behind one mark; empty for charts of individual rows. */
export function chartAggregates(type: ChartType): readonly Aggregate[] {
  if (type === 'scatter' || type === 'histogram' || type === 'box') return [];
  // Slices have to add up to a whole
  return type === 'pie' ? ['sum', 'count'] : AGGREGATES;
}

/** The first field that has no usable column, or null when the chart can be drawn. */
export function findMissingField(config: ChartConfig, columns: readonly ChartColumn[]): FieldSpec | null {
  return chartFields(config).find(({ field, kinds, required }) => {
    const name = config[field];
    if (name === undefined) return required;
    const column = columns.find((candidate) => candidate.name === name);
    return !column || !kinds.includes(column.kind);
  }) ?? null;
}

// =============================================================================
// SUGGESTIONS
// =============================================================================

const IDENTIFIER_NAME = /(^|[^a-z])(id|key|uuid|guid|code|zip|postcode|phone|index)$|[a-z]I[dD]$/i;
const CALENDAR_NAME = /^(year|quarter|month|week|weekday|day|hour)$/i;
const HEADLINE_NAME = /revenue|sales|amount|total|profit|turnover/i;
/** Adding up prices or rates means nothing */
const AVERAGED_NAME = /(price|rate|ratio|percent|pct|score|avg|average|mean|median|temperature|age)$/i;

/** Numeric columns worth measuring, the most telling one first. */
function findMeasures(columns: readonly ChartColumn[]): ChartColumn[] {
  const measures = columns.filter(({ kind, name }) => kind === 'numeric' && !IDENTIFIER_NAME.test(name) && !CALENDAR_NAME.test(name));
  const headline = measures.find(({ name }) => HEADLINE_NAME.test(name));
  return headline ? [headline, ...measures.filter((column) => column !== headline)] : measures;
}

/** A sensible chart of the given type for these columns, or null if they do not fit it. */
export function suggestChart(type: ChartType, columns: readonly ChartColumn[]): ChartConfig | null {
  const [measure, otherMeasure] = findMeasures(columns);
  const time = columns.find(({ kind }) => kind === 'datetime')
    ?? columns.find(({ kind, name }) => kind === 'numeric' && CALENDAR_NAME.test(name));
  const categories = columns.filter(({ kind }) => kind === 'category');
  // Columns with few values make readable groups; names and free text do not
  const [group, otherGroup] = categories.filter(({ distinct }) => distinct >= 2 && distinct <= 50);
  const splitter = categories.find(({ distinct }) => distinct >= 2 && distinct <= 8);

  const base: ChartConfig = {
    ...DEFAULT_CONFIG,
    type,
    y: measure?.name,
    aggregate: !measure ? 'count' : AVERAGED_NAME.test(measure.name) && type !== 'pie' ? 'avg' : 'sum',
  };
  switch (type) {
    case 'line':
      return time ? { ...base, x: time.name } : null;
    case 'area':
      return time ? { ...base, x: time.name, series: splitter?.name } : null;
    case 'bar': {
      const dimension = group ?? categories[0] ?? time;
      return dimension ? { ...base, x: dimension.name } : null;
    }
    case 'pie':
      return splitter ? { ...base, x: splitter.name } : null;
    case 'heatmap': {
      const across = time ?? otherGroup;
      return group && across ? { ...base, x: across.name, series: group.name } : null;
    }
    case 'scatter':
      return measure && otherMeasure ? { ...base, x: otherMeasure.name, series: splitter?.name } : null;
    case 'histogram':
      return measure ? { ...base, x: measure.name } : null;
    case 'box':
      return measure ? { ...base, x: group?.name } : null;
    case 'number':
      return base;
  }
}

/** Charts worth trying for these columns, best first. Never empty. */
export function suggestCharts(columns: readonly ChartColumn[]): ChartConfig[] {
  const order: ChartType[] = ['line', 'bar', 'area', 'heatmap', 'scatter', 'histogram'];
  const suggestions = order.flatMap((type) => suggestChart(type, columns) ?? []).slice(0, 5);
  if (suggestions.length > 0) return suggestions;
  const anyColumn = columns.find(({ kind }) => kind !== 'other');
  return [{ ...DEFAULT_CONFIG, type: 'bar', aggregate: 'count', x: anyColumn?.name }];
}

/** A first dashboard for these columns: a row of headline numbers, then the suggested charts. */
export function suggestDashboard(columns: readonly ChartColumn[]): { config: ChartConfig; width: ChartWidth }[] {
  const numbers: ChartConfig[] = findMeasures(columns).slice(0, 3).map(({ name }) => ({
    ...DEFAULT_CONFIG,
    type: 'number',
    y: name,
    aggregate: AVERAGED_NAME.test(name) ? 'avg' : 'sum',
  }));
  numbers.push({ ...DEFAULT_CONFIG, type: 'number', aggregate: 'count' });
  const numberWidth = ([12, 6, 4, 3] as const)[numbers.length - 1];
  const charts = suggestCharts(columns);
  return [
    ...numbers.map((config) => ({ config, width: numberWidth })),
    // Two charts share a row. If their number is odd, the first has one to itself.
    ...charts.map((config, i) => ({ config, width: i === 0 && charts.length % 2 === 1 ? 12 as const : 6 as const })),
  ];
}

/** Switch the chart type, keeping every chosen column the new type can use. */
export function withChartType(config: ChartConfig, type: ChartType, columns: readonly ChartColumn[]): ChartConfig {
  if (type === config.type) return config;
  const allowed = chartAggregates(type);
  const aggregate = allowed.length === 0 || allowed.includes(config.aggregate) ? config.aggregate : 'sum';
  const next: ChartConfig = { ...config, type, aggregate, limit: undefined };
  const suggested = suggestChart(type, columns);

  // The measure is on the x axis of a histogram, and on the y axis of everything else
  if (config.type === 'histogram') {
    next.x = suggested?.x;
    next.y = config.x;
  } else if (type === 'histogram') {
    next.x = config.y;
  }

  // Fill in what the new type needs but does not have. No column is used twice:
  // `revenue by revenue` says nothing.
  const used = new Set<string>();
  for (const { field, kinds, required } of chartFields(next)) {
    const isUsable = (name: string | undefined) =>
      name !== undefined && !used.has(name) && columns.some((column) => column.name === name && kinds.includes(column.kind));
    if (!isUsable(next[field])) {
      next[field] = required ? [suggested?.[field], suggested?.x, suggested?.y].find(isUsable) : undefined;
    }
    const chosen = next[field];
    if (chosen !== undefined) used.add(chosen);
  }
  return next;
}

// =============================================================================
// LABELS
// =============================================================================

export const AGGREGATE_LABELS: Record<Aggregate, string> = {
  sum: 'Sum',
  avg: 'Average',
  median: 'Median',
  min: 'Minimum',
  max: 'Maximum',
  count: 'Count of rows',
  count_distinct: 'Distinct count',
};

export function measureLabel({ aggregate, y }: Pick<ChartConfig, 'aggregate' | 'y'>): string {
  return aggregate === 'count' ? AGGREGATE_LABELS.count : `${AGGREGATE_LABELS[aggregate]} of ${y}`;
}

/** Title derived from what the chart shows. */
export function chartTitle(config: ChartConfig): string {
  const { type, x, y, series } = config;
  switch (type) {
    case 'scatter':
      return `${y} vs ${x}`;
    case 'histogram':
      return `Distribution of ${x}`;
    case 'box':
      return x ? `${y} by ${x}` : `Distribution of ${y}`;
    case 'number':
      return measureLabel(config);
    default:
      return `${measureLabel(config)} by ${x}${series ? ` and ${series}` : ''}`;
  }
}

// =============================================================================
// QUERIES
// =============================================================================

export function sourceSql(source: ChartSource): string {
  return source.kind === 'table' ? quoteIdent(source.name) : asSubquery(source.sql);
}

const DAY_MS = 86_400_000;
const GRAINS: readonly { grain: TimeGrain; ms: number }[] = [
  { grain: 'second', ms: 1000 },
  { grain: 'minute', ms: 60_000 },
  { grain: 'hour', ms: 3_600_000 },
  { grain: 'day', ms: DAY_MS },
  { grain: 'week', ms: 7 * DAY_MS },
  { grain: 'month', ms: 30.4 * DAY_MS },
  { grain: 'quarter', ms: 91.3 * DAY_MS },
  { grain: 'year', ms: 365 * DAY_MS },
];

/** The finest bucket width that splits a datetime column into at most `maxBuckets`. */
function pickTimeGrain({ type, distinct, range }: ChartColumn, maxBuckets: number): TimeGrain {
  if (!range || distinct <= maxBuckets) return 'none';
  const span = range[1] - range[0];
  const candidates = type === 'DATE' ? GRAINS.filter(({ ms }) => ms >= DAY_MS) : GRAINS;
  return candidates.find(({ ms }) => span / ms <= maxBuckets)?.grain ?? 'year';
}

/** The bucket width a chart uses for its datetime `x`. */
export function resolveTimeGrain({ type, timeGrain }: Pick<ChartConfig, 'type' | 'timeGrain'>, column: ChartColumn): TimeGrain {
  if (timeGrain !== 'auto') return timeGrain;
  return pickTimeGrain(column, type === 'line' || type === 'area' ? 400 : 40);
}

const seriesLimit = (type: ChartType) => (type === 'heatmap' ? MAX_HEATMAP_ROWS : MAX_SERIES);

/** The bucket width a chart uses for a datetime column it is split by. */
export function resolveSeriesGrain({ type }: Pick<ChartConfig, 'type'>, column: ChartColumn): TimeGrain {
  return pickTimeGrain(column, seriesLimit(type));
}

/** A datetime column as DATE or TIMESTAMP, in UTC like all times in the app. */
export function timeSql({ name, type }: ChartColumn): string {
  if (type === 'DATE') return quoteIdent(name);
  return type.includes('TIME ZONE') ? `make_timestamp(epoch_us(${quoteIdent(name)}))` : `${quoteIdent(name)}::TIMESTAMP`;
}

/** Expression for a column that positions marks: a double, or text that sorts and plots correctly. */
function dimensionSql(column: ChartColumn, grain: TimeGrain): string {
  if (column.kind === 'numeric') return `${quoteIdent(column.name)}::DOUBLE`;
  if (column.kind !== 'datetime') return `${quoteIdent(column.name)}::VARCHAR`;
  if (grain === 'none') return `${timeSql(column)}::VARCHAR`;
  const isWithinDay = grain === 'second' || grain === 'minute' || grain === 'hour';
  return `date_trunc('${grain}', ${timeSql(column)})::${isWithinDay ? 'TIMESTAMP' : 'DATE'}::VARCHAR`;
}

/** Like `dimensionSql`, for charts that name their groups instead of placing them on a time axis. */
function labelSql(column: ChartColumn, grain: TimeGrain): string {
  if (column.kind !== 'datetime') return dimensionSql(column, grain);
  const time = timeSql(column);
  switch (grain) {
    case 'year':
      return `strftime(${time}, '%Y')`;
    case 'quarter':
      return `strftime(${time}, '%Y Q') || quarter(${time})`;
    case 'month':
      return `strftime(${time}, '%Y-%m')`;
    default:
      return dimensionSql(column, grain);
  }
}

function measureSql({ aggregate }: ChartConfig, y: ChartColumn | undefined): string {
  if (aggregate === 'count' || !y) return 'count(*)::DOUBLE';
  const column = quoteIdent(y.name);
  if (aggregate === 'count_distinct') return `count(DISTINCT ${column})::DOUBLE`;
  // A single NaN or infinity would take the place of everything it is combined with
  const isFloat = y.type === 'FLOAT' || y.type === 'DOUBLE';
  return `(${aggregate}(${column})${isFloat ? ` FILTER (WHERE isfinite(${column}))` : ''})::DOUBLE`;
}

/** A repeatable random sample, so redrawing a chart does not change it. */
const sampleSql = (rows: number) => `USING SAMPLE reservoir(${rows} ROWS) REPEATABLE (42)`;

/**
 * Build the query behind a chart. `config` must be complete (see findMissingField).
 * @param maxPoints - Most marks to return for charts that draw individual points
 */
export function buildChartQuery(
  source: ChartSource,
  config: ChartConfig,
  columns: readonly ChartColumn[],
  maxPoints: number
): string {
  const from = `${sourceSql(source)} AS source`;
  const find = (name: string | undefined) => columns.find((column) => column.name === name);
  switch (config.type) {
    case 'scatter':
      return scatterQuery(from, config, find(config.x)!, find(config.series), maxPoints);
    case 'histogram':
      return histogramQuery(from, find(config.x)!, config.bins ?? DEFAULT_BINS);
    case 'box':
      return boxQuery(from, config, find(config.x));
    case 'pie':
      return pieQuery(from, config, find(config.x)!, find(config.y));
    case 'number':
      // Without any values there is no row, like in the other queries
      return `SELECT y FROM (SELECT ${measureSql(config, find(config.y))} AS y FROM ${from}) WHERE y IS NOT NULL`;
    default:
      return groupedQuery(from, config, { x: find(config.x)!, y: find(config.y), series: find(config.series) }, maxPoints);
  }
}

/**
 * One row per mark with its `x`, `series` and `y`. `x_total` and `series_total`
 * tell how many there would be without limits.
 */
function groupedQuery(
  from: string,
  config: ChartConfig,
  { x, y, series }: { x: ChartColumn; y: ChartColumn | undefined; series: ChartColumn | undefined },
  maxPoints: number
): string {
  const isHeatmap = config.type === 'heatmap';
  // Categories are ranked and cut off; dates and numbers have an axis of their own
  const isRanked = isHeatmap || x.kind === 'category';
  const xLimit = isHeatmap && x.kind !== 'category' ? MAX_HEATMAP_COLUMNS : config.limit ?? DEFAULT_LIMITS[config.type] ?? maxPoints;
  const maxSeries = seriesLimit(config.type);
  const xSql = (isHeatmap ? labelSql : dimensionSql)(x, resolveTimeGrain(config, x));
  const seriesSql = series && labelSql(series, resolveSeriesGrain(config, series));

  let marks = 'grouped';
  const ctes = [`grouped AS MATERIALIZED (
  SELECT ${xSql} AS x, ${seriesSql ? `${seriesSql} AS series, ` : ''}${measureSql(config, y)} AS y
  FROM ${from}${isRanked ? '' : `
  WHERE ${quoteIdent(x.name)} IS NOT NULL`}
  GROUP BY ALL
)`];
  if (isRanked) {
    marks = 'ranked';
    ctes.push(`x_rank AS (
  SELECT x, row_number() OVER (ORDER BY sum(y) DESC NULLS LAST, x) AS x_position, count(*) OVER ()::DOUBLE AS x_total
  FROM grouped GROUP BY x
  QUALIFY x_position <= ${xLimit}
)`, `ranked AS MATERIALIZED (
  SELECT grouped.*, x_position, x_total
  FROM grouped JOIN x_rank ON grouped.x IS NOT DISTINCT FROM x_rank.x
)`);
  }
  if (seriesSql) {
    const xColumns = isRanked ? 'x, x_position, x_total' : 'x';
    // A stack has to show the total, so its small series are added up instead of left out
    const isStack = config.stacked && (config.type === 'bar' || config.type === 'area');
    const isMergeable = isStack && (config.aggregate === 'sum' || config.aggregate === 'count');
    const split = isMergeable
      ? `SELECT ${xColumns}, CASE WHEN position <= ${maxSeries} THEN ${marks}.series END AS series, sum(y) AS y,
    least(position, ${maxSeries + 1})::DOUBLE AS series_position, total::DOUBLE AS series_total,
    CASE WHEN position > ${maxSeries} THEN total - ${maxSeries} END::DOUBLE AS merged`
      : `SELECT ${xColumns}, ${marks}.series, y, position::DOUBLE AS series_position, total::DOUBLE AS series_total`;
    ctes.push(`series_rank AS (
  SELECT series, row_number() OVER (ORDER BY sum(y) DESC NULLS LAST, series) AS position, count(*) OVER () AS total
  FROM ${marks} GROUP BY series
)`, `split AS MATERIALIZED (
  ${split}
  FROM ${marks} JOIN series_rank ON ${marks}.series IS NOT DISTINCT FROM series_rank.series
  ${isMergeable ? 'GROUP BY ALL' : `WHERE position <= ${maxSeries}`}
)`);
    marks = 'split';
  }

  const shown = isRanked
    ? `SELECT * EXCLUDE (x_position) FROM ${marks}`
    : `SELECT *, (SELECT count(*) FROM ${marks})::DOUBLE AS x_total FROM ${marks} ${sampleSql(maxPoints)}`;
  const order = isRanked && config.sort === 'value' ? 'x_position' : 'x';
  return `WITH ${ctes.join(',\n')}\n${shown}\nORDER BY ${order}${seriesSql ? ', series_position' : ''}`;
}

function pieQuery(from: string, config: ChartConfig, x: ChartColumn, y: ChartColumn | undefined): string {
  const limit = config.limit ?? DEFAULT_LIMITS.pie!;
  return `WITH grouped AS MATERIALIZED (
  SELECT ${labelSql(x, resolveTimeGrain(config, x))} AS x, ${measureSql(config, y)} AS y
  FROM ${from}
  GROUP BY ALL
),
ranked AS MATERIALIZED (
  SELECT x, y, row_number() OVER (ORDER BY y DESC, x) AS position
  FROM grouped WHERE y > 0
),
slices AS (
  SELECT x, y, NULL::DOUBLE AS merged, position FROM ranked WHERE position <= ${limit}
  UNION ALL
  SELECT NULL, sum(y), count(*)::DOUBLE, ${limit + 1} FROM ranked WHERE position > ${limit} HAVING count(*) > 0
)
SELECT x, y, merged, (SELECT count(*) FROM grouped WHERE y IS NULL OR y <= 0)::DOUBLE AS excluded
FROM slices ORDER BY position`;
}

function scatterQuery(from: string, config: ChartConfig, x: ChartColumn, series: ChartColumn | undefined, maxPoints: number): string {
  const y = quoteIdent(config.y!);
  return `WITH points AS MATERIALIZED (
  SELECT ${dimensionSql(x, 'none')} AS x, ${y}::DOUBLE AS y${series ? `, ${dimensionSql(series, 'none')} AS series` : ''}${config.size ? `, ${quoteIdent(config.size)}::DOUBLE AS size` : ''}
  FROM ${from}
  WHERE ${quoteIdent(x.name)} IS NOT NULL AND isfinite(${y}::DOUBLE)
)
SELECT *, (SELECT count(*) FROM points)::DOUBLE AS x_total FROM points ${sampleSql(maxPoints)}`;
}

function histogramQuery(from: string, column: ChartColumn, bins: number): string {
  const value = `${quoteIdent(column.name)}::DOUBLE`;
  const edges = `equi_width_bins(min(v), max(v), ${bins}, true)`;
  // Whole numbers get whole-number bins; fractional ones would leave every other bin
  // empty. Numbers too large for BIGINT have bins so wide that it makes no difference.
  const wholeEdges = `equi_width_bins(TRY_CAST(min(v) AS BIGINT), TRY_CAST(max(v) AS BIGINT), ${bins}, true)::DOUBLE[]`;
  return `WITH points AS MATERIALIZED (
  SELECT ${value} AS v FROM ${from} WHERE isfinite(${value})
),
counted AS (
  SELECT histogram(v, edges) AS bins
  FROM points, (SELECT ${/INT/.test(column.type) ? `coalesce(${wholeEdges}, ${edges})` : edges} AS edges FROM points)
)
SELECT unnest(map_keys(bins)) AS upper, unnest(map_values(bins))::DOUBLE AS y FROM counted`;
}

function boxQuery(from: string, config: ChartConfig, x: ChartColumn | undefined): string {
  const y = `${quoteIdent(config.y!)}::DOUBLE`;
  const limit = config.limit ?? 30;
  return `WITH points AS MATERIALIZED (
  SELECT ${x ? dimensionSql(x, resolveTimeGrain(config, x)) : `''`} AS x, ${y} AS y FROM ${from} WHERE isfinite(${y})
),
quartiles AS (
  SELECT x, count(*) AS n, count(*) OVER () AS total, avg(y) AS mean,
    quantile_cont(y, 0.25) AS q1, median(y) AS q2, quantile_cont(y, 0.75) AS q3
  FROM points GROUP BY x
  ORDER BY n DESC, x LIMIT ${limit}
)
SELECT quartiles.x, n::DOUBLE AS n, total::DOUBLE AS x_total, mean, q1, q2, q3,
  -- Whiskers end at the last value within 1.5 interquartile ranges of the box
  min(y) FILTER (WHERE y >= q1 - 1.5 * (q3 - q1)) AS lower,
  max(y) FILTER (WHERE y <= q3 + 1.5 * (q3 - q1)) AS upper
FROM quartiles JOIN points ON quartiles.x IS NOT DISTINCT FROM points.x
GROUP BY ALL
ORDER BY ${x?.kind === 'category' && config.sort === 'value' ? 'q2 DESC' : 'quartiles.x'}`;
}

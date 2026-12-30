/**
 * Describes the columns of a query's result: how many values are missing or
 * different, their range, and how they are distributed. DuckDB does the counting
 * over all rows, one column after the other, so the first ones show up early.
 */

import { DataType, type Schema, type Table as ArrowTable } from 'apache-arrow';
import { formatCell, isNumericType } from './arrowValues';
import { executeTemporaryScript } from './durableOperations';
import { asSubquery, formatIdent, quoteLiteral } from './sqlText';

export type Distribution =
  /** How many values fall into each of several equally wide ranges */
  | { kind: 'histogram'; bars: { label: string; count: number }[] }
  /** The most frequent values */
  | { kind: 'values'; values: { value: string; count: number }[] };

export interface ColumnOverview {
  name: string;
  type: string;
  missing: number;
  min: string | null;
  max: string | null;
  mean: number | null;
  // These are counted one column after the other. Undefined until then, null for types that have none.
  distinct?: number | null;
  median?: number | null;
  distribution?: Distribution | null;
}

export interface Overview {
  rowCount: number;
  /** Whether the query has more rows than were looked at */
  isPartial: boolean;
  /** Whether `distinct` is an estimate */
  isEstimated: boolean;
  columns: ColumnOverview[];
}

/** Results of queries are copied before they are counted, up to this many rows. Tables are always read in full. */
const MAX_COPIED_ROWS = 1_000_000;
/** Counting different values exactly takes too much memory beyond this */
const MAX_EXACT_ROWS = 10_000_000;
const MAX_BARS = 24;
const MAX_VALUES = 3;
const DAY_MS = 86_400_000;

type Kind = 'whole' | 'decimal' | 'date' | 'timestamp' | 'value' | 'nested';

function kindOf(type: DataType): Kind {
  if (DataType.isInt(type) || (DataType.isDecimal(type) && type.scale === 0)) return 'whole';
  if (isNumericType(type)) return 'decimal';
  if (DataType.isDate(type)) return 'date';
  if (DataType.isTimestamp(type)) return 'timestamp';
  const isNested = DataType.isStruct(type) || DataType.isList(type) || DataType.isFixedSizeList(type) || DataType.isMap(type) || DataType.isBinary(type);
  return isNested ? 'nested' : 'value';
}

/** The table behind `SELECT * FROM table`, which can be read as it is. */
const PLAIN_TABLE = /^\s*(?:SELECT\s+\*\s+)?FROM\s+("(?:[^"]|"")+"|[\p{L}_][\p{L}\p{N}_]*)\s*;?\s*$/iu;

interface OverviewScript {
  statements: string[];
  /** Position of the statement that measures all columns. After it, each column has two of its own. */
  measureAt: number;
  kinds: Kind[];
}

/** A single NaN or infinity would take the place of everything it is combined with. */
const finite = (aggregate: string, column: string) => `${aggregate}(${column}::DOUBLE) FILTER (WHERE isfinite(${column}::DOUBLE))`;
const isNumber = (kind: Kind) => kind === 'whole' || kind === 'decimal';

/** The statements that describe the result of `sql`, whose columns are those of `schema`. */
export function overviewScript(sql: string, schema: Schema): OverviewScript {
  const kinds = schema.fields.map(({ type }) => kindOf(type));
  // Two columns can have the same name, so they are addressed by position
  const names = kinds.map((_, i) => `c${i}`);
  const table = PLAIN_TABLE.exec(sql)?.[1];
  const source = `${table ?? asSubquery(sql)} AS source(${names.join(', ')})`;
  const from = table ? source : 'overview';
  const setup = table
    ? [`DESCRIBE FROM ${table}`]
    : [`CREATE TEMP TABLE overview AS FROM ${source} LIMIT ${MAX_COPIED_ROWS + 1}`, `DESCRIBE FROM ${asSubquery(sql)}`];

  const measures = names.flatMap((column, i) => {
    const measured = [`count(${column})::DOUBLE AS filled_${i}`];
    if (kinds[i] === 'nested' || kinds[i] === 'value') return measured;
    measured.push(`min(${column})::VARCHAR AS min_${i}`, `max(${column})::VARCHAR AS max_${i}`);
    return isNumber(kinds[i]) ? [...measured, `${finite('avg', column)} AS mean_${i}`] : measured;
  });
  return {
    statements: [
      ...setup,
      `SELECT count(*)::DOUBLE AS row_count, ${measures.join(', ')} FROM ${from}`,
      ...names.flatMap((column, i) => [countSql(from, column, kinds[i]), distributionSql(from, column, kinds[i])]),
    ],
    measureAt: setup.length,
    kinds,
  };
}

function countSql(from: string, column: string, kind: Kind): string {
  if (kind === 'nested') return 'SELECT NULL::DOUBLE AS distinct_values, NULL::DOUBLE AS median';
  // Only the branch that applies reads the table
  return `SELECT CASE WHEN (SELECT count(*) FROM ${from}) <= ${MAX_EXACT_ROWS}
  THEN (SELECT count(DISTINCT ${column}) FROM ${from})
  ELSE (SELECT least(approx_count_distinct(${column}), count(${column})) FROM ${from})
END::DOUBLE AS distinct_values, ${isNumber(kind) ? `(SELECT ${finite('median', column)} FROM ${from})` : 'NULL'}::DOUBLE AS median`;
}

function distributionSql(from: string, column: string, kind: Kind): string {
  if (kind === 'nested') return 'SELECT NULL';
  if (kind === 'value') {
    return `SELECT left(value, 200) AS value, n FROM (
  SELECT ${column}::VARCHAR AS value, count(*)::DOUBLE AS n FROM ${from} WHERE ${column} IS NOT NULL
  GROUP BY value ORDER BY n DESC, value LIMIT ${MAX_VALUES}
)`;
  }
  // Whole numbers and days are counted in steps of one or more, so that no bar stays empty by design
  const isStepped = kind === 'whole' || kind === 'date';
  const position = kind === 'date' ? `epoch_ms(${column}) // ${DAY_MS}` : kind === 'timestamp' ? `epoch_ms(${column})` : column;
  const isFinite = kind === 'whole' || kind === 'decimal' ? `isfinite(${column}::DOUBLE)` : `isfinite(${column})`;
  return `WITH points AS MATERIALIZED (
  SELECT (${position})::DOUBLE AS v FROM ${from} WHERE ${isFinite}
),
bounds AS (
  SELECT min(v) AS low, max(v) - min(v)${isStepped ? ' + 1' : ''} AS span FROM points
),
bars AS (
  SELECT low, span, ${isStepped ? `least(span, ${MAX_BARS})` : `CASE WHEN span > 0 THEN ${MAX_BARS} ELSE 1 END`} AS bars FROM bounds
)
SELECT least(floor((v - low) * bars / nullif(span, 0)), bars - 1)::DOUBLE AS bar, low, span, bars, count(*)::DOUBLE AS n
FROM points, bars GROUP BY ALL ORDER BY bar`;
}

/** Describe the columns of a query's result. `onProgress` is called with everything known so far. */
export async function loadColumnOverview(
  sql: string,
  schema: Schema,
  { signal, onProgress }: { signal: AbortSignal; onProgress: (overview: Overview) => void }
): Promise<void> {
  const { statements, measureAt, kinds } = overviewScript(sql, schema);
  let types: string[] = [];
  let overview: Overview | null = null;
  let position = 0;
  await executeTemporaryScript(statements, {
    signal,
    onResult: ({ table }) => {
      const at = position++;
      if (at === measureAt - 1) types = table.toArray().map((row) => String(row.column_type));
      if (at === measureAt) overview = readMeasures(table, schema, types, measureAt === 2);
      if (!overview) return;
      if (at > measureAt) {
        const index = Math.floor((at - measureAt - 1) / 2);
        const isCount = (at - measureAt) % 2 === 1;
        const found: Partial<ColumnOverview> = isCount
          ? { distinct: readNumber(table, 'distinct_values'), median: readNumber(table, 'median') }
          : { distribution: readDistribution(table, kinds[index]) };
        overview = { ...overview, columns: overview.columns.map((column, i) => (i === index ? { ...column, ...found } : column)) };
      }
      onProgress(overview);
    },
  });
}

const readNumber = (table: ArrowTable, name: string): number | null => table.getChild(name)?.get(0) ?? null;

function readMeasures(table: ArrowTable, schema: Schema, types: readonly string[], isCopied: boolean): Overview {
  const rowCount = readNumber(table, 'row_count') ?? 0;
  return {
    rowCount,
    isPartial: isCopied && rowCount > MAX_COPIED_ROWS,
    isEstimated: rowCount > MAX_EXACT_ROWS,
    columns: schema.fields.map(({ name, type }, i) => {
      const limit = (which: 'min' | 'max') => {
        const column = table.getChild(`${which}_${i}`);
        const text = column ? formatCell(column, 0) : null;
        const number = Number(text);
        // Larger numbers would lose digits
        return text !== null && isNumericType(type) && Math.abs(number) <= Number.MAX_SAFE_INTEGER ? formatNumber(number) : text;
      };
      return {
        name,
        type: types[i] ?? '',
        missing: rowCount - (readNumber(table, `filled_${i}`) ?? 0),
        min: limit('min'),
        max: limit('max'),
        mean: readNumber(table, `mean_${i}`),
      };
    }),
  };
}

export function readDistribution(table: ArrowTable, kind: Kind): Distribution | null {
  if (kind === 'nested') return null;
  if (kind === 'value') {
    return { kind: 'values', values: table.toArray().map((row) => ({ value: String(row.value), count: Number(row.n) })) };
  }
  const rows = table.toArray();
  if (rows.length === 0) return { kind: 'histogram', bars: [] };
  const { low, span, bars: barCount } = rows[0] as { low: number; span: number; bars: number };
  const width = span / barCount;
  const bars = Array.from({ length: barCount }, (_, i) => ({ label: rangeLabel(low + i * width, low + (i + 1) * width, kind), count: 0 }));
  for (const row of rows) bars[Number(row.bar)].count = Number(row.n);
  return { kind: 'histogram', bars };
}

function rangeLabel(from: number, to: number, kind: Kind): string {
  const day = (days: number) => new Date(days * DAY_MS).toISOString().slice(0, 10);
  // Ranges of steps end with the last one that is part of them
  const [first, last] = kind === 'whole' || kind === 'date' ? [Math.ceil(from), Math.max(Math.ceil(from), Math.ceil(to) - 1)] : [from, to];
  const label = (value: number) => {
    if (kind === 'date') return day(value);
    if (kind === 'timestamp') return new Date(value).toISOString().slice(0, 16).replace('T', ' ');
    return formatNumber(value);
  };
  return first === last ? label(first) : `${label(first)} to ${label(last)}`;
}

/** A number for reading: grouped digits, and no more decimals than its size calls for. */
export function formatNumber(value: number): string {
  if (Number.isInteger(value)) return value.toLocaleString('en-US');
  return value.toLocaleString('en-US', Math.abs(value) >= 1000 ? { maximumFractionDigits: 1 } : { maximumSignificantDigits: 4 });
}

/** SQL for the rows of `sql` that have a value, given as text, in a column. */
export function filterSql(sql: string, { name, type }: Pick<ColumnOverview, 'name' | 'type'>, value: string): string {
  const table = PLAIN_TABLE.exec(sql)?.[1];
  const column = type === 'VARCHAR' ? formatIdent(name) : `${formatIdent(name)}::VARCHAR`;
  return `SELECT *\nFROM ${table ?? asSubquery(sql.trim().replace(/;$/, ''))}\nWHERE ${column} = ${quoteLiteral(value)};`;
}

/** Reads what charts need to know about their source, and the rows behind them. */

import type { Table as ArrowTable } from 'apache-arrow';
import {
  buildChartQuery,
  columnKind,
  findMissingField,
  sourceSql,
  type ChartColumn,
  type ChartConfig,
  type ChartSource,
} from './chartQuery';
import { executeReadQuery } from './durableOperations';
import type { CatalogTable } from './schemaCatalog';
import { quoteIdent } from './sqlText';

export interface SourceProfile {
  columns: ChartColumn[];
  rowCount: number;
}

/** A finished chart query with the settings it was made for */
export interface LoadedChart {
  sql: string;
  table: ArrowTable;
  config: ChartConfig;
  columns: ChartColumn[];
}

/**
 * Results for one state of the data. The `tables` of the catalog stand for it: they
 * are a new object after every change, and the old object takes its results with it.
 */
const results = new WeakMap<readonly CatalogTable[], Map<string, Promise<ArrowTable>>>();

/** Run a query once for as long as the data stays the same. */
function readOnce(sql: string, tables: readonly CatalogTable[]): Promise<ArrowTable> {
  const cache = results.get(tables) ?? new Map<string, Promise<ArrowTable>>();
  results.set(tables, cache);
  const known = cache.get(sql);
  if (known) return known;

  const result = executeReadQuery(sql) as Promise<ArrowTable>;
  cache.set(sql, result);
  // It may work the next time, for example once another tab has opened the database
  result.catch(() => cache.delete(sql));
  return result;
}

/** Column types, distinct counts and time ranges of a chart source. */
export async function profileSource(source: ChartSource, tables: readonly CatalogTable[]): Promise<SourceProfile> {
  const from = `${sourceSql(source)} AS source`;
  const described = await readOnce(`DESCRIBE SELECT * FROM ${from}`, tables);
  const columns = described.toArray().map((row) => {
    const type = String(row.column_type);
    return { name: String(row.column_name), type, kind: columnKind(type) };
  });

  const measurements = columns.flatMap(({ name, kind }, i) => {
    const column = quoteIdent(name);
    if (kind === 'other') return [];
    const distinct = `approx_count_distinct(${column})::DOUBLE AS distinct_${i}`;
    if (kind !== 'datetime') return [distinct];
    return [distinct, `epoch_ms(min(${column}))::DOUBLE AS first_${i}`, `epoch_ms(max(${column}))::DOUBLE AS last_${i}`];
  });
  const measured = await readOnce(`SELECT ${['count(*)::DOUBLE AS row_count', ...measurements].join(', ')} FROM ${from}`, tables);
  const read = (name: string): number | null => measured.getChild(name)?.get(0) ?? null;

  return {
    rowCount: read('row_count') ?? 0,
    columns: columns.map((column, i) => {
      const first = read(`first_${i}`);
      const last = read(`last_${i}`);
      return { ...column, distinct: read(`distinct_${i}`) ?? 0, range: first === null || last === null ? undefined : [first, last] };
    }),
  };
}

/** Read the rows of a saved chart, whose source may have changed since. */
export async function loadChart(
  source: ChartSource,
  config: ChartConfig,
  tables: readonly CatalogTable[],
  maxPoints: number
): Promise<LoadedChart> {
  if (source.kind === 'table' && !tables.some(({ name }) => name === source.name)) {
    throw new Error(`The table "${source.name}" no longer exists.`);
  }
  const { columns } = await profileSource(source, tables);
  const missing = findMissingField(config, columns);
  if (missing) throw new Error(`The column "${config[missing.field]}" no longer exists or has another type.`);
  const sql = buildChartQuery(source, config, columns, maxPoints);
  return { sql, table: await readOnce(sql, tables), config, columns };
}

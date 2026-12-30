/** Reads what charts need to know about their source, and the rows behind a chart. */

import type { Table as ArrowTable } from 'apache-arrow';
import { columnKind, sourceSql, type ChartColumn, type ChartSource } from './chartQuery';
import { executeReadQuery } from './durableOperations';
import { quoteIdent } from './sqlText';

export interface SourceProfile {
  columns: ChartColumn[];
  rowCount: number;
}

/** Column types, distinct counts and time ranges of a chart source. */
export async function profileSource(source: ChartSource): Promise<SourceProfile> {
  const from = `${sourceSql(source)} AS source`;
  const described = (await executeReadQuery(`DESCRIBE SELECT * FROM ${from}`)) as ArrowTable;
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
  const measured = (await executeReadQuery(
    `SELECT ${['count(*)::DOUBLE AS row_count', ...measurements].join(', ')} FROM ${from}`
  )) as ArrowTable;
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

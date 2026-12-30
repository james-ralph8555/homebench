/** Converts columns to other types, reading numbers and dates in text the way they are written. */

import type { Table as ArrowTable } from 'apache-arrow';
import { columnKind } from './chartQuery';
import { executeReadQuery } from './durableOperations';
import { commonStyle, findNumberFormat, numberCountsSql, numberSql, readNumberCounts } from './numberFormats';
import { quoteIdent, quoteLiteral } from './sqlText';

export interface Conversion {
  /** The converted column */
  sql: string;
  /** How many values do not fit the new type and become NULL */
  lost: number;
  /** One of them */
  example: string | null;
  /** How many numbers lose their decimals */
  rounded: number;
}

/** Ways to write a date. Where several fit all values, the first one counts. */
const DATE_FORMATS = [
  '%m/%d/%Y', '%d/%m/%Y', '%d.%m.%Y', '%d-%m-%Y', '%Y/%m/%d', '%Y%m%d',
  '%m/%d/%y', '%d/%m/%y', '%d.%m.%y',
  '%b %d, %Y', '%B %d, %Y', '%d %b %Y', '%d %B %Y', '%d-%b-%Y', '%d-%b-%y',
];
const TIME_FORMATS = ['', ' %H:%M', ' %H:%M:%S', ' %I:%M %p', ' %I:%M:%S %p'];

const WHOLE_TYPE = /^U?(TINY|SMALL|BIG|HUGE)?INT(EGER)?$/;

const read = async (sql: string) => (await executeReadQuery(sql)) as ArrowTable;

/**
 * How to convert a column.
 * @param from - A table name or subquery, as SQL
 */
export async function convertColumn(from: string, { name, type }: { name: string; type: string }, newType: string): Promise<Conversion> {
  const column = quoteIdent(name);
  const isText = type === 'VARCHAR';
  let sql = `TRY_CAST(${column} AS ${newType})`;
  if (isText && columnKind(newType) === 'numeric') {
    const [counts] = readNumberCounts(await read(numberCountsSql([column], from)), 1);
    const format = findNumberFormat(counts, commonStyle([counts]));
    if (format) sql = `TRY_CAST(${numberSql(column, format)} AS ${newType})`;
  } else if (isText && columnKind(newType) === 'datetime') {
    sql = (await findDateSql(from, column, newType)) ?? sql;
  }

  const isRounded = columnKind(type) === 'numeric' && WHOLE_TYPE.test(newType);
  const isLost = `${column} IS NOT NULL AND ${sql} IS NULL`;
  const checked = await read(`SELECT
  count(*) FILTER (WHERE ${isLost})::DOUBLE AS lost,
  min(${column}::VARCHAR) FILTER (WHERE ${isLost}) AS example,
  ${isRounded ? `count(*) FILTER (WHERE ${sql}::DOUBLE <> ${column}::DOUBLE)` : '0'}::DOUBLE AS rounded
FROM ${from}`);
  const value = (measure: string) => checked.getChild(measure)?.get(0) ?? null;
  return { sql, lost: value('lost') ?? 0, example: value('example'), rounded: value('rounded') ?? 0 };
}

/** Rows that narrow down how dates are written */
const SAMPLE_ROWS = 1000;

/** SQL for text as dates in the notation most values are in, or null if DuckDB's own reads at least as many. */
async function findDateSql(from: string, column: string, type: string): Promise<string | null> {
  const parse = (format: string) => `try_strptime(trim(${column}), ${quoteLiteral(format)})`;
  /** How many values each format fits. A year of two digits would pass for one in the first century. */
  const count = async (formats: readonly string[], source: string): Promise<{ plain: number; fits: number[] }> => {
    const counts = await read(`SELECT count(TRY_CAST(${column} AS ${type}))::DOUBLE AS plain, ${formats
      .map((format, i) => `count(*) FILTER (WHERE year(${parse(format)}) >= 1000)::DOUBLE AS format_${i}`).join(', ')} FROM ${source}`);
    const value = (measure: string): number => counts.getChild(measure)?.get(0) ?? 0;
    return { plain: value('plain'), fits: formats.map((_, i) => value(`format_${i}`)) };
  };

  const formats = DATE_FORMATS.flatMap((date) => TIME_FORMATS.map((time) => date + time));
  const sample = await count(formats, `(SELECT ${column} FROM ${from} WHERE ${column} IS NOT NULL LIMIT ${SAMPLE_ROWS})`);
  const most = Math.max(...sample.fits);
  if (most <= sample.plain) return null;
  // Days up to 12 can be read two ways, which only a later row may settle
  const candidates = formats.filter((_, i) => sample.fits[i] === most);
  const all = await count(candidates, from);
  const best = candidates[all.fits.indexOf(Math.max(...all.fits))];
  return `CASE WHEN year(${parse(best)}) >= 1000 THEN ${parse(best)}::${type} END`;
}

/** What a conversion does to values it cannot keep, or null if it keeps all. */
export function describeLoss({ lost, example, rounded }: Conversion): string | null {
  const values = (count: number) => `${count.toLocaleString()} ${count === 1 ? 'value' : 'values'}`;
  const problems = [
    lost > 0 && `${values(lost)} ${lost === 1 ? 'does' : 'do'} not fit, such as “${example?.slice(0, 60)}”, and ${lost === 1 ? 'becomes' : 'become'} empty`,
    rounded > 0 && `${values(rounded)} ${rounded === 1 ? 'is' : 'are'} rounded`,
  ].filter(Boolean);
  return problems.length > 0 ? problems.join('; ') : null;
}

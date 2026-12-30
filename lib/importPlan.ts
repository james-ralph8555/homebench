/**
 * Decides how to read a data file: finds the SELECT that returns its rows with
 * the types its values have, beyond what DuckDB detects by itself.
 */

import type { Table as ArrowTable } from 'apache-arrow';
import { dataFormat } from './dataFormats';
import { executeReadQuery } from './durableOperations';
import { columnLetters, findTable, readWorkbook, type CellKind, type Sheet, type TableLayout } from './excelFile';
import {
  commonStyle,
  findNumberFormat,
  isPlaceholderSql,
  numberCountsSql,
  numberSql,
  readNumberCounts,
  type NumberFormat,
  type NumberStyle,
} from './numberFormats';
import { quoteIdent, quoteLiteral } from './sqlText';

/** What someone decided about a file. Everything left out is detected. */
export interface ReadOptions {
  /** Whether the first row has the column names */
  hasHeader?: boolean;
  /** CSV: character between values */
  delimiter?: string;
  /** CSV: lines to leave out at the top */
  skip?: number;
  /** CSV: how numbers are written */
  numbers?: NumberStyle;
  /** CSV: detect types from every row instead of a sample */
  isFullyScanned?: boolean;
  /** Excel: the sheet to read, by default the first one with data */
  sheet?: string;
  /** Excel: number of the first row, which is the one with the names if there are any */
  firstRow?: number;
}

export interface ImportPlan {
  /** Returns the rows of the file */
  query: string;
  /** What was read differently from how it is written, in words */
  notes: string[];
}

/** Rows that decide which text columns are worth checking in full */
const SAMPLE_ROWS = 2000;

const read = async (sql: string) => (await executeReadQuery(sql)) as ArrowTable;

async function describe(source: string): Promise<{ name: string; type: string }[]> {
  const table = await read(`DESCRIBE SELECT * FROM ${source}`);
  return table.toArray().map((row) => ({ name: String(row.column_name), type: String(row.column_type) }));
}

/**
 * Plan how to read a file.
 * @param registeredName - The name DuckDB knows the file by
 */
export async function planImport(registeredName: string, file: File, options: ReadOptions = {}): Promise<ImportPlan> {
  const name = quoteLiteral(registeredName);
  switch (dataFormat(registeredName)) {
    case 'csv':
      return planCsv(name, options);
    case 'parquet':
      return { query: `SELECT * FROM read_parquet(${name})`, notes: [] };
    case 'json':
      return { query: `SELECT * FROM read_json_auto(${name}, maximum_object_size = 104857600)`, notes: [] };
    case 'xlsx': {
      const sheets = await readSheets(file);
      const sheet = options.sheet === undefined ? sheets[0] : sheets.find((candidate) => candidate.name === options.sheet);
      const layout = sheet && findTable(sheet.rows, options);
      if (!layout) throw new Error(options.sheet === undefined ? 'This workbook is empty.' : `There is nothing to read in the sheet “${options.sheet}”.`);
      return planSheet(name, sheet, layout);
    }
    default:
      throw new Error(`Unsupported file type: ${file.name}`);
  }
}

const workbooks = new WeakMap<File, Promise<Sheet[]>>();

/** The sheets of a workbook that contain something. */
export function readSheets(file: File): Promise<Sheet[]> {
  const known = workbooks.get(file) ?? readWorkbook(file);
  workbooks.set(file, known);
  return known;
}

// =============================================================================
// CSV
// =============================================================================

async function planCsv(name: string, { delimiter, hasHeader, skip, numbers, isFullyScanned }: ReadOptions): Promise<ImportPlan> {
  const settings = [
    delimiter !== undefined && `delim = ${quoteLiteral(delimiter)}`,
    hasHeader !== undefined && `header = ${hasHeader}`,
    skip !== undefined && `skip = ${skip}`,
    isFullyScanned && 'sample_size = -1',
  ].filter((setting) => setting !== false && setting !== undefined);
  const source = (textColumns: readonly string[] = []) => {
    const types = textColumns.length > 0 ? [`types = {${textColumns.map((column) => `${quoteLiteral(column)}: 'VARCHAR'`).join(', ')}}`] : [];
    return `read_csv(${[name, ...settings, ...types].join(', ')})`;
  };
  const count = async (columns: readonly string[], from: string) =>
    (columns.length > 0 ? readNumberCounts(await read(numberCountsSql(columns.map(quoteIdent), from)), columns.length) : []);

  const columns = await describe(source());
  const namesOf = (type: string) => columns.filter((column) => column.type === type).map((column) => column.name);

  // Most text is text, which the first rows already show
  const texts = namesOf('VARCHAR');
  const sampled = await count(texts, `(SELECT * FROM ${source()} LIMIT ${SAMPLE_ROWS}) AS sample`);
  const candidates = texts.filter((_, i) => findNumberFormat(sampled[i], 'us') ?? findNumberFormat(sampled[i], 'eu'));
  const counts = await count(candidates, source());
  const style = numbers ?? commonStyle(counts);
  const formats = new Map<string, NumberFormat>();
  candidates.forEach((column, i) => {
    const format = findNumberFormat(counts[i], style);
    if (format && (!numbers || format.style === numbers)) formats.set(column, format);
  });

  // DuckDB takes the dots of 1.234 for decimal points. Where other numbers in the
  // file have decimal commas, they group digits.
  const regrouped: string[] = [];
  if (style === 'eu') {
    const decimals = namesOf('DOUBLE');
    const written = await count(decimals, source(decimals));
    decimals.forEach((column, i) => {
      const format = written[i].dots > 0 ? findNumberFormat(written[i], 'eu') : null;
      if (!format) return;
      formats.set(column, format);
      regrouped.push(column);
    });
  }

  if (formats.size === 0) return { query: `SELECT * FROM ${source()}`, notes: [] };
  const replacements = [...formats].map(([column, format]) => `${numberSql(quoteIdent(column), format)} AS ${quoteIdent(column)}`);
  return { query: `SELECT * REPLACE (${replacements.join(', ')}) FROM ${source(regrouped)}`, notes: describeFormats(formats) };
}

/** `a`, `a and b`, `a, b and c`, `a, b, c and 4 more` */
function listNames(names: readonly string[]): string {
  const shown = names.length > 4 ? [...names.slice(0, 3), `${names.length - 3} more`] : names;
  return shown.length < 2 ? shown.join('') : `${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]}`;
}

function describeFormats(formats: ReadonlyMap<string, NumberFormat>): string[] {
  const all = [...formats];
  const written = all.filter(([, { isFormatted }]) => isFormatted);
  const [longest] = [...written].sort(([, a], [, b]) => b.example.length - a.example.length);
  const notes = longest ? [`${listNames(written.map(([name]) => name))} read as ${written.length === 1 ? 'a number' : 'numbers'}, such as ${longest[1].example}`] : [];
  for (const [name, { placeholder }] of all) {
    if (placeholder) notes.push(`“${placeholder.text}” in ${name} left empty (${placeholder.count.toLocaleString()} ${placeholder.count === 1 ? 'value' : 'values'})`);
  }
  return notes;
}

// =============================================================================
// EXCEL
// =============================================================================

/** SQL that turns the text of a numeric cell into the value its format gives it, or NULL if it is something else. */
function cellSql(cell: string, kind: Exclude<CellKind, 'text'>, isDate1904: boolean): string {
  const days = `TRY_CAST(${cell} AS DOUBLE)`;
  const epoch = isDate1904 ? '1904-01-01' : '1899-12-30';
  const interval = `to_microseconds(round(${days} * 86400000)::BIGINT * 1000)`;
  switch (kind) {
    case 'number':
      return days;
    case 'boolean':
      return `CASE ${cell} WHEN '1' THEN true WHEN '0' THEN false END`;
    case 'date':
      return `DATE '${epoch}' + floor(${days})::INTEGER`;
    case 'timestamp':
      return `TIMESTAMP '${epoch}' + ${interval}`;
    case 'time':
      return `TIME '00:00:00' + ${interval}`;
    case 'duration':
      return interval;
  }
}

/** What to read a column as, given the kinds of values in its first rows. */
function columnKind(kinds: ReadonlySet<CellKind>): CellKind {
  if (kinds.has('timestamp') || (kinds.has('date') && kinds.has('time'))) return 'timestamp';
  const kind = (['date', 'time', 'duration', 'number', 'boolean'] as const).find((candidate) => kinds.has(candidate));
  // An empty start says nothing, so whether there are only numbers is up to the rest
  return kind ?? (kinds.has('text') ? 'text' : 'number');
}

async function planSheet(name: string, { key, lastRow, isDate1904 }: Sheet, layout: TableLayout): Promise<ImportPlan> {
  const { firstRow, hasHeader, firstColumn, columns } = layout;
  const range = `${columnLetters(firstColumn)}${firstRow}:${columnLetters(firstColumn + columns.length - 1)}${Math.max(lastRow, firstRow)}`;
  const source = `read_xlsx(${name}, sheet = ${quoteLiteral(key)}, range = '${range}', header = ${hasHeader}, all_varchar = true, stop_at_empty = false)`;
  const names = (await describe(source)).map((column) => column.name);
  const cells = names.map((_, i) => `c${i}`);
  const from = `${source} AS cells(${cells.join(', ')})`;
  const kinds = columns.map(columnKind);

  const measures = cells.flatMap((cell, i) => {
    const kind = kinds[i];
    if (kind === 'text') return [];
    const value = cellSql(cell, kind, isDate1904);
    return [
      `count(${cell}) FILTER (WHERE NOT ${isPlaceholderSql(cell)})::DOUBLE AS filled_${i}`,
      `count(${value})::DOUBLE AS read_${i}`,
      `count(*) FILTER (WHERE ${value} IS NULL AND ${isPlaceholderSql(cell)})::DOUBLE AS placeholders_${i}`,
      `min(${cell}) FILTER (WHERE ${isPlaceholderSql(cell)}) AS placeholder_${i}`,
      ...(kind === 'number' ? [`count(*) FILTER (WHERE ${value} = floor(${value}) AND abs(${value}) < 1e15)::DOUBLE AS whole_${i}`] : []),
    ];
  });
  const measured = await read(`SELECT ${['count(*)', ...measures].join(',\n  ')}\nFROM ${from}`);
  const value = (measure: string, i: number): number => measured.getChild(`${measure}_${i}`)?.get(0) ?? 0;

  // Text next to numbers, or numbers entered as text
  const written = readNumberCounts(await read(numberCountsSql(cells, from)), cells.length);
  const formats = new Map<string, NumberFormat>();
  const expressions = cells.map((cell, i) => {
    const kind = kinds[i];
    if (kind !== 'text' && value('read', i) === value('filled', i) && value('read', i) > 0) {
      const text: string | null = measured.getChild(`placeholder_${i}`)?.get(0) ?? null;
      if (text) formats.set(names[i], { style: 'us', isWhole: false, isFormatted: false, example: '', placeholder: { text, count: value('placeholders', i) } });
      return kind === 'number' && value('whole', i) === value('read', i) ? `TRY_CAST(${cell} AS BIGINT)` : cellSql(cell, kind, isDate1904);
    }
    // Digits entered as text can be codes, which signs and separators rule out
    const isFormatted = written[i].commas + written[i].decorated > 0;
    const format = isFormatted || kind === 'number' ? findNumberFormat(written[i], commonStyle(written)) : null;
    if (format) {
      formats.set(names[i], format);
      return numberSql(cell, format);
    }
    // Dates among text would otherwise turn into the numbers that stand for them
    return kind === 'text' || kind === 'number' ? cell : `coalesce((${cellSql(cell, kind, isDate1904)})::VARCHAR, ${cell})`;
  });

  const selected = expressions.map((expression, i) => `${expression} AS ${quoteIdent(names[i])}`);
  return {
    query: `SELECT ${selected.join(', ')} FROM ${from} WHERE coalesce(${cells.join(', ')}) IS NOT NULL`,
    notes: describeFormats(formats),
  };
}

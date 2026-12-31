/**
 * Reads values out of Arrow results the way DuckDB prints them.
 *
 * Arrow hands out raw storage: decimals without their scale, dates as epoch
 * milliseconds, times as microseconds. Everything that shows or copies results
 * goes through this module. Cells are addressed by column vector rather than by
 * name because a result can contain the same column name twice (joins).
 */

import {
  DataType, FixedSizeList, List, Map_, Precision, RecordBatch, Schema, Struct, Table, TimeUnit, Utf8, tableToIPC, vectorFromArray,
  type Data, type Field, type Table as ArrowTable, type Vector,
} from 'apache-arrow';

/** A cell as a value that sorts and filters correctly. */
export type CellValue = string | number | bigint | null;

const MAX_BINARY_BYTES = 32;

export function isNumericType(type: DataType): boolean {
  return DataType.isInt(type) || DataType.isFloat(type) || DataType.isDecimal(type);
}

/** Cell text as DuckDB would print it, or null for SQL NULL. */
export function formatCell(column: Vector, row: number): string | null {
  const { type } = column;
  if (isIntervalOrNested(type)) return column.isValid(row) ? formatIntervalOrNested(column, row) : null;
  const value: unknown = column.get(row);
  return value === null || value === undefined ? null : formatValue(value, type);
}

function isIntervalOrNested(type: DataType): boolean {
  return DataType.isInterval(type) || DataType.isStruct(type) || DataType.isList(type) || DataType.isFixedSizeList(type) || DataType.isMap(type);
}

/**
 * Values made of others are put together from the columns that hold their
 * parts. Taking them from Arrow as objects would lose the parts' types, and cut
 * intervals in the wrong places (see `INTERVAL_WORDS`).
 */
function formatIntervalOrNested(column: Vector, row: number): string {
  const { type } = column;
  const cell = (part: Vector, index: number) => formatCell(part, index) ?? 'NULL';
  if (DataType.isStruct(type)) {
    return `{${type.children.map(({ name }, i) => `'${name}': ${cell(column.getChildAt(i)!, row)}`).join(', ')}}`;
  }

  if (DataType.isInterval(type)) {
    const { chunk, index } = locate(column, row);
    return formatInterval(chunk.values.subarray(index * INTERVAL_WORDS, (index + 1) * INTERVAL_WORDS));
  }
  const { items, rows } = itemsOf(column, row);
  if (DataType.isMap(type)) {
    const [keys, values] = [items.getChildAt(0)!, items.getChildAt(1)!];
    return `{${rows.map((item) => `${cell(keys, item)}=${cell(values, item)}`).join(', ')}}`;
  }
  return `[${rows.map((item) => cell(items, item)).join(', ')}]`;
}

/** The chunk a row is in, its position there, and how many list items the chunks before hold. */
function locate(column: Vector, row: number): { chunk: Data; index: number; itemsBefore: number } {
  let index = row;
  let itemsBefore = 0;
  let chunk: Data = column.data[0];
  for (const data of column.data) {
    chunk = data;
    if (index < data.length) break;
    index -= data.length;
    itemsBefore += data.children[0]?.length ?? 0;
  }
  return { chunk, index, itemsBefore };
}

/** The items of a list or map: the column that holds them, and which of its rows they are. */
function itemsOf(column: Vector, row: number): { items: Vector; rows: number[] } {
  const { type } = column;
  const { chunk, index, itemsBefore } = locate(column, row);
  const [start, end] = DataType.isFixedSizeList(type)
    ? [index * type.listSize, (index + 1) * type.listSize]
    : [chunk.valueOffsets[index], chunk.valueOffsets[index + 1]];
  return { items: column.getChildAt(0)!, rows: Array.from({ length: end - start }, (_, i) => itemsBefore + start + i) };
}

export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

/** A cell as JSON: nested values as objects and arrays, numbers as far as JSON has them, everything else as text. */
export function jsonValue(column: Vector, row: number): JsonValue {
  const { type } = column;
  if (!column.isValid(row)) return null;
  if (DataType.isStruct(type)) {
    return Object.fromEntries(type.children.map(({ name }, i) => [name, jsonValue(column.getChildAt(i)!, row)]));
  }
  if (DataType.isList(type) || DataType.isFixedSizeList(type)) {
    const { items, rows } = itemsOf(column, row);
    return rows.map((item) => jsonValue(items, item));
  }
  if (DataType.isMap(type)) {
    const { items, rows } = itemsOf(column, row);
    return Object.fromEntries(rows.map((item) => [formatCell(items.getChildAt(0)!, item) ?? 'NULL', jsonValue(items.getChildAt(1)!, item)]));
  }
  if (DataType.isBool(type)) return column.get(row) as boolean;
  const value = cellValue(column, row);
  // JSON has no NaN or infinity, and readers round integers this large
  return typeof value === 'bigint' || (typeof value === 'number' && !Number.isFinite(value)) ? String(value) : value;
}

/** JSON over several lines, except for parts short enough to read in one. */
export function formatJson(value: JsonValue, indent = ''): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  const inner = `${indent}  `;
  const [open, close, entries, inline] = Array.isArray(value)
    ? ['[', ']', value.map((item) => formatJson(item, inner)), `[${value.map((item) => formatJson(item)).join(', ')}]`]
    : ['{', '}', Object.entries(value).map(([key, item]) => `${JSON.stringify(key)}: ${formatJson(item, inner)}`),
      `{ ${Object.entries(value).map(([key, item]) => `${JSON.stringify(key)}: ${formatJson(item)}`).join(', ')} }`];
  if (entries.length === 0) return open + close;
  return inline.length <= 40 && !inline.includes('\n') ? inline : `${open}\n${inner}${entries.join(`,\n${inner}`)}\n${indent}${close}`;
}

/** Numbers as numbers, everything else as its text. */
export function cellValue(column: Vector, row: number): CellValue {
  const { type } = column;
  if (!isNumericType(type)) return formatCell(column, row);
  const value: unknown = column.get(row);
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return value;
  if (typeof value === 'bigint') {
    const number = Number(value);
    return Number.isSafeInteger(number) ? number : value;
  }
  return Number(formatValue(value, type));
}

export interface NamedColumn {
  name: string;
  vector: Vector;
}

export function namedColumns(table: ArrowTable): NamedColumn[] {
  return table.schema.fields.map(({ name }, i) => ({ name, vector: table.getChildAt(i)! }));
}

/** Column names with a number added to repeated ones, like DuckDB does it: `id`, `id_1`. */
export function uniqueNames(columns: readonly Pick<NamedColumn, 'name'>[]): string[] {
  const used = new Set<string>();
  return columns.map(({ name }) => {
    let unique = name;
    for (let n = 1; used.has(unique); n++) unique = `${name}_${n}`;
    used.add(unique);
    return unique;
  });
}

/** Rows as `{ column: text }`, for small previews. */
export function toTextRows(table: ArrowTable): Record<string, string | null>[] {
  const columns = namedColumns(table);
  return Array.from({ length: table.numRows }, (_, row) =>
    Object.fromEntries(columns.map(({ name, vector }) => [name, formatCell(vector, row)]))
  );
}

/** The columns with a header line as CSV (`,`) or TSV (`\t`) text; NULL becomes an empty field. */
export function toDelimited(columns: readonly NamedColumn[], delimiter: ',' | '\t'): string {
  const escape = (text: string) =>
    text.includes(delimiter) || /["\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  const lines = [columns.map(({ name }) => escape(name)).join(delimiter)];
  const rowCount = columns[0]?.vector.length ?? 0;
  for (let row = 0; row < rowCount; row++) {
    lines.push(columns.map(({ vector }) => escape(formatCell(vector, row) ?? '')).join(delimiter));
  }
  return lines.join('\n');
}

function formatValue(value: unknown, type: DataType): string {
  if (DataType.isDecimal(type)) return formatDecimal(String(value), type.scale);
  if (DataType.isDate(type)) return formatTimestamp(Number(value)).slice(0, 10);
  if (DataType.isTimestamp(type)) return formatTimestamp(Number(value)) + (type.timezone ? '+00' : '');
  if (DataType.isTime(type)) return formatTime(value, type.unit);
  if (DataType.isFloat(type) && type.precision !== Precision.DOUBLE) return formatFloat(Number(value));
  if (DataType.isBinary(type)) return formatBinary(value as Uint8Array);
  return String(value);
}

/** The fewest digits that read back as the same 32-bit float: 1.1 rather than 1.100000023841858. */
function formatFloat(value: number): string {
  for (let digits = 6; digits <= 9; digits++) {
    const rounded = Number(value.toPrecision(digits));
    if (Math.fround(rounded) === value) return String(rounded);
  }
  return String(value); // NaN
}

function formatDecimal(unscaled: string, scale: number): string {
  if (scale <= 0) return unscaled;
  const negative = unscaled.startsWith('-');
  const digits = (negative ? unscaled.slice(1) : unscaled).padStart(scale + 1, '0');
  return `${negative ? '-' : ''}${digits.slice(0, -scale)}.${digits.slice(-scale)}`;
}

/** `YYYY-MM-DD HH:MM:SS[.ffffff]` in UTC. */
function formatTimestamp(epochMs: number): string {
  const wholeMs = Math.floor(epochMs);
  const date = new Date(wholeMs);
  if (Number.isNaN(date.getTime())) return epochMs < 0 ? '-infinity' : 'infinity';
  const [day, time] = date.toISOString().split('T');
  // Arrow keeps microseconds as fractions of a millisecond
  const micros = Math.round((epochMs - wholeMs) * 1000);
  return `${day} ${time.slice(0, 8)}${fraction(date.getUTCMilliseconds() * 1000 + micros)}`;
}

const UNITS_PER_SECOND: Record<TimeUnit, bigint> = {
  [TimeUnit.SECOND]: BigInt(1),
  [TimeUnit.MILLISECOND]: BigInt(1_000),
  [TimeUnit.MICROSECOND]: BigInt(1_000_000),
  [TimeUnit.NANOSECOND]: BigInt(1_000_000_000),
};

function formatTime(value: unknown, unit: TimeUnit): string {
  return formatClock(Number((BigInt(value as number | bigint) * BigInt(1_000_000)) / UNITS_PER_SECOND[unit]));
}

function formatClock(micros: number): string {
  const seconds = Math.floor(micros / 1_000_000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(Math.floor(seconds / 3600))}:${pad(Math.floor(seconds / 60) % 60)}:${pad(seconds % 60)}${fraction(micros % 1_000_000)}`;
}

function fraction(micros: number): string {
  return micros === 0 ? '' : `.${String(micros).padStart(6, '0').replace(/0+$/, '')}`;
}

/**
 * DuckDB intervals are four 32-bit words: months, days, and nanoseconds in two.
 * Arrow JS 17 takes them for three words wide, so it finds the wrong values and
 * cuts their buffers short. They have to be read from the buffer directly.
 */
const INTERVAL_WORDS = 4;

function formatInterval([months, days, lowNanos, highNanos]: Int32Array): string {
  const nanos = (BigInt(highNanos) << BigInt(32)) | BigInt(lowNanos >>> 0);
  const micros = Number(nanos / BigInt(1000));

  const parts: string[] = [];
  const add = (count: number, unit: string) => {
    if (count !== 0) parts.push(`${count} ${unit}${Math.abs(count) === 1 ? '' : 's'}`);
  };
  add(Math.trunc(months / 12), 'year');
  add(months % 12, 'month');
  add(days, 'day');
  if (micros !== 0 || parts.length === 0) parts.push(`${micros < 0 ? '-' : ''}${formatClock(Math.abs(micros))}`);
  return parts.join(' ');
}

function formatBinary(bytes: Uint8Array): string {
  const hex = Array.from(bytes.subarray(0, MAX_BINARY_BYTES), (byte) => `\\x${byte.toString(16).toUpperCase().padStart(2, '0')}`).join('');
  return bytes.length > MAX_BINARY_BYTES ? `${hex}… (${bytes.length.toLocaleString()} bytes)` : hex;
}

/** Whether values of this type are, or contain, those of an ENUM: positions in the list of its names. */
export function hasEnum(type: DataType): boolean {
  return DataType.isDictionary(type) || (type.children ?? []).some((child) => hasEnum(child.type));
}

/**
 * Rows with the values of ENUMs as text. DuckDB-WASM sends them as positions in the
 * list of names, but without the list when it sends rows batch by batch.
 * @param sample - Rows of the same types that came with the names
 */
export function enumsAsText(batches: readonly RecordBatch[], sample: RecordBatch): ArrowTable {
  const converted = batches.map(({ data }) => spellOut(data, sample.data) as Data<Struct>);
  const schema = new Schema(converted[0].type.children);
  return new Table(schema, converted.map((data) => new RecordBatch(schema, data)));
}

function spellOut(data: Data, sample: Data): Data {
  const { type } = data;
  if (DataType.isDictionary(type)) {
    const names = sample.dictionary!;
    return vectorFromArray(Array.from({ length: data.length }, (_, i) => (data.getValid(i) ? names.get(data.values[i]) : null)), new Utf8()).data[0];
  }
  if (!hasEnum(type)) return data;
  const children = data.children.map((child, i) => spellOut(child, sample.children[i]));
  const fields = (type.children as Field[]).map((field, i) => field.clone({ type: children[i].type }));
  return data.clone(typeOf(type, fields), data.offset, data.length, data.nullCount, data.buffers, children);
}

/** The same kind of nested type with other parts. */
function typeOf(type: DataType, fields: Field[]): DataType {
  if (DataType.isList(type)) return new List(fields[0]);
  if (DataType.isFixedSizeList(type)) return new FixedSizeList(type.listSize, fields[0]);
  if (DataType.isMap(type)) return new Map_(fields[0] as Field<Struct<{ key: DataType; value: DataType }>>, type.keysSorted);
  return new Struct(fields);
}

/** The table in Arrow's IPC format, with interval buffers in full length. */
export function toIpc(table: ArrowTable): Uint8Array {
  const widenIntervals = (data: Data): Data => {
    if (DataType.isInterval(data.type)) {
      // Lists write a slice of their items, which is a clone with the wrong width again
      const clone = data.clone.bind(data);
      Object.assign(data, {
        stride: INTERVAL_WORDS,
        clone: (...args: Parameters<Data['clone']>) => widenIntervals(clone(...args)),
      });
    }
    data.children.forEach(widenIntervals);
    return data;
  };
  for (const { data } of table.batches) widenIntervals(data);
  return tableToIPC(table);
}

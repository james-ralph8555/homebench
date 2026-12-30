/**
 * Recognizes text columns that hold numbers written for people, like `1.168,38`,
 * `$1,234.50` or `(5.00)`, possibly with `n/a` where there is no value.
 *
 * DuckDB can be told about separators, but then reads `12.5` as 125 if dots are
 * said to group digits. So a column is only converted when each of its values is
 * a number in the same notation.
 */

import type { Table as ArrowTable } from 'apache-arrow';
import { quoteLiteral } from './sqlText';

/** `us`: 1,234.56 — `eu`: 1.234,56 */
export type NumberStyle = 'us' | 'eu';

export interface NumberFormat {
  style: NumberStyle;
  /** Whether no value has decimals */
  isWhole: boolean;
  /** Whether there is more to it than digits and a decimal point */
  isFormatted: boolean;
  /** A value as it was written, to show what was converted */
  example: string;
  /** Text that stands for a missing value, and how often */
  placeholder: { text: string; count: number } | null;
}

/** What is known about the values of one text column */
export interface NumberCounts {
  filled: number;
  placeholders: number;
  placeholder: string | null;
  us: number;
  eu: number;
  usDecimals: number;
  euDecimals: number;
  commas: number;
  dots: number;
  /** Values with a currency sign or in parentheses */
  decorated: number;
  currencies: number;
  digits: number;
  example: string | null;
}

const CURRENCY = '[$€£¥]';
const MINUS = '[-−+]?';
const PLACEHOLDER = '(?i)(?:|n/?a|n\\.a\\.|null|none|nan|-+|–|—|\\?|#n/a|#value!|#div/0!|#ref!|#name\\?|#num!)';

/** Digit groups must be complete, and a leading zero makes it a code rather than a number. */
function numberPattern(style: NumberStyle): string {
  const [group, decimal] = style === 'us' ? ["[,'’]", '\\.'] : ['[. \\x{00A0}\\x{202F}]', ','];
  const digits = `(?:0|[1-9]\\d{0,2}(?:${group}\\d{3})+|[1-9]\\d*)(?:${decimal}\\d+)?`;
  const signed = `${MINUS}\\s?(?:${CURRENCY}\\s?)?${MINUS}${digits}(?:\\s?${CURRENCY})?`;
  return `(?:${signed}|\\(${signed}\\))`;
}

/** Whether text stands for a missing value, such as `n/a` or `-` */
export const isPlaceholderSql = (text: string) => `regexp_full_match(trim(${text}), ${PATTERNS.placeholder})`;

const PATTERNS = { us: quoteLiteral(numberPattern('us')), eu: quoteLiteral(numberPattern('eu')), placeholder: quoteLiteral(PLACEHOLDER) };

/** A query that counts what `columns`, given as SQL for text, contain. Read its result with `readNumberCounts`. */
export function numberCountsSql(columns: readonly string[], from: string): string {
  const measures = columns.flatMap((column, i) => {
    const text = `trim(${column})`;
    const count = (condition: string) => `count(${column}) FILTER (WHERE ${condition})::DOUBLE`;
    const isPlaceholder = isPlaceholderSql(column);
    return [
      `count(${column})::DOUBLE AS filled_${i}`,
      `${count(isPlaceholder)} AS placeholders_${i}`,
      `min(${text}) FILTER (WHERE ${isPlaceholder} AND ${text} <> '') AS placeholder_${i}`,
      `${count(`regexp_full_match(${text}, ${PATTERNS.us})`)} AS us_${i}`,
      `${count(`regexp_full_match(${text}, ${PATTERNS.eu})`)} AS eu_${i}`,
      `${count(`regexp_matches(${text}, '\\.\\d+\\D*$')`)} AS us_decimals_${i}`,
      `${count(`regexp_matches(${text}, ',\\d+\\D*$')`)} AS eu_decimals_${i}`,
      `${count(`contains(${column}, ',')`)} AS commas_${i}`,
      `${count(`contains(${column}, '.')`)} AS dots_${i}`,
      `${count(`regexp_matches(${column}, '[$€£¥(]')`)} AS decorated_${i}`,
      `count(DISTINCT nullif(regexp_extract(${column}, '${CURRENCY}'), ''))::DOUBLE AS currencies_${i}`,
      `max(length(regexp_replace(${column}, '\\D', '', 'g')))::DOUBLE AS digits_${i}`,
      `max_by(${text}, length(${text})) FILTER (WHERE NOT ${isPlaceholder}) AS example_${i}`,
    ];
  });
  return `SELECT ${measures.join(',\n  ')}\nFROM ${from}`;
}

export function readNumberCounts(table: ArrowTable, columnCount: number): NumberCounts[] {
  const read = <T>(name: string, i: number) => table.getChild(`${name}_${i}`)?.get(0) as T | null;
  const count = (name: string, i: number) => read<number>(name, i) ?? 0;
  return Array.from({ length: columnCount }, (_, i) => ({
    filled: count('filled', i),
    placeholders: count('placeholders', i),
    placeholder: read<string>('placeholder', i),
    us: count('us', i),
    eu: count('eu', i),
    usDecimals: count('us_decimals', i),
    euDecimals: count('eu_decimals', i),
    commas: count('commas', i),
    dots: count('dots', i),
    decorated: count('decorated', i),
    currencies: count('currencies', i),
    digits: count('digits', i),
    example: read<string>('example', i),
  }));
}

/** The notation all columns agree on, as far as their values tell. `1,234` alone could be either. */
export function commonStyle(columns: readonly NumberCounts[]): NumberStyle | null {
  const only = (style: NumberStyle, other: NumberStyle) => columns.some((column) => {
    const numbers = column.filled - column.placeholders;
    return numbers > 0 && column[style] === numbers && column[other] < numbers;
  });
  const [isUs, isEu] = [only('us', 'eu'), only('eu', 'us')];
  return isUs === isEu ? null : isUs ? 'us' : 'eu';
}

/**
 * How the numbers of a column are written, or null if it holds something else.
 * @param style - The notation of the file, which decides where a column does not
 */
export function findNumberFormat(column: NumberCounts, style: NumberStyle | null): NumberFormat | null {
  const numbers = column.filled - column.placeholders;
  const [isUs, isEu] = [column.us === numbers, column.eu === numbers];
  // Amounts in several currencies are not one kind of number
  if (numbers === 0 || column.currencies > 1 || (!isUs && !isEu)) return null;

  let found: NumberStyle | null = isUs ? 'us' : 'eu';
  if (isUs && isEu && (column.commas > 0 || column.dots > 0)) {
    // 1,234 is a grouped number to most, while 1.234 can just as well be a fraction
    found = style ?? (column.commas > 0 ? 'us' : null);
  }
  if (!found) return null;
  const decimals = found === 'us' ? column.usDecimals : column.euDecimals;
  return {
    style: found,
    isWhole: decimals === 0 && column.digits <= 18,
    isFormatted: column.commas > 0 || column.decorated > 0 || (found === 'eu' && column.dots > 0),
    example: column.example ?? '',
    placeholder: column.placeholder === null ? null : { text: column.placeholder, count: column.placeholders },
  };
}

/** SQL that turns text in this format into a number, and a placeholder into NULL. */
export function numberSql(column: string, { style, isWhole }: Pick<NumberFormat, 'style' | 'isWhole'>): string {
  const kept = style === 'us' ? '[^0-9.-]' : '[^0-9,-]';
  const digits = `replace(regexp_replace(replace(${column}, '−', '-'), '${kept}', '', 'g'), ',', '.')`;
  const number = `if(contains(${column}, '('), -1, 1) * TRY_CAST(${digits} AS ${isWhole ? 'BIGINT' : 'DOUBLE'})`;
  // Some placeholders contain digits, like #DIV/0!
  return `if(${isPlaceholderSql(column)}, NULL, ${number})`;
}

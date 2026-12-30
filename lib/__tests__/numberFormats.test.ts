// @vitest-environment node
import type { Table } from 'apache-arrow';
import { beforeAll, describe, expect, it } from 'vitest';
import { openTestDatabase } from '../../test/duckdb';
import { commonStyle, findNumberFormat, numberCountsSql, numberSql, readNumberCounts, type NumberStyle } from '../numberFormats';
import { quoteLiteral } from '../sqlText';

let query: (sql: string) => Table;
beforeAll(async () => {
  ({ query } = await openTestDatabase());
});

const rows = (values: (string | null)[]) => `(VALUES ${values.map((value) => `(${value === null ? 'NULL' : quoteLiteral(value)})`).join(', ')}) AS t(v)`;
const countValues = (values: (string | null)[]) => readNumberCounts(query(numberCountsSql(['v'], rows(values))), 1)[0];

/** The values as numbers, or null if they are left as text */
function convert(values: (string | null)[], fileStyle: NumberStyle | null = null): { style: NumberStyle; numbers: (number | bigint | null)[] } | null {
  const counts = countValues(values);
  const format = findNumberFormat(counts, fileStyle ?? commonStyle([counts]));
  if (!format) return null;
  const converted = query(`SELECT ${numberSql('v', format)} AS n FROM ${rows(values)}`).getChild('n')!;
  return { style: format.style, numbers: [...converted].map((value) => value as number | bigint | null) };
}

describe('number formats', () => {
  it.each<[string, (string | null)[], NumberStyle, (number | bigint | null)[]]>([
    ['decimal commas', ['1.168,38', '3,5', '-12'], 'eu', [1168.38, 3.5, -12]],
    ['decimal commas with spaces between digits', ['1 234,56', '12\u00a0345,00', '7'], 'eu', [1234.56, 12345, 7]],
    ['grouped numbers', ['1,234.50', '12', '1,000,000'], 'us', [1234.5, 12, 1000000]],
    ['whole grouped numbers', ['1,234', '12,500', null], 'us', [BigInt(1234), BigInt(12500), null]],
    ['amounts of money', ['$1,234.50', '-$5.00', '$ 99', '$-3'], 'us', [1234.5, -5, 99, -3]],
    ['a sign after the amount', ['12,50 €', '1.200,00 €'], 'eu', [12.5, 1200]],
    ['negative numbers in parentheses', ['(5.00)', '($1,000.25)', '3'], 'us', [-5, -1000.25, 3]],
    ['placeholders', ['12.5', 'n/a', '-', '#DIV/0!', ' 7 ', ''], 'us', [12.5, null, null, null, 7, null]],
    ['digit groups with apostrophes', ["1'234.50", '12'], 'us', [1234.5, 12]],
  ])('reads %s', (_, values, style, numbers) => {
    expect(convert(values)).toEqual({ style, numbers });
  });

  // Each of these would change or lose data
  it.each<[string, (string | null)[]]>([
    ['numbers in two notations', ['1,234.50', '1.234,50']],
    ['codes with leading zeros', ['01234', '98765', 'n/a']],
    ['phone numbers', ['030 123 456', '040 987 654']],
    ['incomplete digit groups', ['1,23,456', '12']],
    ['amounts in several currencies', ['$5.00', '€7.00']],
    ['versions', ['1.2.3', '1.10.0']],
    ['dates', ['1.2.2025', '12.11.2025']],
    ['lists', ['1,2,3', '4,5']],
    ['ranges and units', ['10-20', '5 kg']],
    ['nothing but placeholders', ['n/a', '-', null]],
    // Either 1234 or a bit more than one
    ['dots that could be either', ['1.234', '5.678', 'n/a']],
  ])('leaves %s alone', (_, values) => {
    expect(convert(values)).toBeNull();
  });

  it('settles unclear columns by the rest of the file', () => {
    expect(commonStyle([countValues(['1,234']), countValues(['1,5'])])).toBe('eu');
    expect(commonStyle([countValues(['1,234']), countValues(['1.5', 'n/a'])])).toBe('us');
    expect(commonStyle([countValues(['1,5']), countValues(['$1.50'])])).toBeNull();
    expect(convert(['1.234', '5.678', 'n/a'], 'eu')?.numbers).toEqual([BigInt(1234), BigInt(5678), null]);
    expect(convert(['1,234', '5,678'], 'eu')?.numbers).toEqual([1.234, 5.678]);
  });
});

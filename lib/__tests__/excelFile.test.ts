// @vitest-environment node
import { readFileSync } from 'node:fs';
import { crc32 } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { cellFormats, columnLetters, findTable, parseRows, readWorkbook, trimArchive, withPlainSheetNames } from '../excelFile';

const sample = () => new Blob([readFileSync('test/samples/budget.xlsx')]);
const kinds = (columns: readonly ReadonlySet<string>[] | undefined) => columns?.map((column) => [...column].sort().join('+'));

describe('readWorkbook', () => {
  it('lists the visible sheets with content and finds the table in each', async () => {
    const sheets = await readWorkbook(sample());
    expect(sheets.map(({ name, lastRow }) => [name, lastRow])).toEqual([['Plan & Budget', 4], ['Actuals', 4], ['Report', 5]]);

    const [plan, actuals, report] = sheets.map(({ rows }) => findTable(rows));
    expect(plan).toMatchObject({ firstRow: 1, hasHeader: true, firstColumn: 0 });
    // `note` is empty in the first row, and `amount` has an n/a further down
    expect(kinds(actuals?.columns)).toEqual(['text', 'text', 'number+text', 'text']);
    // Below a title and an empty row
    expect(report).toMatchObject({ firstRow: 3, hasHeader: true });
    expect(kinds(report?.columns)).toEqual(['text', 'number']);
  });

  it('copes with bytes in front of the archive, and can remove them', async () => {
    const shifted = new Blob([new Uint8Array(1), sample()]);
    expect((await readWorkbook(shifted)).map(({ name }) => name)).toEqual(['Plan & Budget', 'Actuals', 'Report']);
    expect(Buffer.from(await (await trimArchive(shifted)).arrayBuffer()).equals(readFileSync('test/samples/budget.xlsx'))).toBe(true);
    const intact = sample();
    expect(await trimArchive(intact)).toBe(intact);
    // The archive with a renamed sheet starts at its first byte
    const renamed = await withPlainSheetNames(new File([shifted], 'budget.xlsx'));
    expect(await trimArchive(renamed)).toBe(renamed);
  });

  it('refuses files that only have the name of a workbook', async () => {
    await expect(readWorkbook(new Blob(['a,b\n1,2']))).rejects.toThrow('not an Excel workbook');
  });
});

describe('withPlainSheetNames', () => {
  it('renames the sheets DuckDB cannot find, and only those', async () => {
    const renamed = await withPlainSheetNames(new File([sample()], 'budget.xlsx'));
    // This reader ignores checksums, which others do not. The new file is the last in the archive.
    const bytes = Buffer.from(await renamed.arrayBuffer());
    const header = bytes.lastIndexOf('PK\x03\x04', undefined, 'latin1');
    const start = header + 30 + bytes.readUInt16LE(header + 26);
    expect(crc32(bytes.subarray(start, start + bytes.readUInt32LE(header + 18)))).toBe(bytes.readUInt32LE(header + 14));
    // DuckDB would read an old file of the same name instead
    const names = [...bytes.toString('latin1').matchAll(/PK\x03\x04[\s\S]{26}(xl\/workbook.xm.)/g)].map(([, name]) => name);
    expect(names).toEqual(['xl/workbook.xm_', 'xl/workbook.xml']);

    const [original, plain] = await Promise.all([readWorkbook(sample()), readWorkbook(renamed)]);
    expect(original.map(({ name, key }) => [name, key])).toEqual([['Plan & Budget', 'sheet_1'], ['Actuals', 'Actuals'], ['Report', 'Report']]);
    expect(plain.map(({ name }) => name)).toEqual(original.map(({ key }) => key));
    expect(plain.map(({ rows }) => rows)).toEqual(original.map(({ rows }) => rows));
  });

  it('leaves other workbooks as they are', async () => {
    const renamed = await withPlainSheetNames(new File([sample()], 'budget.xlsx'));
    expect(await withPlainSheetNames(renamed)).toBe(renamed);
  });
});

describe('findTable', () => {
  const rows = (...lines: (string | null)[][]) => lines.map((line, i) => ({
    number: i + 1,
    cells: new Map(line.flatMap((kind, column) => (kind ? [[column, kind as 'text']] : []))),
  }));

  it('starts at the row chosen by hand, and takes a first row of numbers for data', () => {
    const sheet = rows(['number', 'number'], ['number', 'number']);
    expect(findTable(sheet)).toMatchObject({ firstRow: 1, hasHeader: false });
    expect(findTable(sheet, { hasHeader: true })).toMatchObject({ firstRow: 1, hasHeader: true });
    expect(findTable(rows(['text', 'text'], ['text', 'number'], ['text', 'number']), { firstRow: 2 })).toMatchObject({ firstRow: 2, hasHeader: true });
    expect(findTable(rows(['text']), { firstRow: 5 })).toBeNull();
  });

  it('includes columns that begin further left or right than the header', () => {
    const table = findTable(rows([null, 'text', 'text', 'text'], ['number', 'text', 'text', 'text'], [null, 'text', null, null, 'date']));
    expect(table).toMatchObject({ firstColumn: 0 });
    expect(kinds(table?.columns)).toEqual(['number', 'text', 'text', 'text', 'date']);
  });
});

describe('parseRows', () => {
  it('reads kinds from types and formats, with or without references and prefixes', () => {
    const formats = cellFormats(`<styleSheet><numFmts count="2"><numFmt numFmtId="164" formatCode="[$-409]d\\-mmm\\-yy;@"/><numFmt numFmtId="165" formatCode="#,##0.00 &quot;days&quot;"/></numFmts>
      <cellStyleXfs><xf numFmtId="14"/></cellStyleXfs><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="22"/><xf numFmtId="20"/><xf numFmtId="46"/><xf numFmtId="164"/><xf numFmtId="165"/></cellXfs></styleSheet>`);
    expect(formats).toEqual(['number', 'date', 'timestamp', 'time', 'duration', 'date', 'number']);

    const [first, second, third] = parseRows(`<sheetData><row r="2"><c r="B2" t="s"><v>0</v></c><c r="D2" s="1"><v>45000</v></c><c r="E2" s="1"/><c r="F2" t="b"><v>1</v></c></row>
      <x:row><x:c s="6"><x:v>1</x:v></x:c><x:c t="inlineStr"><x:is><x:t>a</x:t></x:is></x:c></x:row>
      <row r="9"><c r="A9"><f>B1</f></c><c r="B9" t="str"><f>C1</f><v>text</v></c></row><row r="10"><c r="A10"`, formats);
    expect([first.number, [...first.cells]]).toEqual([2, [[1, 'text'], [3, 'date'], [5, 'boolean']]]);
    expect([second.number, [...second.cells]]).toEqual([3, [[0, 'number'], [1, 'text']]]);
    expect([third.number, [...third.cells]]).toEqual([9, [[1, 'text']]]);
  });

  it('names columns like Excel does', () => {
    expect([0, 25, 26, 701, 702].map(columnLetters)).toEqual(['A', 'Z', 'AA', 'ZZ', 'AAA']);
  });
});

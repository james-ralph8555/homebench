// @vitest-environment node
import type { Table } from 'apache-arrow';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { openTestDatabase, type TestDatabase } from '../../test/duckdb';
import { toTextRows } from '../arrowValues';
import { planImport, type ReadOptions } from '../importPlan';

let database: TestDatabase;
vi.mock('../durableOperations', () => ({ executeReadQuery: async (sql: string): Promise<Table> => database.query(sql) }));

beforeAll(async () => {
  database = await openTestDatabase();
});

let files = 0;
async function read(content: string, options?: ReadOptions) {
  const name = `file${files++}.csv`;
  database.db.registerFileText(name, content);
  const { query, notes } = await planImport(name, new File([content], name), options);
  const types = Object.fromEntries(database.query(`DESCRIBE ${query}`).toArray().map((row) => [row.column_name, row.column_type]));
  return { rows: toTextRows(database.query(query)), types, notes, query };
}

describe('planImport for CSV', () => {
  it('leaves files alone that DuckDB reads right', async () => {
    const { types, notes, query } = await read('id,name,price,day\n1,a,1.5,2025-01-02\n2,"b, c",2.25,2025-01-03\n');
    expect(types).toEqual({ id: 'BIGINT', name: 'VARCHAR', price: 'DOUBLE', day: 'DATE' });
    expect(notes).toEqual([]);
    expect(query).not.toContain('REPLACE');
  });

  it('reads a European file, including numbers whose dots look like decimal points', async () => {
    const { rows, types, notes } = await read('Umsatz;Menge;Faktor;Ort\n1.168,38;1.234;12.5;Köln\n3,50;12.500;3.75;Bonn\n7;999;100;"1,5 km"\n');
    // `Faktor` has decimal points whatever the rest of the file does
    expect(types).toEqual({ Umsatz: 'DOUBLE', Menge: 'BIGINT', Faktor: 'DOUBLE', Ort: 'VARCHAR' });
    expect(rows).toEqual([
      { Umsatz: '1168.38', Menge: '1234', Faktor: '12.5', Ort: 'Köln' },
      { Umsatz: '3.5', Menge: '12500', Faktor: '3.75', Ort: 'Bonn' },
      { Umsatz: '7', Menge: '999', Faktor: '100', Ort: '1,5 km' },
    ]);
    expect(notes).toEqual(['Umsatz and Menge read as numbers, such as 1.168,38']);
  });

  it('reads amounts of money and says what it left empty', async () => {
    const { rows, notes } = await read('item,price,stock\nA,"$1,234.50",12\nB,$5.00,n/a\nC,(2.00),7\n');
    expect(rows.map(({ price, stock }) => [price, stock])).toEqual([['1234.5', '12'], ['5', null], ['-2', '7']]);
    expect(notes).toEqual(['price read as a number, such as $1,234.50', '“n/a” in stock left empty (1 value)']);
  });

  it('looks at every value before it converts a column', async () => {
    const lines = Array.from({ length: 5000 }, (_, i) => `${i},"1,${100 + (i % 900)}"`);
    expect((await read(['id,code', ...lines].join('\n'))).types).toEqual({ id: 'BIGINT', code: 'BIGINT' });
    expect((await read(['id,code', ...lines, '5000,see note'].join('\n'))).types).toEqual({ id: 'BIGINT', code: 'VARCHAR' });
  });

  it('follows what was chosen by hand', async () => {
    expect((await read('1|2\n3|4\n', { hasHeader: false, delimiter: '|' })).rows).toEqual([{ column0: '1', column1: '2' }, { column0: '3', column1: '4' }]);
    expect((await read('Report\n\na,b\n1,2\n', { skip: 2 })).rows).toEqual([{ a: '1', b: '2' }]);
    expect((await read('Menge\n1.234\n5.678\n', { numbers: 'eu' })).rows).toEqual([{ Menge: '1234' }, { Menge: '5678' }]);
    expect((await read('Umsatz;x\n1,5;1\n', { numbers: 'us' })).types).toEqual({ Umsatz: 'VARCHAR', x: 'BIGINT' });
  });

  it('can detect types from all rows of a file whose start misleads', async () => {
    const content = ['id,note', ...Array.from({ length: 30_000 }, (_, i) => `${i},${i}`), '30000,done'].join('\n');
    const late = await read(content, { isFullyScanned: true });
    expect(late.types).toEqual({ id: 'BIGINT', note: 'VARCHAR' });
    expect(late.rows).toHaveLength(30_001);
  });
});

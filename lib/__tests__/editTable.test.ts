// @vitest-environment node
import type { Table } from 'apache-arrow';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { openTestDatabase } from '../../test/duckdb';
import { toTextRows } from '../arrowValues';
import { convertColumn, describeLoss } from '../columnConversion';
import { addCharts } from '../dashboardStore';
import { editTable, findDependentViews, type ColumnEdit } from '../editTable';
import { db } from '../queryStore';
import type { CatalogTable } from '../schemaCatalog';
import type { ChartConfig } from '../chartQuery';

let query: (sql: string) => Table;
vi.mock('../durableOperations', () => ({
  executeReadQuery: async (sql: string) => query(sql),
  executeScript: async (statements: string[]) => {
    try {
      statements.forEach((sql) => query(sql));
    } catch (error) {
      query('ROLLBACK');
      throw error;
    }
  },
}));

beforeEach(async () => {
  ({ query } = await openTestDatabase());
  await db.savedCharts.clear();
});

const table = (name: string): CatalogTable => ({
  name, kind: 'table', comment: null, rowCount: null,
  columns: query(`SELECT column_name AS name, data_type AS type FROM duckdb_columns() WHERE table_name = '${name}' ORDER BY column_index`).toArray().map(({ name: column, type }) => ({ name: column, type })),
});
/** An edit that changes these columns and keeps the others */
const columnEdits = (name: string, changes: Record<string, Partial<ColumnEdit>>): ColumnEdit[] =>
  table(name).columns.map((column) => ({ ...column, newName: column.name, newType: column.type, isRemoved: false, ...changes[column.name] }));

describe('editTable', () => {
  it('renames, converts and removes columns at once, even when names are swapped', async () => {
    query(`CREATE TABLE sales AS SELECT 1 AS a, '1.234,5' AS b, 'x' AS c, 'y' AS "d e"`);
    query("COMMENT ON TABLE sales IS 'Imported from sales.csv'");
    await editTable(table('sales'), {
      newName: 'Sales "2025"',
      columns: columnEdits('sales', { a: { newName: 'b' }, b: { newName: 'a', newType: 'DOUBLE' }, c: { isRemoved: true }, 'd e': { newName: 'note' } }),
    });
    expect(toTextRows(query('FROM "Sales ""2025"""'))).toEqual([{ b: '1', a: '1234.5', note: 'y' }]);
    // By which importing the file again finds it
    expect(query("SELECT comment FROM duckdb_tables()").toArray()[0].comment).toBe('Imported from sales.csv');
  });

  it('changes nothing when one of the changes is not possible', async () => {
    query('CREATE TABLE t AS SELECT 1 AS a, 2 AS b');
    await expect(editTable(table('t'), { newName: 'u', columns: columnEdits('t', { a: { newName: 'c' }, b: { newName: 'c' } }) })).rejects.toThrow();
    expect(table('t').columns.map(({ name }) => name)).toEqual(['a', 'b']);
  });

  it('takes the charts of the table along, and no others', async () => {
    query('CREATE TABLE sales AS SELECT 1 AS revenue, 2 AS region');
    const config = { type: 'bar', x: 'region', y: 'revenue' } as ChartConfig;
    await addCharts([
      { source: { kind: 'table', name: 'sales' }, config, width: 6 },
      { source: { kind: 'table', name: 'other' }, config, width: 6 },
      { source: { kind: 'query', sql: 'FROM sales' }, config, width: 6 },
    ]);
    await editTable(table('sales'), { newName: 'turnover', columns: columnEdits('sales', { region: { newName: 'area' } }) });
    const charts = await db.savedCharts.orderBy('position').toArray();
    expect(charts.map(({ source, config: { x, y } }) => [source.kind === 'table' ? source.name : source.sql, x, y])).toEqual([
      ['turnover', 'area', 'revenue'], ['other', 'region', 'revenue'], ['FROM sales', 'region', 'revenue'],
    ]);
  });

  it('finds the views that read a table', async () => {
    query('CREATE TABLE sales AS SELECT 1 AS a');
    query('CREATE TABLE sales_2 AS SELECT 1 AS a');
    query('CREATE VIEW totals AS SELECT sum(a) FROM sales');
    query('CREATE VIEW sales_view AS SELECT * FROM sales_2');
    expect(await findDependentViews('sales')).toEqual(['totals']);
  });
});

describe('convertColumn', () => {
  const convert = async (values: string[], type: string) => {
    query(`CREATE OR REPLACE TABLE v AS SELECT unnest([${values.map((value) => `'${value}'`).join(', ')}]) AS v`);
    const conversion = await convertColumn('v', { name: 'v', type: 'VARCHAR' }, type);
    return { values: toTextRows(query(`SELECT ${conversion.sql} AS v FROM v`)).map(({ v }) => v), loss: describeLoss(conversion) };
  };

  it.each<[string[], string, (string | null)[]]>([
    [['12/31/2025', '1/2/2025'], 'DATE', ['2025-12-31', '2025-01-02']],
    [['31/12/2025', '1/2/2025'], 'DATE', ['2025-12-31', '2025-02-01']],
    [['31.12.25', '01.02.24'], 'DATE', ['2025-12-31', '2024-02-01']],
    [['2025-12-31', '2025-01-02'], 'DATE', ['2025-12-31', '2025-01-02']],
    [['Dec 31, 2025', 'Jan 2, 2025'], 'DATE', ['2025-12-31', '2025-01-02']],
    [['12/31/2025 14:05', '1/2/2025 08:00'], 'TIMESTAMP', ['2025-12-31 14:05:00', '2025-01-02 08:00:00']],
    [['$1,234.50', '7'], 'DECIMAL(18,2)', ['1234.50', '7.00']],
    [['yes', 'No'], 'BOOLEAN', ['true', 'false']],
  ])('reads %j as %s', async (values, type, expected) => {
    expect(await convert(values, type)).toEqual({ values: expected, loss: null });
  });

  it('lets a late row settle whether the day or the month comes first', async () => {
    query("CREATE TABLE late AS SELECT CASE WHEN i < 5000 THEN '05/0' || (1 + i % 9) || '/2025' ELSE '31/12/2025' END AS v FROM range(5001) t(i)");
    const conversion = await convertColumn('late', { name: 'v', type: 'VARCHAR' }, 'DATE');
    expect(describeLoss(conversion)).toBeNull();
    expect(toTextRows(query(`SELECT max(${conversion.sql}) AS last, min(${conversion.sql}) AS first FROM late`))).toEqual([{ last: '2025-12-31', first: '2025-01-05' }]);
  });

  it('says what does not fit', async () => {
    expect(await convert(['31.12.2025', 'soon', 'later'], 'DATE')).toEqual({ values: ['2025-12-31', null, null], loss: '2 values do not fit, such as “later”, and become empty' });
    query('CREATE TABLE n AS SELECT unnest([1.5, 2, 3e30])::DOUBLE AS n');
    expect(describeLoss(await convertColumn('n', { name: 'n', type: 'DOUBLE' }, 'BIGINT'))).toBe('1 value does not fit, such as “3e+30”, and becomes empty; 1 value is rounded');
  });
});

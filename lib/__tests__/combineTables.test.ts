// @vitest-environment node
import type { Table } from 'apache-arrow';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { openTestDatabase } from '../../test/duckdb';
import { combineSql, commonName, findCombination, type Combination } from '../combineTables';
import type { CatalogTable } from '../schemaCatalog';

vi.mock('../durableOperations', () => ({ executeScript: async () => {}, executeReadQuery: async (sql: string) => query(sql), executeDurableWrite: async () => {} }));
vi.mock('../duckdbManager', () => ({ DuckDBManager: {} }));

let query: (sql: string) => Table;
beforeEach(async () => {
  ({ query } = await openTestDatabase());
});

const rows = (sql: string): any[][] => query(sql).toArray().map((row) => Object.values(row.toJSON()));
const create = (name: string, select: string, source: string | null = `${name}.csv`) => {
  query(`CREATE TABLE "${name}" AS ${select}`);
  if (source) query(`COMMENT ON TABLE "${name}" IS 'Imported from ${source}'`);
};
const catalog = (): CatalogTable[] => rows('SELECT table_name, comment FROM duckdb_tables() ORDER BY table_name').map(([name, comment]) => ({
  name, comment, kind: 'table', rowCount: null,
  columns: rows(`SELECT column_name, data_type FROM duckdb_columns() WHERE table_name = '${name}' ORDER BY column_index`).map(([column, type]) => ({ name: column, type })),
}));
const summary = (combination: Combination | null) => combination && [combination.parts.map(({ name }) => name), combination.target?.name ?? null, combination.name];
const combine = (combination: Combination, name = combination.name) => combineSql(combination, name).forEach(query);

describe('combining tables', () => {
  it('puts files with the same columns together, also when later ones have more', async () => {
    create('orders_2025_01', "SELECT 1 AS id, 10 AS amount, 'web' AS channel");
    create('orders_2025_02', "SELECT 2 AS id, 2.5::DOUBLE AS amount, 'app' AS channel, 5 AS discount");
    create('customers', "SELECT 1 AS id, 'Ann' AS name");
    const found = (await findCombination(['orders_2025_01', 'orders_2025_02', 'customers'], catalog()))!;
    expect(summary(found)).toEqual([['orders_2025_01', 'orders_2025_02'], null, 'orders_2025']);

    combine(found);
    expect(rows('SELECT id, amount, discount, source_file FROM orders_2025 ORDER BY id')).toEqual([[1, 10, null, 'orders_2025_01.csv'], [2, 2.5, 5, 'orders_2025_02.csv']]);
    expect(catalog().map(({ name }) => name)).toEqual(['customers', 'orders_2025']);
    expect(catalog()[1].columns.map(({ name }) => name)).toEqual(['id', 'amount', 'channel', 'discount', 'source_file']);
  });

  it('adds a later file to the combined table, and replaces its rows when it comes again', async () => {
    create('sales_jan', 'SELECT 1 AS id, 10 AS amount');
    create('sales_feb', 'SELECT 2 AS id, 20 AS amount');
    combine((await findCombination(['sales_jan', 'sales_feb'], catalog()))!);

    create('sales_mar', 'SELECT 3 AS id, 0.5::DOUBLE AS amount');
    const later = (await findCombination(['sales_mar'], catalog()))!;
    expect(summary(later)).toEqual([['sales_mar'], 'sales', 'sales']);
    // Right after combining, the new table is in the list of imports as well
    expect(summary(await findCombination(['sales', 'sales_mar'], catalog()))).toEqual(summary(later));
    combine(later);
    create('sales_feb', 'SELECT 2 AS id, 25 AS amount');
    combine((await findCombination(['sales_feb'], catalog()))!);
    expect(rows('SELECT id, amount FROM sales ORDER BY id')).toEqual([[1, 10], [2, 25], [3, 0.5]]);
  });

  it('lets a column without values fit any type, in the file and in the table', async () => {
    create('t_1', "SELECT 1 AS id, 'a' AS name, NULL::VARCHAR AS paid_on, 5 AS discount");
    create('t_2', "SELECT 2 AS id, 'b' AS name, DATE '2025-01-02' AS paid_on, NULL::VARCHAR AS discount");
    combine((await findCombination(['t_1', 't_2'], catalog()))!, 't');
    expect(rows('SELECT column_name, column_type FROM (DESCRIBE t)')).toEqual([['id', 'INTEGER'], ['name', 'VARCHAR'], ['paid_on', 'DATE'], ['discount', 'INTEGER'], ['source_file', 'VARCHAR']]);
    create('t_3', "SELECT 3 AS id, NULL::VARCHAR AS name, NULL::VARCHAR AS paid_on, 'none' AS discount");
    // Here the text is real
    expect(await findCombination(['t_3'], catalog())).toBeNull();
  });

  it('suggests nothing for tables that only look alike', async () => {
    create('a', "SELECT 1 AS id, 'x' AS name");
    create('b', "SELECT 1 AS id, 2 AS name");
    create('c', "SELECT 1 AS id, 'x' AS name, 1 AS p, 2 AS q, 3 AS r");
    create('d', 'SELECT 1 AS id');
    create('made_with_sql', "SELECT 1 AS id, 'x' AS name", null);
    expect(await findCombination(['a', 'b', 'c', 'd'], catalog())).toBeNull();
    expect(await findCombination([], catalog())).toBeNull();
  });

  it('names the result after what the names share', () => {
    expect(commonName(['orders_2025_01', 'orders_2025_02'])).toBe('orders_2025');
    expect(commonName(['Sales_north', 'sales_south'])).toBe('Sales');
    expect(commonName(['north', 'south'])).toBe('combined');
  });
});

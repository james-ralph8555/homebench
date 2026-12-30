// @vitest-environment node
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { openTestDatabase, type TestDatabase } from '../../test/duckdb';
import { dataFormat } from '../dataFormats';
import {
  addressSource,
  importComment,
  importFile,
  importSampleData,
  chooseTable,
  remoteFileName,
  tableNameFor,
  toDirectUrl,
  toTableName,
  withDataFile,
} from '../dataImport';

let database: TestDatabase;
/** Files DuckDB could read at the moment */
const registered = new Map<string, File>();

// The app reaches DuckDB through a browser worker; here it runs in-process
vi.mock('../duckdbManager', () => ({
  DuckDBManager: {
    getInstance: () => ({
      executeQuery: async (sql: string) => {
        const [, alias] = /^ATTACH .* AS (import_\w+)/.exec(sql) ?? [];
        return alias ? attachWarehouse(alias) : database.query(sql);
      },
      registerFile: async (name: string, file: File) => {
        registered.set(name, file);
        database.db.registerFileBuffer(name, new Uint8Array(await file.arrayBuffer()));
      },
      dropFile: async (name: string) => { registered.delete(name); },
    }),
  },
}));
vi.mock('../durableOperations', async () => {
  const { affectedRows } = await vi.importActual<typeof import('../scriptRunner')>('../scriptRunner');
  return {
    executeReadQuery: async (sql: string) => database.query(sql),
    executeDurableWrite: async (sql: string) => {
      try {
        return { success: true, rowsAffected: affectedRows(database.query(sql)) };
      } catch (error) {
        return { success: false, error };
      }
    },
  };
});

/** Stands in for a DuckDB file, which cannot be written completely from here. */
function attachWarehouse(alias: string) {
  for (const sql of [
    `ATTACH ':memory:' AS ${alias}`,
    `CREATE SCHEMA ${alias}.sales`,
    `CREATE TABLE ${alias}.sales_orders AS SELECT 'main' AS origin`,
    `CREATE TABLE ${alias}.sales.orders AS SELECT 'sales' AS origin`,
    `CREATE TABLE ${alias}.items AS SELECT range AS id FROM range(10)`,
    `USE ${alias}`,
    'CREATE VIEW big_items AS SELECT * FROM items WHERE id > 5',
    'USE memory',
    ...changeWarehouse(alias),
  ]) database.query(sql);
}
let changeWarehouse = (_alias: string): string[] => [];

const rowsOf = (sql: string) => database.query(sql).toArray().map((row) => row.toJSON());

beforeAll(async () => {
  database = await openTestDatabase();
});

describe('withDataFile', () => {
  const csv = (name: string) => new File(['a\n1\n'], name);

  it('keeps files apart whose names start alike', async () => {
    await withDataFile(csv('sales.csv.gz'), () =>
      withDataFile(csv('sales.csv'), async (name) => {
        // DuckDB-WASM reads every registered file whose name starts with the requested one
        const read = [...registered].filter(([key]) => key.startsWith(name)).map(([, file]) => file.name);
        expect(read).toEqual(['sales.csv']);
        expect(dataFormat(name)).toBe('csv');
      })
    );
  });

  it('does not let a file name act as a pattern', async () => {
    await withDataFile(csv('q1 [final]*?.csv'), async (name) => expect(name).not.toMatch(/[*?[\]]/));
  });

  it('releases the file and names it properly when reading fails', async () => {
    const reading = withDataFile(csv('sales.csv'), async (name) => {
      throw new Error(`Error when sniffing file "${name}"`);
    });
    await expect(reading).rejects.toThrow('Error when sniffing file "sales.csv"');
    expect(registered.size).toBe(0);
  });

  it('rejects files that cannot be data', async () => {
    await expect(withDataFile(new File([], 'empty.csv'), async () => {})).rejects.toThrow('empty');
    await expect(withDataFile(csv('notes.pdf'), async () => {})).rejects.toThrow('not supported');
  });
});

describe('table names', () => {
  it('derives readable names from file and sheet names', () => {
    expect(toTableName('Plan & Budget v1.2')).toBe('Plan_Budget_v1_2');
    expect(tableNameFor('sales data (1).csv')).toBe('sales_data_1');
    expect(tableNameFor('Año-2024.parquet')).toBe('Año_2024');
    expect(tableNameFor('events.json.gz')).toBe('events');
    expect(tableNameFor('v1.2.csv')).toBe('v1_2');
    expect(tableNameFor('---.csv')).toBe('data');
  });

  it('replaces an earlier import of the same file but no other table', () => {
    const existing = [
      { name: 'Sales', comment: importComment('sales.csv') },
      { name: 'report', comment: null }, // made with SQL
      { name: 'report_2', comment: importComment('other/report.csv') },
    ];
    expect(chooseTable('sales', 'sales.csv', existing)).toEqual({ name: 'Sales', replaced: true });
    expect(chooseTable('sales', 'https://example.com/sales.csv', existing)).toEqual({ name: 'sales_2', replaced: false });
    expect(chooseTable('report', 'report.csv', existing)).toEqual({ name: 'report_3', replaced: false });
    expect(chooseTable('new', 'new.csv', existing)).toEqual({ name: 'new', replaced: false });
  });
});

describe('importing', () => {
  const csv = (name: string, rows: number) => new File([['id', ...Array.from({ length: rows }, (_, i) => i)].join('\n')], name);
  const importedNames = async (file: File, source?: string) => (await importFile(file, source)).map(({ name, replaced }) => `${name}${replaced ? ' (replaced)' : ''}`);

  beforeEach(() => {
    for (const { name } of rowsOf('SELECT table_name AS name FROM duckdb_tables()')) database.query(`DROP TABLE "${name}"`);
  });

  it('updates the table when the same file is imported again', async () => {
    expect(await importedNames(csv('sales.csv', 3))).toEqual(['sales']);
    database.query('ALTER TABLE sales ADD COLUMN note VARCHAR');
    expect(await importedNames(csv('sales.csv', 5))).toEqual(['sales (replaced)']);
    expect(rowsOf('SELECT count(*)::INT AS n FROM sales')).toEqual([{ n: 5 }]);
  });

  it('keeps tables that were made or renamed with SQL', async () => {
    await importFile(csv('sales.csv', 3));
    database.query('CREATE OR REPLACE TABLE sales AS SELECT 42 AS answer');
    expect(await importedNames(csv('sales.csv', 3))).toEqual(['sales_2']);
    database.query('ALTER TABLE sales_2 RENAME TO mine');
    expect(await importedNames(csv('sales.csv', 3))).toEqual(['sales_2']);
    expect(rowsOf('SELECT answer FROM sales')).toEqual([{ answer: 42 }]);
    expect(rowsOf('SELECT count(*)::INT AS n FROM mine')).toEqual([{ n: 3 }]);
  });

  it('chooses another name when the first is taken in the meantime', async () => {
    const { query } = database;
    // Another tab creates the table between looking for a free name and using it
    const spy = vi.spyOn(database, 'query').mockImplementation((sql) => {
      if (sql.startsWith('CREATE TABLE "sample_sales" ')) query('CREATE TABLE sample_sales AS SELECT 42 AS answer');
      return query(sql);
    });
    const [table] = await importSampleData();
    spy.mockRestore();
    expect(table).toMatchObject({ name: 'sample_sales_2', rowCount: 5000 });
    expect(rowsOf('SELECT answer FROM sample_sales')).toEqual([{ answer: 42 }]);
  });

  it('warns about values that do not fit the chosen type', async () => {
    const file = new File(['code,n\n1,1\nx2,2\n,3\n'], 'codes.csv');
    const [table] = await importFile(file, 'codes.csv', { columns: [{ source: 'code', name: 'code', type: 'INTEGER' }, { source: 'n', name: 'n', type: null }] });
    expect(table.warnings).toEqual(['1 value of "code" could not be read as INTEGER and became NULL']);
    expect(rowsOf('SELECT code FROM codes ORDER BY n')).toEqual([{ code: 1 }, { code: null }, { code: null }]);
  });

  it('imports again with other names and columns, without leaving the first table behind', async () => {
    const file = new File(['id,Order "Total",note\n1,5.5,x\n'], 'orders.csv');
    expect(await importedNames(file)).toEqual(['orders']);
    database.query('CREATE TABLE totals AS SELECT 42 AS answer');
    const [table] = await importFile(file, 'orders.csv', {
      columns: [{ source: 'Order "Total"', name: 'total', type: 'DECIMAL(18,2)' }, { source: 'id', name: 'id', type: null }],
      tableName: 'totals',
      replaces: 'orders',
    });
    // The name was taken by something else, which stays
    expect(table).toMatchObject({ name: 'totals_2', rowCount: 1 });
    expect(rowsOf('SELECT table_name AS name FROM duckdb_tables() ORDER BY name')).toEqual([{ name: 'totals' }, { name: 'totals_2' }]);
    expect(rowsOf('DESCRIBE totals_2').map(({ column_name, column_type }) => [column_name, column_type])).toEqual([['total', 'DECIMAL(18,2)'], ['id', 'BIGINT']]);
  });

  it('reads files whose first rows suggest the wrong type', async () => {
    const lines = ['id,note', ...Array.from({ length: 30_000 }, (_, i) => `${i},${i}`), '30000,done'];
    const [table] = await importFile(new File([lines.join('\n')], 'late.csv'));
    expect(table).toMatchObject({ name: 'late', rowCount: 30_001 });
    expect(rowsOf("SELECT note FROM late WHERE id = 30000")).toEqual([{ note: 'done' }]);
  });

  describe('a DuckDB database', () => {
    const file = new File(['DUCK'], 'warehouse.duckdb');
    const views = () => rowsOf('SELECT view_name AS name, comment FROM duckdb_views() WHERE NOT internal');

    beforeEach(() => {
      changeWarehouse = () => [];
      database.query('DROP VIEW IF EXISTS big_items');
    });

    it('keeps tables of different schemas apart, also when it is imported again', async () => {
      expect(await importedNames(file)).toEqual(['sales_orders', 'sales_orders_2', 'items']);
      expect(await importedNames(file)).toEqual(['sales_orders (replaced)', 'sales_orders_2 (replaced)', 'items (replaced)']);
      expect(rowsOf('FROM sales_orders UNION ALL FROM sales_orders_2')).toEqual([{ origin: 'main' }, { origin: 'sales' }]);
    });

    it('copies and updates views', async () => {
      changeWarehouse = (alias) => [`DROP TABLE ${alias}.sales.orders`];
      expect((await importFile(file))[0].warnings).toEqual([]);
      expect(rowsOf('SELECT count(*)::INT AS n FROM big_items')).toEqual([{ n: 4 }]);
      expect((await importFile(file))[0].warnings).toEqual([]);
      expect(views()).toEqual([{ name: 'big_items', comment: 'Imported from warehouse.duckdb (main.big_items)' }]);
    });

    it('leaves out views that could read something else here', async () => {
      // sales.orders is renamed, for the main schema has a table of the name it would get
      expect((await importFile(file))[0].warnings).toEqual(['Views not copied: big_items']);
      expect(views()).toEqual([]);
    });
  });
});

describe('file formats', () => {
  it('goes by the extension, also of compressed files', () => {
    expect(dataFormat('A.CSV')).toBe('csv');
    expect(dataFormat('a.tsv.gz')).toBe('csv');
    expect(dataFormat('a.ndjson')).toBe('json');
    expect(dataFormat('warehouse.duckdb')).toBe('duckdb');
    expect(dataFormat('notes.pdf')).toBeNull();
    expect(dataFormat('constructor')).toBeNull();
    expect(dataFormat('README')).toBeNull();
  });
});

describe('remote files', () => {
  it('accepts addresses without a scheme and rejects anything but the web', () => {
    expect(toDirectUrl('example.com/a.csv').href).toBe('https://example.com/a.csv');
    expect(() => toDirectUrl('file:///etc/passwd')).toThrow('Only http and https');
    expect(() => toDirectUrl('not a url')).toThrow('not a valid address');
  });

  it('downloads the file behind a GitHub page', () => {
    expect(toDirectUrl('https://github.com/user/repo/blob/main/data/a%20b.csv').href)
      .toBe('https://raw.githubusercontent.com/user/repo/main/data/a%20b.csv');
    expect(toDirectUrl('https://github.com/user/repo').href).toBe('https://github.com/user/repo');
  });

  it('recognizes the format of addresses without an extension', () => {
    const url = new URL('https://api.example.com/v1/export?format=x');
    expect(remoteFileName(new URL('https://example.com/data/a%20b.csv?token=1'), 'text/plain', 'x')).toBe('a b.csv');
    expect(remoteFileName(url, 'application/octet-stream', 'PAR1\u0015')).toBe('export.parquet');
    expect(remoteFileName(url, 'text/plain', '\n [{"a": 1}]')).toBe('export.json');
    expect(remoteFileName(url, 'text/csv', 'a,b\n1,2')).toBe('export.csv');
    expect(() => remoteFileName(url, 'text/html; charset=utf-8', '<!doctype html>')).toThrow('web page');
    // A login page in place of the file
    expect(() => remoteFileName(new URL('https://example.com/a.csv'), 'text/html', '\n<!-- hi --><html>')).toThrow('web page');
    expect(() => remoteFileName(new URL('https://example.com/a.csv'), 'text/csv', '<!DOCTYPE html>')).toThrow('web page');
  });

  it('tells addresses apart without keeping secrets in them', () => {
    const [first, second] = ['a', 'b'].map((token) => addressSource(`https://example.com/data.csv?key=${token}-secret`));
    expect(first).toMatch(/^https:\/\/example\.com\/data\.csv\?…[0-9a-f]+$/);
    expect(first).not.toBe(second);
    expect(addressSource('https://example.com/data.csv')).toBe('https://example.com/data.csv');
  });
});

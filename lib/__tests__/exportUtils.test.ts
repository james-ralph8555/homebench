// @vitest-environment node
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { openTestDatabase, type TestDatabase } from '../../test/duckdb';
import { exportQueryAsFile, suggestFileName } from '../exportUtils';

let database: TestDatabase;
const directory = mkdtempSync(join(tmpdir(), 'homebench-export-'));
const saved = new Map<string, Blob>();
const released: string[] = [];

// The app reaches DuckDB through a browser worker, which writes files in memory.
// Here it runs in-process and writes them to the disk.
vi.mock('../duckdbManager', () => ({
  DuckDBManager: {
    getInstance: () => ({
      executeQuery: async (sql: string) => database.query(sql.replace("TO 'export_", `TO '${directory}/export_`)),
      readFile: async (name: string) => new Blob([readFileSync(join(directory, name))]),
      dropFile: async (name: string) => { released.push(name); },
    }),
  },
}));
vi.mock('../saveFile', () => ({ saveBlob: (blob: Blob, fileName: string) => saved.set(fileName, blob) }));

beforeAll(async () => {
  database = await openTestDatabase();
  database.query("CREATE TABLE t AS SELECT * FROM (VALUES (1, 'a'), (2, 'b')) v(id, name)");
});
afterAll(() => rmSync(directory, { recursive: true }));
beforeEach(() => {
  saved.clear();
  released.length = 0;
});

describe('suggestFileName', () => {
  it('names the file after the table, if there is one', () => {
    expect(suggestFileName('SELECT * FROM "MyTable" WHERE id=1', 'CSV')).toMatch(/^MyTable_.*\.csv$/);
    expect(suggestFileName('FROM "my ""big""/table"', 'XLSX')).toMatch(/^my _big__table_\d.*\.xlsx$/);
    expect(suggestFileName('SELECT 1', 'JSON')).toMatch(/^query_result_.*\.json$/);
  });
});

describe('exportQueryAsFile', () => {
  const exported = async (query: string, format: 'CSV' | 'JSON') => {
    await exportQueryAsFile(query, 'out', format);
    return (await saved.get('out')!.text()).trim();
  };

  it('exports queries that end in a comment, mention writes or describe a table', async () => {
    expect(await exported("SELECT id, 'update t' AS action FROM t ORDER BY id -- why", 'CSV')).toBe('id,action\n1,update t\n2,update t');
    expect(await exported('SUMMARIZE t;', 'CSV')).toMatch(/^column_name,column_type,/);
  });

  it('keeps both of two columns with the same name', async () => {
    expect(JSON.parse(await exported('SELECT 1 AS id, 2 AS id', 'JSON'))).toEqual([{ id: 1, id_1: 2 }]);
  });

  it('writes Parquet files DuckDB can read', async () => {
    await exportQueryAsFile('SELECT * FROM t', 'out', 'PARQUET');
    database.db.registerFileBuffer('copy.parquet', new Uint8Array(await saved.get('out')!.arrayBuffer()));
    expect(database.query("SELECT sum(id)::INTEGER AS total FROM 'copy.parquet'").toArray()[0].total).toBe(3);
  });

  it('refuses statements that change data, and releases the file of a query that fails', async () => {
    await expect(exportQueryAsFile('CREATE TABLE u(a int);', 'out', 'CSV')).rejects.toThrow('Cannot export results of CREATE');
    expect(released).toEqual([]);
    await expect(exportQueryAsFile('SELECT missing FROM t', 'out', 'CSV')).rejects.toThrow('missing');
    expect(released).toHaveLength(1);
    expect(saved.size).toBe(0);
  });
});

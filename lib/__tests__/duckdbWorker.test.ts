// @vitest-environment node
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import * as duckdb from '@duckdb/duckdb-wasm';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

const { resolve } = createRequire(import.meta.url);
const workerScript = readFileSync(resolve('@duckdb/duckdb-wasm/dist/duckdb-browser-eh.worker.js'), 'utf8');
const wasm = readFileSync(resolve('@duckdb/duckdb-wasm/dist/duckdb-eh.wasm'));

/** A file of an origin private file system that only exists in memory */
class FakeFile {
  bytes = new Uint8Array(0);
  getSize = () => this.bytes.length;
  flush = () => {};
  close = () => {};
  truncate = (size: number) => {
    const resized = new Uint8Array(size);
    resized.set(this.bytes.subarray(0, size));
    this.bytes = resized;
  };
  read = (target: Uint8Array, { at = 0 } = {}) => {
    const source = this.bytes.subarray(at, at + target.length);
    target.set(source);
    return source.length;
  };
  write = (source: Uint8Array, { at = 0 } = {}) => {
    if (at + source.length > this.bytes.length) this.truncate(at + source.length);
    this.bytes.set(source, at);
    return source.length;
  };
}

const files = new Map<string, FakeFile>();
const directory = {
  getFileHandle: async (name: string) => {
    if (!files.has(name)) files.set(name, new FakeFile());
    return { createSyncAccessHandle: async () => files.get(name) };
  },
};

let connection: duckdb.AsyncDuckDBConnection;
const run = async (...statements: string[]) => {
  for (const sql of statements) await connection.query(sql);
};
const rowsOf = async (sql: string) => (await connection.query(sql)).toArray().map((row) => row.toJSON());

/** Open the database in a new worker. The previous one is not closed in any way, like that of a closed tab. */
async function open(): Promise<void> {
  const listeners: ((event: { data: unknown }) => void)[] = [];
  const scope: { onmessage?: (event: { data: unknown }) => void } = globalThis as object;
  Object.assign(globalThis, {
    name: 'duckdb.worker.js',
    // Without `process`, the script does not take this for Node
    importScripts: () => new Function('process', workerScript)(),
    postMessage: (data: unknown) => queueMicrotask(() => listeners.forEach((listener) => listener({ data }))),
  });
  vi.resetModules();
  await import('../duckdb.worker');
  const receive = scope.onmessage!;

  const worker = {
    addEventListener: (type: string, listener: (event: { data: unknown }) => void) => {
      if (type === 'message') listeners.push(listener);
    },
    removeEventListener: () => {},
    postMessage: (data: unknown) => queueMicrotask(() => receive({ data })),
    terminate: () => {},
  };
  const db = new duckdb.AsyncDuckDB(new duckdb.VoidLogger(), worker as unknown as Worker);
  await db.instantiate('http://localhost/duckdb-eh.wasm');
  await db.open({ path: 'opfs://test.db', accessMode: duckdb.DuckDBAccessMode.READ_WRITE });
  connection = await db.connect();
  // The app does this as well. Pending changes are safe from then on.
  await run('CHECKPOINT');
}

beforeEach(async () => {
  files.clear();
  vi.stubGlobal('self', globalThis);
  vi.stubGlobal('FileSystemSyncAccessHandle', FakeFile);
  vi.stubGlobal('navigator', { storage: { getDirectory: async () => directory } });
  vi.stubGlobal('fetch', async () => new Response(wasm, { headers: { 'content-type': 'application/wasm' } }));
  await open();
});

afterAll(() => vi.unstubAllGlobals());

describe('the database of a tab that was closed without notice', () => {
  // Commits larger than this skip the log and go straight to the database file
  const LARGE_COMMITS_SKIP_LOG = "SET wal_autocheckpoint = '64KB'";
  const large = (table: string) => `CREATE TABLE ${table} AS SELECT range AS i, hash(range) AS h FROM range(50000)`;

  it('opens after a small and then a large table were created', async () => {
    await run(LARGE_COMMITS_SKIP_LOG, 'CREATE TABLE small AS SELECT 1 AS x', 'CHECKPOINT', large('big'));
    await open();
    expect(await rowsOf('SELECT (SELECT count(*) FROM small)::INT AS small, (SELECT count(*) FROM big)::INT AS big')).toEqual([{ small: 1, big: 50000 }]);
  });

  it('has every change once, whether it was checkpointed or not', async () => {
    await run('CREATE TABLE t AS SELECT 1 AS x', 'CHECKPOINT', 'INSERT INTO t VALUES (2)', 'INSERT INTO t VALUES (3)');
    await open();
    await run('INSERT INTO t VALUES (4)', 'CHECKPOINT', 'INSERT INTO t VALUES (5)');
    await open();
    await run(LARGE_COMMITS_SKIP_LOG, 'INSERT INTO t VALUES (6)', large('big'));
    await open();
    expect(await rowsOf('SELECT list(x ORDER BY x)::VARCHAR AS xs FROM t')).toEqual([{ xs: '[1, 2, 3, 4, 5, 6]' }]);
  });

  it('can be written to when the last visit left nothing in the log', async () => {
    await run('CREATE TABLE t AS SELECT 1 AS x', 'CHECKPOINT');
    expect(files.get('test.db.wal')?.getSize()).toBe(0);
    await open();
    await run('INSERT INTO t VALUES (2)');
    await open();
    expect(await rowsOf('SELECT count(*)::INT AS n FROM t')).toEqual([{ n: 2 }]);
  });
});

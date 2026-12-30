import { createRequire } from 'node:module';
import * as duckdb from '@duckdb/duckdb-wasm/blocking';
import type { Table } from 'apache-arrow';

export interface TestDatabase {
  db: duckdb.DuckDBBindings;
  query: (sql: string) => Table;
}

/**
 * Open an in-memory database on the DuckDB build the app ships. Tests that use
 * it need `// @vitest-environment node`.
 */
export async function openTestDatabase(): Promise<TestDatabase> {
  const { resolve } = createRequire(import.meta.url);
  const bundle = { mainModule: resolve('@duckdb/duckdb-wasm/dist/duckdb-eh.wasm'), mainWorker: '' };
  const db = await duckdb.createDuckDB({ mvp: bundle, eh: bundle }, new duckdb.VoidLogger(), duckdb.NODE_RUNTIME);
  await db.instantiate();
  const connection = db.connect();
  return { db, query: (sql) => connection.query(sql) };
}

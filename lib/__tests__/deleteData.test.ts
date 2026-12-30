// @vitest-environment node
import type { Table } from 'apache-arrow';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { openTestDatabase } from '../../test/duckdb';
import { dropAllTables, dropTable } from '../deleteData';

let query: (sql: string) => Table;
vi.mock('../opfsUtils', () => ({ wipeOpfsData: vi.fn() }));
vi.mock('../durableOperations', () => ({
  executeReadQuery: async (sql: string) => query(sql),
  executeScript: async (statements: readonly string[]) => statements.forEach((sql) => query(sql)),
}));

beforeEach(async () => {
  ({ query } = await openTestDatabase());
});

const names = (sql: string) => query(sql).toArray().map((row) => Object.values(row.toJSON()).join('.'));
const tables = () => names('SELECT schema_name, table_name FROM duckdb_tables() ORDER BY ALL');

describe('dropAllTables', () => {
  it('deletes tables, views and what other schemas contain, whatever refers to what', async () => {
    query('CREATE TABLE customers (id INTEGER PRIMARY KEY)');
    query('CREATE TABLE orders (id INTEGER PRIMARY KEY, customer INTEGER REFERENCES customers (id))');
    query('CREATE TABLE "order ""items""" (order_id INTEGER REFERENCES orders (id))');
    query('CREATE VIEW totals AS SELECT count(*) AS n FROM orders');
    query('CREATE SCHEMA extra');
    query('CREATE TABLE extra.notes AS SELECT 1 AS a');
    await dropAllTables();
    expect(tables()).toEqual([]);
    expect(names('SELECT view_name FROM duckdb_views() WHERE NOT internal')).toEqual([]);
    // The change that makes the file smaller leaves nothing behind
    expect(names("SELECT schema_name FROM duckdb_schemas() WHERE NOT internal AND schema_name LIKE 'homebench%'")).toEqual([]);
  });

  it('does nothing without tables', async () => {
    await expect(dropAllTables()).resolves.toBeUndefined();
  });
});

describe('dropTable', () => {
  it('deletes only the one it is given', async () => {
    query('CREATE TABLE "a b" AS SELECT 1 AS a');
    query('CREATE TABLE other AS SELECT 1 AS a');
    query('CREATE VIEW v AS FROM other');
    await dropTable({ name: 'a b', kind: 'table' });
    await dropTable({ name: 'v', kind: 'view' });
    expect(tables()).toEqual(['main.other']);
  });
});

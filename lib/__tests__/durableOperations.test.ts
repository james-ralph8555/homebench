import { beforeEach, describe, expect, it, vi } from 'vitest';
import { tableFromArrays, type Table } from 'apache-arrow';
import type { ScriptOptions } from '../scriptRunner';

/** Every statement the fake database ran, in order */
const executed: string[] = [];

const countOf = (rows: number) => tableFromArrays({ Count: [BigInt(rows)] });

function fakeQuery(sql: string): Table {
  executed.push(sql);
  if (sql.includes('USER_SQL_THROWS')) throw new Error('boom');
  return countOf(3);
}

const db = {
  connect: async () => ({ query: async (sql: string) => fakeQuery(sql), close: async () => {} }),
};

vi.mock('../duckdbManager', () => ({
  DuckDBManager: {
    getInstance: () => ({
      getDatabase: async () => db,
      getDatabaseState: async () => ({ db, isOpfsSupported: true }),
      executeQuery: async (sql: string) => fakeQuery(sql),
      executeScript: async (statements: readonly string[], { onResult }: ScriptOptions) => {
        for (const sql of statements) onResult({ table: fakeQuery(sql), duration: 1, truncated: false });
      },
    }),
  },
}));

const announceDataChange = vi.hoisted(() => vi.fn());
vi.mock('../dataChanges', () => ({ announceDataChange }));

import { executeDurableWrite, executeReadQuery, executeScript, registerWriteCallbacks } from '../durableOperations';

const signal = new AbortController().signal;

beforeEach(() => {
  executed.length = 0;
  announceDataChange.mockClear();
});

describe('executeDurableWrite', () => {
  it('checkpoints after the write and reports the changed rows', async () => {
    const result = await executeDurableWrite('INSERT INTO t VALUES (1)');
    expect(result).toMatchObject({ success: true, rowsAffected: 3 });
    expect(executed.slice(-2)).toEqual(['INSERT INTO t VALUES (1)', 'CHECKPOINT']);
    expect(announceDataChange).toHaveBeenCalledTimes(1);
  });

  it('returns the error of a failed write', async () => {
    expect(await executeDurableWrite('USER_SQL_THROWS')).toMatchObject({ success: false, error: 'boom' });
    expect(executed).not.toContain('CHECKPOINT');
    expect(announceDataChange).not.toHaveBeenCalled();
  });

  it('does not checkpoint while another write is running', async () => {
    await Promise.all([executeDurableWrite('INSERT INTO a VALUES (1)'), executeDurableWrite('INSERT INTO b VALUES (1)')]);
    const writes = executed.filter((sql) => sql.startsWith('INSERT') || sql === 'CHECKPOINT');
    expect(writes).toEqual(['INSERT INTO a VALUES (1)', 'CHECKPOINT', 'INSERT INTO b VALUES (1)', 'CHECKPOINT']);
  });
});

describe('executeReadQuery', () => {
  it('runs only the query itself', async () => {
    await executeReadQuery('SELECT 1');
    expect(executed).toEqual(['SELECT 1']);
  });
});

describe('executeScript', () => {
  it('runs reads without touching the database file or the saving indicator', async () => {
    const onSavingChange = vi.fn();
    registerWriteCallbacks({ onSavingChange });
    await executeScript(['SELECT 1', 'SELECT 2'], { signal, onResult: () => {} });
    expect(executed).toEqual(['SELECT 1', 'SELECT 2']);
    expect(onSavingChange).not.toHaveBeenCalled();
    expect(announceDataChange).not.toHaveBeenCalled();
  });

  it('saves what finished before a statement failed', async () => {
    const onSavingChange = vi.fn();
    registerWriteCallbacks({ onSavingChange });
    const onResult = vi.fn();
    const script = ['CREATE TABLE t (a INT)', 'USER_SQL_THROWS', 'SELECT 1'];
    await expect(executeScript(script, { signal, onResult })).rejects.toThrow('boom');
    expect(onResult).toHaveBeenCalledTimes(1);
    expect(executed.slice(-3)).toEqual(['CREATE TABLE t (a INT)', 'USER_SQL_THROWS', 'CHECKPOINT']);
    expect(onSavingChange.mock.calls).toEqual([[true], [false]]);
    // Other tabs have to show the table that was created
    expect(announceDataChange).toHaveBeenCalledTimes(1);
  });
});

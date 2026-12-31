// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { RecordBatchReader, tableFromArrays, tableFromIPC, type Schema } from 'apache-arrow';
import { openTestDatabase, type TestDatabase } from '../../test/duckdb';
import { toIpc, toTextRows } from '../arrowValues';
import { QueryCancelledError } from '../multitab/types';
import { RESULT_ROW_LIMIT, runScript, type StatementResult } from '../scriptRunner';
import type { DuckDatabase } from '../types';

/** A database whose statements each return batches of these sizes; `onSend` runs before a statement does. */
function fakeDatabase(batchSizes: number[], onSend: (sql: string) => void | Promise<void> = () => {}) {
  const [largest] = tableFromArrays({ v: new Int32Array(Math.max(...batchSizes)) }).batches;
  const batches = batchSizes.map((size) => largest.slice(0, size));
  const connection = {
    send: vi.fn(async (sql: string) => {
      await onSend(sql);
      const read = async function* () {
        yield* batches;
      };
      const reader = Object.assign(read(), { schema: largest.schema as Schema, open: async () => reader });
      return reader;
    }),
    cancelSent: vi.fn(async () => true),
    query: vi.fn(async () => { throw new Error('cannot rollback - no transaction is active'); }),
    close: vi.fn(async () => {}),
  };
  return { connection, db: { connect: async () => connection } as unknown as DuckDatabase };
}

/** The app's asynchronous connection on top of the in-process engine, which returns the same bytes */
function realDatabase({ db }: TestDatabase): DuckDatabase {
  const connect = async () => {
    const connection = db.connect();
    const id = connection.useUnsafe((_, handle) => handle);
    return {
      send: async (sql: string, allowStreamResult: boolean) => {
        let header = db.startPendingQuery(id, sql, allowStreamResult);
        while (header === null) header = db.pollPendingQuery(id);
        const messages = async function* () {
          yield header;
          for (let batch = db.fetchQueryResults(id); batch?.length; batch = db.fetchQueryResults(id)) yield batch;
        };
        return RecordBatchReader.from(messages());
      },
      query: async (sql: string) => tableFromIPC(db.runQuery(id, sql)),
      close: async () => connection.close(),
    };
  };
  return { connect } as unknown as DuckDatabase;
}

async function run(db: DuckDatabase, statements: string[], signal = new AbortController().signal) {
  const results: StatementResult[] = [];
  await runScript(db, statements, { signal, onResult: (result) => results.push(result) });
  return results;
}

describe('runScript', () => {
  it('stops reading an unbounded SELECT once enough rows arrived', async () => {
    const [result] = await run(fakeDatabase(Array(1000).fill(30_000)).db, ['SELECT * FROM huge']);
    expect(result.table.numRows).toBe(120_000);
    expect(result.truncated).toBe(true);
  });

  it('does not call a result cut off when it is exactly at the limit', async () => {
    const [result] = await run(fakeDatabase([RESULT_ROW_LIMIT / 2, RESULT_ROW_LIMIT / 2, 0]).db, ['SELECT * FROM t']);
    expect(result).toMatchObject({ truncated: false });

    const [longer] = await run(fakeDatabase([RESULT_ROW_LIMIT, 1]).db, ['SELECT * FROM t']);
    expect(longer).toMatchObject({ truncated: true });
  });

  it('reads writes to the end, however many rows they return', async () => {
    const { db, connection } = fakeDatabase([RESULT_ROW_LIMIT, RESULT_ROW_LIMIT]);
    const [result] = await run(db, ['CREATE TABLE t AS SELECT * FROM s']);
    expect(result.table.numRows).toBe(2 * RESULT_ROW_LIMIT);
    // Not streamed, so DuckDB finishes the statement before returning anything
    expect(connection.send).toHaveBeenCalledWith(expect.any(String), false);
  });

  it('names the values of an ENUM, wherever they are', async () => {
    const database = await openTestDatabase();
    database.query("CREATE TYPE size AS ENUM ('small', 'large')");
    database.query('CREATE TABLE shirts (id INTEGER, size size)');
    const [inserted, selected, none] = await run(realDatabase(database), [
      "INSERT INTO shirts VALUES (1, 'large'), (2, NULL) RETURNING size",
      "SELECT size, [size, 'small'] AS list, {'a': MAP {'k': size}} AS nested, id, size FROM shirts ORDER BY id -- all of them",
      'FROM shirts WHERE id > 2',
    ]);
    expect(toTextRows(inserted.table)).toEqual([{ size: 'large' }, { size: null }]);
    // As shown in this window, and in others, which receive a copy
    for (const table of [selected.table, tableFromIPC(toIpc(selected.table))]) {
      expect(toTextRows(table)).toEqual([
        { size: 'large', list: '[large, small]', nested: "{'a': {k=large}}", id: '1' },
        { size: null, list: '[NULL, small]', nested: "{'a': {k=NULL}}", id: '2' },
      ]);
    }
    // The names of the columns are all there is to show
    expect([none.table.numRows, none.table.schema.names]).toEqual([0, ['id', 'size']]);
  });

  it('interrupts the running statement and skips the rest when aborted', async () => {
    const controller = new AbortController();
    const { db, connection } = fakeDatabase([1], (sql) => {
      if (sql !== 'SELECT 2') return;
      controller.abort();
      throw new Error('query was canceled');
    });
    const results: StatementResult[] = [];
    const script = runScript(db, ['SELECT 1', 'SELECT 2', 'SELECT 3'], {
      signal: controller.signal,
      onResult: (result) => results.push(result),
    });
    await expect(script).rejects.toBeInstanceOf(QueryCancelledError);
    expect(results).toHaveLength(1);
    expect(connection.cancelSent).toHaveBeenCalled();
    expect(connection.send).toHaveBeenCalledTimes(2);
    expect(connection.close).toHaveBeenCalled();
  });

  it('runs nothing when it is stopped while connecting', async () => {
    const controller = new AbortController();
    const { db, connection } = fakeDatabase([1]);
    const script = run(db, ['DROP TABLE t'], controller.signal);
    controller.abort();
    await expect(script).rejects.toBeInstanceOf(QueryCancelledError);
    expect(connection.send).not.toHaveBeenCalled();
  });

  it('reports a write that finished although it was to be stopped', async () => {
    const controller = new AbortController();
    const { db, connection } = fakeDatabase([1], () => controller.abort());
    const results: StatementResult[] = [];
    const script = runScript(db, ['DELETE FROM t', 'DELETE FROM u'], {
      signal: controller.signal,
      onResult: (result) => results.push(result),
    });
    await expect(script).rejects.toBeInstanceOf(QueryCancelledError);
    expect(results).toHaveLength(1);
    expect(connection.send).toHaveBeenCalledTimes(1);
  });

  it('leaves nothing of a stopped write behind', async () => {
    const { db, query } = await openTestDatabase();
    // The app's asynchronous connection on top of the in-process engine
    const connect = async () => {
      const connection = db.connect();
      const id = connection.useUnsafe((_, handle) => handle);
      return {
        send: async (sql: string, allowStreamResult: boolean) => {
          let header = db.startPendingQuery(id, sql, allowStreamResult);
          while (header === null) {
            await new Promise((resolve) => setTimeout(resolve));
            header = db.pollPendingQuery(id);
          }
          throw new Error('the statement should not finish');
        },
        cancelSent: async () => db.cancelPendingQuery(id),
        query: async (sql: string) => connection.query(sql),
        close: async () => connection.close(),
      };
    };
    const controller = new AbortController();
    const slow = 'CREATE TABLE t AS SELECT count(*) AS n FROM range(100000000) a(i), range(1000) b(j) WHERE (i * j) % 7 = 3';
    const script = run({ connect } as unknown as DuckDatabase, [slow], controller.signal);
    setTimeout(() => controller.abort(), 50);
    await expect(script).rejects.toBeInstanceOf(QueryCancelledError);
    // Its transaction would conflict with this one if it was still open
    query('CREATE TABLE t AS SELECT 42 AS n');
    expect(query('SELECT n FROM t').toArray().map((row) => row.toJSON())).toEqual([{ n: 42 }]);
  });

  it('closes the connection when a statement fails', async () => {
    const { db, connection } = fakeDatabase([1], () => { throw new Error('Parser Error: no'); });
    await expect(run(db, ['nonsense'])).rejects.toThrow('Parser Error: no');
    expect(connection.close).toHaveBeenCalled();
  });
});

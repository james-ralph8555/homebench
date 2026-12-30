import { afterEach, describe, expect, it, vi } from 'vitest';
import { executeScript, setLeaderDatabase, stopWork, writeMutex } from '../multitab/leader';
import { DatabaseHandedOverError, QueryCancelledError } from '../multitab/types';
import type { DuckDatabase } from '../types';

/** A database that starts every statement and finishes none until `cancelSent`. */
function busyDatabase() {
  const sent: string[] = [];
  const connect = async () => {
    let cancel = () => {};
    return {
      send: (sql: string) => {
        sent.push(sql);
        return new Promise((_, reject) => { cancel = () => reject(new Error('query was canceled')); });
      },
      cancelSent: async () => cancel(),
      query: async () => {},
      close: async () => {},
    };
  };
  return { sent, db: { connect } as unknown as DuckDatabase };
}

const noResult = () => { throw new Error('no statement should finish'); };

afterEach(() => setLeaderDatabase(null, false));

describe('writeMutex', () => {
  it('gives up waiting when stopped, without letting later writes overtake earlier ones', async () => {
    const order: string[] = [];
    let finishFirst = () => {};
    const first = writeMutex(() => new Promise<void>((resolve) => { finishFirst = resolve; }).then(() => { order.push('first'); }));
    const controller = new AbortController();
    const second = writeMutex(async () => { order.push('second'); }, controller.signal);
    const third = writeMutex(async () => { order.push('third'); });

    controller.abort();
    await expect(second).rejects.toBeInstanceOf(QueryCancelledError);
    expect(order).toEqual([]);
    finishFirst();
    await Promise.all([first, third]);
    expect(order).toEqual(['first', 'third']);
  });
});

describe('stopWork', () => {
  it('waits for a write under way, such as an import', async () => {
    const order: string[] = [];
    let finish = () => {};
    const write = writeMutex(() => new Promise<void>((resolve) => { finish = resolve; })).then(() => order.push('written'));
    const stopping = stopWork().then(() => order.push('stopped'));
    await vi.waitFor(() => { finish(); expect(order).toHaveLength(2); });
    await Promise.all([write, stopping]);
    expect(order).toEqual(['written', 'stopped']);
  });
});

describe('executeScript', () => {
  it('can be stopped while it waits for another write', async () => {
    const { db, sent } = busyDatabase();
    setLeaderDatabase(db, true);
    const running = new AbortController();
    const waiting = new AbortController();
    const first = executeScript(['DELETE FROM a'], { mode: 'rw', signal: running.signal, onResult: noResult });
    const second = executeScript(['DELETE FROM b'], { mode: 'rw', signal: waiting.signal, onResult: noResult });

    waiting.abort();
    await expect(second).rejects.toBeInstanceOf(QueryCancelledError);
    running.abort();
    await expect(first).rejects.toBeInstanceOf(QueryCancelledError);
    expect(sent).toEqual(['DELETE FROM a']);
  });

  it('says why it ended when another tab takes over the database', async () => {
    const { db, sent } = busyDatabase();
    setLeaderDatabase(db, true);
    const { signal } = new AbortController();
    const running = executeScript(['SELECT 1'], { mode: 'ro', signal, onResult: noResult });
    const waiting = executeScript(['DELETE FROM a', 'DELETE FROM b'], { mode: 'rw', signal, onResult: noResult });
    await vi.waitFor(() => expect(sent).toHaveLength(2));

    const failures = Promise.allSettled([running, waiting]);
    await stopWork();
    for (const outcome of await failures) {
      expect(outcome).toMatchObject({ status: 'rejected', reason: expect.any(DatabaseHandedOverError) });
    }
    expect(sent).toEqual(['SELECT 1', 'DELETE FROM a']);
  });

  it('does not let a write the old database never answered block the next database', async () => {
    void writeMutex(() => new Promise(() => {}));
    setLeaderDatabase(busyDatabase().db, true);
    await expect(writeMutex(async () => 'written')).resolves.toBe('written');
  });
});

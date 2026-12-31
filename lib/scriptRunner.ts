/**
 * Runs SQL scripts statement by statement on one connection, so temp tables,
 * transactions and settings carry over from one statement to the next.
 */

import { Table, type RecordBatch } from 'apache-arrow';
import { enumsAsText, hasEnum } from './arrowValues';
import { asSubquery, isReadStatement, isSubquery } from './sqlText';
import { QueryCancelledError } from './multitab/types';
import type { DuckConnection, DuckDatabase } from './types';

/**
 * Rows kept per result, rounded up to a whole Arrow batch. The grid shows no
 * more than this; exports and charts read the full result inside DuckDB.
 */
export const RESULT_ROW_LIMIT = 100_000;

export interface StatementResult {
  table: Table;
  /** Milliseconds, including fetching the rows. */
  duration: number;
  /** Whether the result has more rows than `table` holds. */
  truncated: boolean;
}

export interface ScriptOptions {
  /** `rw` when any statement may write; such scripts run one at a time. */
  mode: 'ro' | 'rw';
  signal: AbortSignal;
  /** Called after each statement, in order. */
  onResult: (result: StatementResult) => void;
}

/** Wait for `work`, but no longer than until `signal` aborts. */
export function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(new QueryCancelledError());
    if (signal.aborted) abort();
    signal.addEventListener('abort', abort);
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

/** Rejects with the first failing statement's error, or QueryCancelledError once `signal` aborts. */
export async function runScript(
  db: DuckDatabase,
  statements: readonly string[],
  { signal, onResult }: Pick<ScriptOptions, 'signal' | 'onResult'>
): Promise<void> {
  const connection = await db.connect();
  const cancel = () => void connection.cancelSent().catch(() => {});
  signal.addEventListener('abort', cancel);
  try {
    for (const sql of statements) {
      // The signal may have aborted when there was no statement to interrupt yet
      if (signal.aborted) throw new QueryCancelledError();
      onResult(await runStatement(connection, sql, signal));
    }
  } catch (error) {
    if (!signal.aborted) throw error;
    // Closing the connection does not end the transaction of an interrupted
    // statement, which would block its table and all checkpoints from then on.
    // Without a BEGIN in the script this ends it as well, but reports an error.
    await connection.query('ROLLBACK').catch(() => {});
    throw new QueryCancelledError();
  } finally {
    signal.removeEventListener('abort', cancel);
    await connection.close();
  }
}

async function runStatement(connection: DuckConnection, sql: string, signal: AbortSignal): Promise<StatementResult> {
  const start = performance.now();
  // Streaming lets an unbounded SELECT stop early. Writes have to run to the end.
  const isStreamed = isReadStatement(sql);
  // Rows that a write returns cannot be asked for again, so they come all at once, which includes the names of ENUM values
  if (!isStreamed && /\breturning\b/i.test(sql)) {
    const table = await connection.query(sql);
    const duration = performance.now() - start;
    return { table: containsEnums(table.batches) ? enumsAsText(table.batches, table.batches[0]) : table, duration, truncated: false };
  }
  const reader = await connection.send(sql, isStreamed);
  // Only for results without rows: the reader forgets it at the end, and no batch has it either
  const { schema: emptySchema } = await reader.open();
  const batches: RecordBatch[] = [];
  let rows = 0;
  let truncated = false;
  for await (const batch of reader) {
    // By now a write has happened, so it is reported as finished rather than stopped
    if (isStreamed && signal.aborted) throw new QueryCancelledError();
    if (isStreamed && rows >= RESULT_ROW_LIMIT) {
      truncated = batch.numRows > 0;
      break;
    }
    batches.push(batch);
    rows += batch.numRows;
  }
  const duration = performance.now() - start;
  if (containsEnums(batches) && isSubquery(sql)) {
    // A row without any values costs nothing, and comes with the names when the query runs in one go
    const sample = await connection.query(`SELECT result.* FROM (SELECT 1) LEFT JOIN (SELECT * FROM ${asSubquery(sql)} LIMIT 0) AS result ON true`);
    return { table: enumsAsText(batches, sample.batches[0]), duration, truncated };
  }
  return { table: new Table(batches[0]?.schema ?? emptySchema, batches), duration, truncated };
}

const containsEnums = ([first]: readonly RecordBatch[]) => first !== undefined && first.schema.fields.some(({ type }) => hasEnum(type));

/** Rows a CREATE TABLE AS, INSERT, UPDATE or DELETE changed; undefined when DuckDB reports none. */
export function affectedRows(table: Table): number | undefined {
  const count: unknown = table.getChild('Count')?.get(0);
  return typeof count === 'bigint' || typeof count === 'number' ? Number(count) : undefined;
}

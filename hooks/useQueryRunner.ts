'use client';

import { useCallback, useRef, useState } from 'react';
import { executeScript } from '@/lib/durableOperations';
import type { StatementResult } from '@/lib/scriptRunner';
import type { SqlStatement } from '@/lib/sqlText';
import { toErrorMessage } from '@/lib/utils';

export interface QueryRun {
  id: number;
  /** Positions refer to the editor text at the time of the run. */
  statements: SqlStatement[];
  /** One entry per finished statement, in order. */
  results: StatementResult[];
  status: 'running' | 'done' | 'error' | 'cancelled';
  /** Why `statements[results.length]` failed. */
  error: string | null;
  /** `performance.now()` when the run started. */
  startedAt: number;
  /** Milliseconds; null while running. */
  duration: number | null;
}

export interface QueryRunner {
  run: QueryRun | null;
  /** The run before `run`, until `run` ends. Lets the UI keep its results on screen meanwhile. */
  previousRun: QueryRun | null;
  isRunning: boolean;
  /** Run statements in order. Ignored while another run is in progress. */
  execute: (statements: SqlStatement[]) => Promise<void>;
  cancel: () => void;
}

let nextRunId = 1;

export function useQueryRunner(onFinish: (run: QueryRun) => void): QueryRunner {
  const [runs, setRuns] = useState<{ current: QueryRun | null; previous: QueryRun | null }>({ current: null, previous: null });
  const controllerRef = useRef<AbortController | null>(null);

  const execute = useCallback(async (statements: SqlStatement[]) => {
    if (controllerRef.current || statements.length === 0) return;
    const controller = new AbortController();
    controllerRef.current = controller;

    let run: QueryRun = {
      id: nextRunId++,
      statements,
      results: [],
      status: 'running',
      error: null,
      startedAt: performance.now(),
      duration: null,
    };
    setRuns(({ current }) => ({ current: run, previous: current }));

    try {
      await executeScript(statements.map(({ text }) => text), {
        signal: controller.signal,
        onResult: (result) => {
          // A stopped statement can still finish after the run was given up
          if (run.status !== 'running') return;
          run = { ...run, results: [...run.results, result] };
          setRuns(({ previous }) => ({ current: run, previous }));
        },
      });
      run = { ...run, status: 'done' };
    } catch (error) {
      run = controller.signal.aborted
        ? { ...run, status: 'cancelled' }
        : { ...run, status: 'error', error: toErrorMessage(error) };
    }

    controllerRef.current = null;
    run = { ...run, duration: performance.now() - run.startedAt };
    setRuns({ current: run, previous: null });
    onFinish(run);
  }, [onFinish]);

  const cancel = useCallback(() => controllerRef.current?.abort(), []);

  return {
    run: runs.current,
    previousRun: runs.previous,
    isRunning: runs.current?.status === 'running',
    execute,
    cancel,
  };
}

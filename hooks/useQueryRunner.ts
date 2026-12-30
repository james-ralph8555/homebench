'use client';

import { useCallback, useRef, useState } from 'react';
import { executeScript } from '@/lib/durableOperations';
import type { StatementResult } from '@/lib/scriptRunner';
import type { SqlStatement } from '@/lib/sqlText';
import { toErrorMessage } from '@/lib/utils';

/** How to look at a result: its rows, or a summary of its columns */
export type ResultView = 'rows' | 'columns';

export interface QueryRun {
  id: number;
  /** Positions refer to the editor text at the time of the run. */
  statements: SqlStatement[];
  /** One entry per finished statement, in order. */
  results: StatementResult[];
  /** `dropped`: finished, but the results had to make room for newer ones. */
  status: 'running' | 'done' | 'error' | 'cancelled' | 'dropped';
  /** Why `statements[results.length]` failed. */
  error: string | null;
  /** `performance.now()` when the run started. */
  startedAt: number;
  /** Milliseconds; null while running. */
  duration: number | null;
  initialView: ResultView;
}

export interface TabRun {
  run: QueryRun;
  /** The run before, until `run` ends. Lets the UI keep its results on screen meanwhile. */
  previous: QueryRun | null;
}

export interface QueryRunner {
  /** The latest run of each query tab, by the tab's id. */
  runs: Readonly<Record<string, TabRun | undefined>>;
  /** Run statements in order. Ignored while the tab is still running others. */
  execute: (tabId: string, statements: SqlStatement[], initialView?: ResultView) => Promise<void>;
  cancel: (tabId: string) => void;
  /** Stop and forget the run of a closed tab. */
  discard: (tabId: string) => void;
}

/** Results of all tabs together may take up this much memory. */
const MAX_RESULT_BYTES = 512 * 1024 * 1024;

const resultBytes = (run: QueryRun): number =>
  run.results.reduce((sum, { table }) => sum + table.batches.reduce((bytes, { data }) => bytes + data.byteLength, 0), 0);

/** Drop the results of the tabs that ran longest ago until the rest fits. The latest run always stays. */
export function limitResults(runs: Record<string, TabRun | undefined>, maxBytes = MAX_RESULT_BYTES): Record<string, TabRun | undefined> {
  const newestFirst = Object.entries(runs).sort(([, a], [, b]) => (b?.run.id ?? 0) - (a?.run.id ?? 0));
  let total = 0;
  return Object.fromEntries(newestFirst.map(([tabId, tabRun], i) => {
    if (!tabRun) return [tabId, tabRun];
    total += resultBytes(tabRun.run);
    const isKept = i === 0 || total <= maxBytes || tabRun.run.status === 'running' || tabRun.run.results.length === 0;
    return [tabId, isKept ? tabRun : { run: { ...tabRun.run, results: [], status: 'dropped' }, previous: null }];
  }));
}

let nextRunId = 1;

export function useQueryRunner(onFinish: (tabId: string, run: QueryRun) => void): QueryRunner {
  const [runs, setRuns] = useState<Record<string, TabRun | undefined>>({});
  const controllers = useRef(new Map<string, AbortController>());

  const execute = useCallback(async (tabId: string, statements: SqlStatement[], initialView: ResultView = 'rows') => {
    if (controllers.current.has(tabId) || statements.length === 0) return;
    const controller = new AbortController();
    controllers.current.set(tabId, controller);

    let run: QueryRun = {
      id: nextRunId++,
      statements,
      results: [],
      status: 'running',
      error: null,
      startedAt: performance.now(),
      duration: null,
      initialView,
    };
    setRuns((all) => ({ ...all, [tabId]: { run, previous: all[tabId]?.run ?? null } }));
    // The tab can be closed while its script is running
    const isTabOpen = () => controllers.current.get(tabId) === controller;

    try {
      await executeScript(statements.map(({ text }) => text), {
        signal: controller.signal,
        onResult: (result) => {
          // A stopped statement can still finish after the run was given up
          if (run.status !== 'running') return;
          run = { ...run, results: [...run.results, result] };
          if (isTabOpen()) setRuns((all) => ({ ...all, [tabId]: { run, previous: all[tabId]?.previous ?? null } }));
        },
      });
      run = { ...run, status: 'done' };
    } catch (error) {
      run = controller.signal.aborted
        ? { ...run, status: 'cancelled' }
        : { ...run, status: 'error', error: toErrorMessage(error) };
    }

    run = { ...run, duration: performance.now() - run.startedAt };
    if (isTabOpen()) {
      controllers.current.delete(tabId);
      setRuns((all) => limitResults({ ...all, [tabId]: { run, previous: null } }));
    }
    onFinish(tabId, run);
  }, [onFinish]);

  const cancel = useCallback((tabId: string) => controllers.current.get(tabId)?.abort(), []);

  const discard = useCallback((tabId: string) => {
    controllers.current.get(tabId)?.abort();
    controllers.current.delete(tabId);
    setRuns(({ [tabId]: _closed, ...others }) => others);
  }, []);

  return { runs, execute, cancel, discard };
}

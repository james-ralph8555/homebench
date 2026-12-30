'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { RestoredWorkspace } from '@/lib/backup';
import { combineTables, type Combination } from '@/lib/combineTables';
import { dataFormat } from '@/lib/dataFormats';
import {
  addressSource,
  downloadFile,
  findFileProblem,
  importFile,
  importSampleData,
  type ImportedTable,
  type ImportOptions,
} from '@/lib/dataImport';
import { readSheets } from '@/lib/importPlan';
import { formatBytes, toErrorMessage } from '@/lib/utils';

/** A file and what identifies it as the origin of a table */
export interface ImportSource {
  file: File;
  source: string;
}

export interface ImportJob {
  id: number;
  /** File name, URL or other description of the source */
  label: string;
  status: 'queued' | 'running' | 'done' | 'error';
  /** Progress while running, the problem after an error */
  detail?: string;
  tables: ImportedTable[];
  /** Where the data can be read again, once it is there */
  origin?: ImportSource;
  /** What a backup contained besides tables */
  restored?: RestoredWorkspace;
  /** Whether the rows went into a table that was there before */
  isAddition?: boolean;
}

/** A file to be looked at before it is imported, or imported again */
export interface ImportReview extends ImportSource {
  id: number;
  /** For workbooks with several sheets, the one to import */
  sheet?: string;
  /** The table to import it into in place of its current content */
  replaces?: string;
}

export interface DataImport {
  jobs: ImportJob[];
  importFiles: (files: readonly File[]) => void;
  importUrl: (address: string) => void;
  importText: (text: string) => void;
  importSampleData: () => void;
  /** Whether new files go to `reviews` instead of being imported right away */
  isReviewing: boolean;
  setIsReviewing: (review: boolean) => void;
  reviews: ImportReview[];
  /** Import a reviewed file this way, or drop it with `null` */
  finishReview: (review: ImportReview, options: ImportOptions | null) => void;
  /** Review data again that was imported, or that could not be */
  adjust: (job: ImportJob, table?: ImportedTable) => void;
  /** Put tables into one */
  combine: (combination: Combination, name: string) => Promise<void>;
  /** Keep track of a table that has another name now. */
  renameTable: (name: string, newName: string) => void;
}

const REVIEW_KEY = 'reviewColumnTypes';

let nextId = 1;

/** The jobs without tables that are gone or were imported again, and without those that have nothing left to show. */
function withoutTables(jobs: readonly ImportJob[], names: ReadonlySet<string>): ImportJob[] {
  return jobs
    .map((job) => ({ ...job, tables: job.tables.filter(({ name }) => !names.has(name)) }))
    .filter((job) => job.status !== 'done' || job.tables.length > 0 || job.restored);
}

interface Callbacks {
  /** Called whenever tables changed. Resolves once the rest of the app knows. */
  onChange: () => Promise<void>;
  /** Called with all jobs that ended since the last time, once none is left. */
  onFinish: (jobs: ImportJob[]) => void;
}

/** Imports data one source at a time. */
export function useDataImport({ onChange, onFinish }: Callbacks): DataImport {
  const [jobs, setJobs] = useState<ImportJob[]>([]);
  const [reviews, setReviews] = useState<ImportReview[]>([]);
  const [isReviewing, setIsReviewingState] = useState(false);
  const queue = useRef({ last: Promise.resolve(), waiting: 0, ended: [] as ImportJob[] });

  useEffect(() => {
    setIsReviewingState(localStorage.getItem(REVIEW_KEY) === 'true');
  }, []);

  const enqueue = useCallback((
    label: string,
    work: (update: (changes: Pick<Partial<ImportJob>, 'detail' | 'origin' | 'restored'>) => void) => Promise<ImportedTable[]>,
    replaces?: string
  ) => {
    let job: ImportJob = { id: nextId++, label, status: 'queued', tables: [] };
    const update = (changes: Partial<ImportJob>) => {
      job = { ...job, ...changes };
      const updated = job;
      setJobs((previous) => previous.map((item) => (item.id === updated.id ? updated : item)));
    };
    /** Show the tables in place of earlier versions of them, and of an earlier failure. */
    const finish = (tables: ImportedTable[]) => {
      job = { ...job, status: 'done', detail: undefined, tables };
      const finished = job;
      const names = new Set([...tables.map(({ name }) => name), ...(replaces === undefined ? [] : [replaces])]);
      setJobs((previous) => {
        const others = previous.filter((item) => item.status !== 'error' || item.label !== finished.label);
        return withoutTables(others, names).map((item) => (item.id === finished.id ? finished : item));
      });
    };
    setJobs((previous) => [job, ...previous]);

    const state = queue.current;
    state.waiting++;
    state.last = state.last.then(async () => {
      update({ status: 'running' });
      try {
        const tables = await work(update);
        // The list only shows tables that the rest of the app knows
        await onChange();
        finish(tables);
      } catch (error) {
        update({ status: 'error', detail: toErrorMessage(error) });
      }
      state.ended.push(job);
      state.waiting--;
      if (state.waiting === 0) onFinish(state.ended.splice(0));
    });
  }, [onChange, onFinish]);

  const enqueueFile = useCallback(({ file, source }: ImportSource, options?: ImportOptions, label = file.name) => {
    enqueue(label, (update) => {
      update({ origin: { file, source } });
      return importFile(file, source, { ...options, onRestore: (restored) => update({ restored }) });
    }, options?.replaces);
  }, [enqueue]);

  const importFiles = useCallback((files: readonly File[]) => {
    for (const file of files) {
      const source: ImportSource = { file, source: file.name };
      // A database brings its own column types, and a file with a problem only gets as far as reporting it
      if (!isReviewing || dataFormat(file.name) === 'duckdb' || findFileProblem(file)) {
        enqueueFile(source);
      } else if (dataFormat(file.name) === 'xlsx') {
        readSheets(file).then(
          (sheets) => setReviews((previous) => [...previous, ...sheets.map(({ name }) => ({ ...source, id: nextId++, sheet: name }))]),
          // Reports the problem
          () => enqueueFile(source)
        );
      } else {
        setReviews((previous) => [...previous, { ...source, id: nextId++ }]);
      }
    }
  }, [enqueueFile, isReviewing]);

  const importUrl = useCallback((address: string) => {
    enqueue(address, async (update) => {
      const file = await downloadFile(address, (loaded, total) => {
        update({ detail: `Downloading ${formatBytes(loaded)}${total ? ` of ${formatBytes(total)}` : ''}` });
      });
      const source = addressSource(address);
      update({ detail: 'Creating table', origin: { file, source } });
      return importFile(file, source, { onRestore: (restored) => update({ restored }) });
    });
  }, [enqueue]);

  /** Import CSV or tab-separated text, such as cells copied from a spreadsheet. */
  const importText = useCallback((text: string) => {
    // Every paste is a source of its own, so it never replaces an earlier one
    enqueueFile({ file: new File([text], 'pasted_data.csv'), source: `clipboard ${crypto.randomUUID()}` }, undefined, 'Pasted data');
  }, [enqueueFile]);

  const setIsReviewing = useCallback((review: boolean) => {
    setIsReviewingState(review);
    localStorage.setItem(REVIEW_KEY, String(review));
  }, []);

  const finishReview = useCallback(({ id, file, source, sheet, replaces }: ImportReview, options: ImportOptions | null) => {
    setReviews((previous) => previous.filter((review) => review.id !== id));
    if (options) enqueueFile({ file, source }, { ...options, read: { ...options.read, sheet }, replaces }, sheet === undefined ? file.name : `${file.name} (${sheet})`);
  }, [enqueueFile]);

  const adjust = useCallback(({ origin }: ImportJob, table?: ImportedTable) => {
    if (!origin) return;
    const review: ImportReview = { ...origin, id: nextId++, sheet: table?.sheet, replaces: table?.name };
    setReviews((previous) => [review, ...previous.filter(({ file, sheet }) => file !== review.file || sheet !== review.sheet)]);
  }, []);

  const combine = useCallback(async (combination: Combination, name: string) => {
    await combineTables(combination, name);
    await onChange();
    const gone = new Set(combination.parts.map((table) => table.name));
    const label = `${gone.size} ${gone.size === 1 ? 'file' : 'files'}`;
    const table: ImportedTable = { name, replaced: false, warnings: [], notes: [] };
    setJobs((previous) => [
      { id: nextId++, label, status: 'done', tables: [table], isAddition: combination.target !== null },
      ...withoutTables(previous, new Set([...gone, name])),
    ]);
  }, [onChange]);

  const renameTable = useCallback((name: string, newName: string) => {
    setJobs((previous) => previous.map((job) => ({ ...job, tables: job.tables.map((table) => (table.name === name ? { ...table, name: newName } : table)) })));
    setReviews((previous) => previous.map((review) => (review.replaces === name ? { ...review, replaces: newName } : review)));
  }, []);

  return {
    jobs,
    importFiles,
    importUrl,
    importText,
    importSampleData: useCallback(() => enqueue('Sample data', importSampleData), [enqueue]),
    isReviewing,
    setIsReviewing,
    reviews,
    finishReview,
    adjust,
    combine,
    renameTable,
  };
}

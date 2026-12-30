'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { dataFormat } from '@/lib/dataFormats';
import {
  addressSource,
  downloadFile,
  findFileProblem,
  importFile,
  importSampleData,
  importText,
  type CustomTypes,
  type ImportedTable,
} from '@/lib/dataImport';
import { MemoryManager } from '@/lib/performanceUtils';
import { toErrorMessage } from '@/lib/utils';

export interface ImportJob {
  id: number;
  /** File name, URL or other description of the source */
  label: string;
  status: 'queued' | 'running' | 'done' | 'error';
  /** Progress while running, the problem after an error */
  detail?: string;
  tables: ImportedTable[];
}

/** A file waiting for its column types to be confirmed */
export interface TypeReview {
  id: number;
  file: File;
}

export interface DataImport {
  jobs: ImportJob[];
  importFiles: (files: readonly File[]) => void;
  importUrl: (address: string) => void;
  importText: (text: string) => void;
  importSampleData: () => void;
  /** Whether new files go to `reviews` instead of being imported right away */
  reviewTypes: boolean;
  setReviewTypes: (review: boolean) => void;
  reviews: TypeReview[];
  /** Import a reviewed file with these types, or drop it with `null` */
  finishReview: (review: TypeReview, types: CustomTypes | null) => void;
}

const REVIEW_TYPES_KEY = 'reviewColumnTypes';

let nextId = 1;

/** Whether `newer` leaves nothing of `older` to show: the same tables were imported again, or a failure retried. */
function supersedes(newer: ImportJob, older: ImportJob): boolean {
  if (older.id === newer.id || newer.status !== 'done') return false;
  if (older.status === 'error') return older.label === newer.label;
  return older.status === 'done' && older.tables.every(({ name }) => newer.tables.some((table) => table.name === name));
}

/** Imports data one source at a time. `onFinish` is called for every job that succeeded or failed. */
export function useDataImport(onFinish: (job: ImportJob) => void): DataImport {
  const [jobs, setJobs] = useState<ImportJob[]>([]);
  const [reviews, setReviews] = useState<TypeReview[]>([]);
  const [reviewTypes, setReviewTypesState] = useState(false);
  const queueRef = useRef<Promise<void>>(Promise.resolve());

  useEffect(() => {
    setReviewTypesState(localStorage.getItem(REVIEW_TYPES_KEY) === 'true');
  }, []);

  const enqueue = useCallback((
    label: string,
    work: (reportProgress: (detail: string) => void) => Promise<ImportedTable[]>
  ) => {
    let job: ImportJob = { id: nextId++, label, status: 'queued', tables: [] };
    const update = (changes: Partial<ImportJob>) => {
      job = { ...job, ...changes };
      const updated = job;
      setJobs((previous) => previous
        .filter((item) => !supersedes(updated, item))
        .map((item) => (item.id === updated.id ? updated : item)));
    };
    setJobs((previous) => [job, ...previous]);

    queueRef.current = queueRef.current.then(async () => {
      update({ status: 'running' });
      try {
        update({ status: 'done', detail: undefined, tables: await work((detail) => update({ detail })) });
      } catch (error) {
        update({ status: 'error', detail: toErrorMessage(error) });
      }
      onFinish(job);
    });
  }, [onFinish]);

  const importFiles = useCallback((files: readonly File[]) => {
    for (const file of files) {
      // A database brings its own column types, and a file with a problem only gets as far as reporting it
      const isReviewable = dataFormat(file.name) !== 'duckdb' && !findFileProblem(file);
      if (reviewTypes && isReviewable) {
        const review: TypeReview = { id: nextId++, file };
        setReviews((previous) => [...previous, review]);
      } else {
        enqueue(file.name, () => importFile(file));
      }
    }
  }, [enqueue, reviewTypes]);

  const importUrl = useCallback((address: string) => {
    enqueue(address, async (reportProgress) => {
      const file = await downloadFile(address, (loaded, total) => {
        const size = MemoryManager.formatMemorySize;
        reportProgress(`Downloading ${size(loaded)}${total ? ` of ${size(total)}` : ''}`);
      });
      reportProgress('Creating table');
      return importFile(file, addressSource(address));
    });
  }, [enqueue]);

  const setReviewTypes = useCallback((review: boolean) => {
    setReviewTypesState(review);
    localStorage.setItem(REVIEW_TYPES_KEY, String(review));
  }, []);

  const finishReview = useCallback(({ id, file }: TypeReview, types: CustomTypes | null) => {
    setReviews((previous) => previous.filter((review) => review.id !== id));
    if (types) enqueue(file.name, () => importFile(file, file.name, types));
  }, [enqueue]);

  return {
    jobs,
    importFiles,
    importUrl,
    importText: useCallback((text: string) => enqueue('Pasted data', () => importText(text)), [enqueue]),
    importSampleData: useCallback(() => enqueue('Sample data', importSampleData), [enqueue]),
    reviewTypes,
    setReviewTypes,
    reviews,
    finishReview,
  };
}

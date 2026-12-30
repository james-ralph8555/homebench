'use client';

import { useEffect, useState } from 'react';
import { liveQuery } from 'dexie';
import { logger } from '@/lib/logger';

/**
 * The result of reading IndexedDB, updated after every change to the data it
 * read, including changes made in other tabs. Undefined until it is loaded.
 * @param read - Must keep its identity while it reads the same, so define it outside of the component or memoize it
 */
export function useLiveQuery<T>(read: () => Promise<T>): T | undefined {
  const [result, setResult] = useState<T>();
  useEffect(() => {
    const subscription = liveQuery(read).subscribe(setResult, (error) => logger.warn('Could not read from IndexedDB:', error));
    return () => subscription.unsubscribe();
  }, [read]);
  return result;
}

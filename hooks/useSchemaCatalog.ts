'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useDuckDB } from '@/contexts/DuckDBContext';
import { loadCatalog, loadFunctions, type CatalogTable, type SqlFunction } from '@/lib/schemaCatalog';
import { logger } from '@/lib/logger';
import { toErrorMessage } from '@/lib/utils';

export interface SchemaCatalog {
  tables: CatalogTable[];
  /** Functions of the running DuckDB build; empty until they are loaded. */
  functions: SqlFunction[];
  /** False until the first load finished. */
  isLoaded: boolean;
  isLoading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
}

/** The workbench schema. Call `refresh` after statements that change it. */
export function useSchemaCatalog(): SchemaCatalog {
  const { isReady } = useDuckDB();
  const [tables, setTables] = useState<CatalogTable[]>([]);
  const [functions, setFunctions] = useState<SqlFunction[]>([]);
  const [isLoaded, setIsLoaded] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const latestRequest = useRef(0);

  /** `keepIfEqual` keeps the `tables` object unless its contents changed: charts read their data again when it is new. */
  const load = useCallback(async (keepIfEqual: boolean) => {
    const request = ++latestRequest.current;
    setIsLoading(true);
    try {
      const next = await loadCatalog();
      if (request !== latestRequest.current) return;
      setTables((previous) => (keepIfEqual && JSON.stringify(previous) === JSON.stringify(next) ? previous : next));
      setIsLoaded(true);
      setError(null);
    } catch (e) {
      if (request === latestRequest.current) setError(toErrorMessage(e));
    } finally {
      if (request === latestRequest.current) setIsLoading(false);
    }
  }, []);
  const refresh = useCallback(() => load(false), [load]);

  useEffect(() => {
    if (!isReady) return;
    void refresh();
    loadFunctions().then(setFunctions, (e: unknown) => logger.warn('Could not load SQL functions for completion:', e));
    // Another tab may have changed the schema while this one was in the background
    const refreshWhenVisible = () => {
      if (document.visibilityState === 'visible') void load(true);
    };
    document.addEventListener('visibilitychange', refreshWhenVisible);
    return () => document.removeEventListener('visibilitychange', refreshWhenVisible);
  }, [isReady, load, refresh]);

  return { tables, functions, isLoaded, isLoading, error, refresh };
}

'use client';

import React, { useEffect, useState } from 'react';
import { useDuckDB } from '@/contexts/DuckDBContext';
import { cn, formatDuration } from '@/lib/utils';

interface EditorStatusProps {
  /** `performance.now()` at the start of the running query, null while none runs */
  runningSince: number | null;
}

/** What the database is busy with or has a problem with. The status bar shows the rest. */
export const EditorStatus: React.FC<EditorStatusProps> = ({ runningSince }) => {
  const { hasWriteAccess, initializationStage, loadingProgress, multiTabStatus } = useDuckDB();

  if (runningSince !== null) return <Status isBusy>Running <ElapsedTime since={runningSince} /></Status>;
  if (initializationStage === 'loading') return <Status isBusy>{loadingProgress?.message ?? 'Loading database engine…'}</Status>;
  if (!hasWriteAccess) return <Status isError>Changes are not stored</Status>;
  if (multiTabStatus?.isReconnecting) return <Status isBusy>Reconnecting to the database…</Status>;
  return null;
};

const Status: React.FC<{ isBusy?: boolean; isError?: boolean; children: React.ReactNode }> = ({ isBusy, isError, children }) => (
  <span role="status" className={cn('flex items-center whitespace-nowrap text-xs', isError ? 'text-red-600 dark:text-red-400' : 'text-blue-600 dark:text-blue-400')}>
    {isBusy && <span className="mr-2 h-3 w-3 animate-spin rounded-full border-b-2 border-current" />}
    <span>{children}</span>
  </span>
);

const ElapsedTime: React.FC<{ since: number }> = ({ since }) => {
  const [now, setNow] = useState(since);
  useEffect(() => {
    const interval = setInterval(() => setNow(performance.now()), 100);
    return () => clearInterval(interval);
  }, []);
  // Quick queries finish before a changing number would be readable
  return now - since < 500 ? <>…</> : <span className="tabular-nums">{formatDuration(now - since)}</span>;
};

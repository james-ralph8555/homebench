'use client';

import React, { useEffect, useState } from 'react';
import { useDuckDB } from '@/contexts/DuckDBContext';
import { cn, formatDuration } from '@/lib/utils';

interface EditorStatusProps {
  /** `performance.now()` at the start of the running query, null while none runs */
  runningSince: number | null;
  /** Shown instead of the usual status for a while after startup */
  restoreMessage: string;
}

/** One line on what the database is doing, most important first. */
export const EditorStatus: React.FC<EditorStatusProps> = ({ runningSince, restoreMessage }) => {
  const { hasWriteAccess, initializationStage, isSaving, isTyping, loadingProgress, multiTabStatus } = useDuckDB();

  if (runningSince !== null) {
    return <Status tone="busy">Running <ElapsedTime since={runningSince} /></Status>;
  }
  if (initializationStage === 'loading') return <Status tone="busy">{loadingProgress?.message ?? 'Loading database engine...'}</Status>;
  if (restoreMessage) return <Status tone="info">{restoreMessage}</Status>;
  if (!hasWriteAccess) return <Status tone="error">Changes in this tab are not saved</Status>;
  if (isSaving) return <Status tone="busy">Saving…</Status>;
  if (multiTabStatus?.isReconnecting) return <Status tone="busy">Reconnecting to database - don&apos;t close this tab</Status>;
  const connections = multiTabStatus?.role === 'leader' ? multiTabStatus.activeConnections ?? 0 : 0;
  if (connections > 0) return <Status tone="info">Database active - {connections} {connections === 1 ? 'tab' : 'tabs'} connected</Status>;
  if (isTyping) return <Status tone="info">Saving…</Status>;
  return <Status tone="ok">All changes saved</Status>;
};

const TONES = {
  busy: 'text-blue-600 dark:text-blue-400',
  info: 'text-blue-600 dark:text-blue-400',
  ok: 'text-green-600 dark:text-green-400',
  error: 'text-red-600 dark:text-red-400',
};

const Status: React.FC<{ tone: keyof typeof TONES; children: React.ReactNode }> = ({ tone, children }) => (
  <span role="status" className={cn('flex items-center text-xs', TONES[tone])}>
    {tone === 'busy' && <span className="mr-2 h-3 w-3 animate-spin rounded-full border-b-2 border-current" />}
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

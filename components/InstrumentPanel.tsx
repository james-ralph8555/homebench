'use client';

import React, { useEffect, useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { useDuckDB } from '@/contexts/DuckDBContext';
import { useMemoryUsage } from '@/hooks/useMemoryUsage';
import { DuckDBManager } from '@/lib/duckdbManager';
import { getDatabaseFileSize } from '@/lib/opfsUtils';
import { isBlockingOtherServers } from '@/lib/otherServers';
import { toast } from '@/lib/toast';
import { cn, formatBytes, toErrorMessage } from '@/lib/utils';
import { MemoryUsageBar } from './MemoryUsageBar';
import { GitHubIcon } from './icons';
import { Button } from './ui/Button';
import { Separator } from './ui/Separator';
import { Switch } from './ui/Switch';

const SIZE_INTERVAL_MS = 5000;

interface InstrumentPanelProps {
  theme: 'light' | 'dark';
  onThemeToggle: () => void;
}

/** The status bar of large screens: where the data is, whether it is saved, and memory use. */
export const InstrumentPanel: React.FC<InstrumentPanelProps> = ({ theme, onThemeToggle }) => {
  const [showMemoryDetails, setShowMemoryDetails] = useState(false);
  const memoryUsage = useMemoryUsage();

  return (
    <div className="fixed bottom-0 left-0 right-0 z-50 hidden border-t bg-background/95 backdrop-blur-sm lg:block">
      <div className="flex h-8 items-center justify-between gap-6 whitespace-nowrap px-6 text-xs">
        <div className="flex min-w-0 items-center gap-4">
          <StorageStatus />
          <SaveStatus />
          <OtherServersStatus />
        </div>

        <div className="flex shrink-0 items-center gap-4">
          {memoryUsage && (
            <div className="relative flex cursor-help items-center gap-2" onMouseEnter={() => setShowMemoryDetails(true)} onMouseLeave={() => setShowMemoryDetails(false)}>
              <span className="text-muted-foreground">Memory</span>
              <div className="h-2 w-8 rounded-full bg-muted">
                <div className="h-2 rounded-full bg-blue-500" style={{ width: `${memoryUsage.percentage}%` }} />
              </div>
              {showMemoryDetails && (
                <div className="absolute bottom-full right-0 z-10 mb-2 min-w-64 rounded-lg border bg-popover p-3 shadow-lg">
                  <MemoryUsageBar />
                </div>
              )}
            </div>
          )}
          <Separator orientation="vertical" className="h-4" />
          <label className="flex cursor-pointer items-center gap-1">
            <span className="text-muted-foreground">Dark theme</span>
            <Switch checked={theme === 'dark'} onCheckedChange={onThemeToggle} className="scale-75" />
          </label>
          <Separator orientation="vertical" className="h-4" />
          <a
            href="https://github.com/james-ralph8555/homebench"
            target="_blank"
            rel="noreferrer"
            title="Open project on GitHub"
            aria-label="Open project on GitHub"
            className="text-muted-foreground transition-colors hover:text-foreground"
          >
            <GitHubIcon size={16} />
          </a>
        </div>
      </div>
    </div>
  );
};

/** Where the data is, and whether it will still be there tomorrow. */
const StorageStatus: React.FC = () => {
  const { hasWriteAccess, initializationStage, isReady, multiTabStatus } = useDuckDB();
  const [size, setSize] = useState<number | null>(null);
  const [isTakingOver, setIsTakingOver] = useState(false);

  useEffect(() => {
    if (!isReady) return;
    const update = () => getDatabaseFileSize().then(setSize);
    void update();
    const interval = setInterval(update, SIZE_INTERVAL_MS);
    return () => clearInterval(interval);
  }, [isReady]);

  // The context notices the new role by itself
  const takeOver = async () => {
    setIsTakingOver(true);
    try {
      await DuckDBManager.getInstance().requestLeadership();
    } catch (error) {
      toast({ variant: 'error', title: 'Could not open the database in this window', description: toErrorMessage(error) });
    } finally {
      setIsTakingOver(false);
    }
  };

  if (initializationStage === 'error') return <Status color="bg-red-500">The database could not be opened</Status>;
  if (!isReady) return <Status color="bg-muted-foreground">Starting…</Status>;
  const stored = size === null ? '' : ` · ${formatBytes(size)}`;
  if (multiTabStatus?.role === 'client') {
    return (
      <>
        <Status color="bg-green-500" title="All windows work with the same tables. Queries of this one run in the window that opened the database first.">
          Shared with another window{stored}
        </Status>
        <Button size="sm" variant="outline" onClick={takeOver} disabled={isTakingOver} title="Queries then no longer depend on the other window" className="h-5 px-2 text-xs">
          {isTakingOver ? 'Moving…' : 'Run queries here'}
        </Button>
      </>
    );
  }
  if (!hasWriteAccess) {
    return <Status color="bg-red-500" title="This browser does not let the page store files. Private windows often do not.">Not stored: data is lost when this window closes</Status>;
  }
  return <Status color="bg-green-500" title="Nothing is uploaded. Settings offers a backup.">Stored in this browser{stored}</Status>;
};

const Status: React.FC<{ color: string; title?: string; children: React.ReactNode }> = ({ color, title, children }) => (
  <div className="flex min-w-0 items-center gap-2" title={title}>
    <span className={cn('h-2 w-2 shrink-0 rounded-full', color)} />
    <span className="truncate font-medium">{children}</span>
  </div>
);

const OtherServersStatus: React.FC = () => {
  const { isReady } = useDuckDB();
  if (!isReady || !isBlockingOtherServers()) return null;
  return (
    <span className="flex items-center gap-1 text-muted-foreground" title="Your browser refuses to contact any server but this one. You can change that in the settings.">
      <ShieldCheck className="h-3.5 w-3.5" /> Other servers blocked
    </span>
  );
};

const SaveStatus: React.FC = () => {
  const { hasWriteAccess, isReady, isSaving, isTyping, lastCommitTime } = useDuckDB();
  if (!isReady || !hasWriteAccess) return null;
  const time = lastCommitTime?.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return (
    <span role="status" className="text-muted-foreground">
      {isSaving || isTyping ? 'Saving…' : `All changes saved${time ? `, last at ${time}` : ''}`}
    </span>
  );
};

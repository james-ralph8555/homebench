'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { Download, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/Dialog';
import { Input } from '@/components/ui/Input';
import { Switch } from '@/components/ui/Switch';
import { useDuckDB } from '@/contexts/DuckDBContext';
import { downloadBackup } from '@/lib/backup';
import { confirmAction } from '@/lib/confirm';
import { deleteEverything, dropAllTables } from '@/lib/deleteData';
import { logger } from '@/lib/logger';
import { getDatabaseFileSize, listOpfsFiles } from '@/lib/opfsUtils';
import { blockOtherServers, isBlockingOtherServers } from '@/lib/otherServers';
import { isStorageProtected, protectStorage } from '@/lib/persistentStorage';
import { toast } from '@/lib/toast';
import { formatBytes, toErrorMessage } from '@/lib/utils';
import { MemoryUsageBar } from './MemoryUsageBar';

const REPOSITORY = 'https://github.com/james-ralph8555/homebench';

interface SettingsModalProps {
  onClose: () => void;
  theme: 'light' | 'dark';
  onThemeToggle: () => void;
  useWebGL: boolean;
  onWebGLToggle: () => void;
  chartRowLimit: number;
  onChartRowLimitChange: (limit: number) => void;
  onTablesDeleted: () => void;
}

interface StorageState {
  /** Null while there is no database file */
  databaseSize: number | null;
  /** What this site can still store, null if the browser does not tell */
  freeSpace: number | null;
  isProtected: boolean;
  files: Awaited<ReturnType<typeof listOpfsFiles>>;
}

async function readStorageState(): Promise<StorageState> {
  const [databaseSize, estimate, isProtected, files] = await Promise.all([
    getDatabaseFileSize(), navigator.storage?.estimate?.(), isStorageProtected(), listOpfsFiles(),
  ]);
  const { quota, usage = 0 } = estimate ?? {};
  return { databaseSize, freeSpace: quota === undefined ? null : quota - usage, isProtected, files };
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  onClose, theme, onThemeToggle, useWebGL, onWebGLToggle, chartRowLimit, onChartRowLimitChange, onTablesDeleted,
}) => {
  const { initializationStage, hasWriteAccess, multiTabStatus, capabilityMode, capabilityReport } = useDuckDB();
  const [storage, setStorage] = useState<StorageState | null>(null);
  const [isProtectionDeclined, setIsProtectionDeclined] = useState(false);
  /** What is being done; everything else waits for it */
  const [busy, setBusy] = useState<'backup' | 'tables' | 'everything' | null>(null);

  const refresh = useCallback(() => {
    readStorageState().then(setStorage, (error) => logger.warn('Could not read the state of the storage:', error));
  }, []);
  useEffect(refresh, [refresh]);

  const run = async (task: NonNullable<typeof busy>, failure: string, work: () => Promise<void>) => {
    setBusy(task);
    try {
      await work();
    } catch (error) {
      toast({ variant: 'error', title: failure, description: toErrorMessage(error) });
    } finally {
      setBusy(null);
      refresh();
    }
  };

  const protect = async () => {
    setIsProtectionDeclined(!(await protectStorage()));
    refresh();
  };

  const toggleOtherServers = async (isBlocking: boolean) => {
    const isConfirmed = hasWriteAccess || await confirmAction({
      title: 'Reload HomeBench?',
      description: 'This browser does not let HomeBench store anything, so all tables are lost.',
      action: 'Reload',
    });
    if (!isConfirmed) return;
    try {
      blockOtherServers(isBlocking);
    } catch (error) {
      toast({ variant: 'error', title: 'Could not save the setting', description: toErrorMessage(error) });
    }
  };

  const deleteTables = async () => {
    const isConfirmed = await confirmAction({
      title: 'Delete all tables?',
      description: 'All tables and views are deleted for good. Saved queries and the dashboard stay.',
      action: 'Delete all tables',
    });
    if (!isConfirmed) return;
    await run('tables', 'Could not delete the tables', async () => {
      await dropAllTables();
      onTablesDeleted();
      toast({ variant: 'success', title: 'Deleted all tables' });
    });
  };

  const deleteAll = async () => {
    const isConfirmed = await confirmAction({
      title: 'Delete everything?',
      description: 'All tables, saved queries, charts, recent queries and settings are deleted for good, in all windows.',
      action: 'Delete everything',
    });
    if (isConfirmed) await run('everything', 'Could not delete everything', deleteEverything);
  };

  const stored = storage?.databaseSize ?? null;

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent aria-describedby={undefined} className="flex max-h-[90vh] max-w-xl flex-col">
        <DialogHeader>
          <DialogTitle>Settings</DialogTitle>
        </DialogHeader>

        <div className="-mx-6 min-h-0 space-y-6 overflow-y-auto px-6">
          <Section title="Appearance">
            <Setting label="Dark theme">
              {(id) => <Switch id={id} checked={theme === 'dark'} onCheckedChange={onThemeToggle} />}
            </Setting>
            <Setting label="Draw charts with the graphics card" hint="Faster with many points. Turn it off if scatter charts stay empty.">
              {(id) => <Switch id={id} checked={useWebGL} onCheckedChange={onWebGLToggle} />}
            </Setting>
            <Setting label="Most points in a chart" hint="Charts with more rows show a random sample or the largest groups.">
              {(id) => (
                <Input
                  id={id}
                  type="number"
                  min={1}
                  defaultValue={chartRowLimit}
                  onChange={(event) => {
                    const limit = parseInt(event.target.value, 10);
                    // Keep the last valid limit while the field is empty
                    if (limit > 0) onChartRowLimitChange(limit);
                  }}
                  className="h-8 w-28 text-right"
                />
              )}
            </Setting>
          </Section>

          <Section title="Your data">
            <p className="text-sm text-muted-foreground">
              Everything stays in this browser on this device. Nothing is uploaded, and nobody else has a copy.
            </p>
            <Setting
              label="Block other servers"
              hint="Your browser then refuses to contact any server but this one. Importing from a URL and queries that read one stop working. All HomeBench windows reload."
            >
              {(id) => <Switch id={id} checked={isBlockingOtherServers()} onCheckedChange={(isOn) => void toggleOtherServers(isOn)} />}
            </Setting>
            {storage && (
              <>
                <Setting label="Database">
                  {() => (
                    <span className="text-sm text-muted-foreground">
                      {stored === null ? 'Nothing stored yet' : formatBytes(stored)}
                      {storage.freeSpace !== null && `, ${formatBytes(storage.freeSpace)} free`}
                    </span>
                  )}
                </Setting>
                {stored !== null && (
                  <Setting
                    label="Protected from clean-up"
                    hint={storage.isProtected
                      ? 'The browser keeps the data even when the disk is full. Clearing the browser data still deletes it.'
                      : isProtectionDeclined
                        ? 'The browser declined. It usually agrees once you have used this page for a while or bookmarked it.'
                        : 'The browser may delete the data when the disk is full.'}
                  >
                    {() => storage.isProtected
                      ? <span className="text-sm text-green-600 dark:text-green-400">Yes</span>
                      : <Button size="sm" variant="outline" onClick={protect}>Protect</Button>}
                  </Setting>
                )}
              </>
            )}
            <Setting label="Backup" hint="One file with all tables, saved queries, charts and query tabs. Import it like any other file to get them back. Every DuckDB can open it.">
              {() => (
                <Button size="sm" variant="outline" disabled={busy !== null || stored === null} onClick={() => run('backup', 'Could not create the backup', downloadBackup)}>
                  <Download className="mr-2 h-4 w-4" /> {busy === 'backup' ? 'Preparing…' : 'Download'}
                </Button>
              )}
            </Setting>
          </Section>

          <Section title="Delete">
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" disabled={busy !== null || stored === null} onClick={deleteTables} className="text-red-600 hover:text-red-600 dark:text-red-400 dark:hover:text-red-400">
                <Trash2 className="mr-2 h-4 w-4" /> {busy === 'tables' ? 'Deleting…' : 'All tables'}
              </Button>
              <Button size="sm" variant="outline" disabled={busy !== null} onClick={deleteAll} className="text-red-600 hover:text-red-600 dark:text-red-400 dark:hover:text-red-400">
                <Trash2 className="mr-2 h-4 w-4" /> {busy === 'everything' ? 'Deleting…' : 'Everything'}
              </Button>
            </div>
          </Section>

          <details className="text-sm">
            <summary className="cursor-pointer text-muted-foreground hover:text-foreground">Technical details</summary>
            <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs">
              <Detail term="Database engine">{{ not_started: 'Not started', loading: 'Loading', ready: 'Ready', error: 'Failed to start' }[initializationStage]}</Detail>
              <Detail term="Runs in">{multiTabStatus?.role === 'client' ? 'Another window' : 'This window'}</Detail>
              <Detail term="Storage">{hasWriteAccess ? 'Origin private file system (OPFS)' : 'Memory only'}</Detail>
              <Detail term="Browser features">
                {capabilityMode === 'full' ? 'All available' : `Missing: ${[...capabilityReport.missingRequired, ...capabilityReport.missingOptional].join(', ')}`}
              </Detail>
              {storage && storage.files.length > 0 && (
                <Detail term="Files">
                  {storage.files.map(({ name, size }) => <span key={name} className="block font-mono">{name} ({formatBytes(size)})</span>)}
                </Detail>
              )}
              <Detail term="Memory"><MemoryUsageBar /></Detail>
            </dl>
          </details>

          <div className="space-y-1 border-t pt-4 text-sm text-muted-foreground">
            <p>Questions or problems? See the <Link href={REPOSITORY}>documentation</Link> or <Link href={`${REPOSITORY}/issues`}>open an issue</Link> on GitHub.</p>
            <Version />
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
};

/** Which code this is. The version is the commit, which `next.config.js` puts into the page. */
const Version: React.FC = () => {
  const version = document.querySelector<HTMLMetaElement>('meta[name="version"]')?.content ?? '';
  const [, commit, changes] = /^([0-9a-f]{40})(-changed)?$/.exec(version) ?? [];
  if (!commit) return null;
  return (
    <p>
      This is version <Link href={`${REPOSITORY}/tree/${commit}`}>{commit.slice(0, 7)}</Link>{changes && ' with changes'} of the public code. You can <Link href={`${REPOSITORY}#is-this-the-code-on-github`}>check that yourself</Link>.
    </p>
  );
};

const Section: React.FC<{ title: string; children: React.ReactNode }> = ({ title, children }) => (
  <section className="space-y-3">
    <h3 className="font-medium">{title}</h3>
    {children}
  </section>
);

/** A setting with its control on the right. `children` gets the id its label points to. */
const Setting: React.FC<{ label: string; hint?: string; children: (id: string) => React.ReactNode }> = ({ label, hint, children }) => {
  const id = React.useId();
  return (
    <div className="flex items-center justify-between gap-4">
      <div className="min-w-0">
        <label htmlFor={id} className="text-sm">{label}</label>
        {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      </div>
      <div className="shrink-0">{children(id)}</div>
    </div>
  );
};

const Detail: React.FC<{ term: string; children: React.ReactNode }> = ({ term, children }) => (
  <>
    <dt className="text-muted-foreground">{term}</dt>
    <dd className="min-w-0">{children}</dd>
  </>
);

const Link: React.FC<{ href: string; children: React.ReactNode }> = ({ href, children }) => (
  <a href={href} target="_blank" rel="noreferrer" className="underline hover:text-foreground">{children}</a>
);

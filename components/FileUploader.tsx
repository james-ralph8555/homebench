'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, CircleAlert, Combine, FileUp, Link, LoaderCircle, Sparkles, X } from 'lucide-react';
import { useDuckDB } from '@/contexts/DuckDBContext';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Label } from '@/components/ui/Label';
import { Switch } from '@/components/ui/Switch';
import type { DataImport, ImportJob } from '@/hooks/useDataImport';
import type { RestoredWorkspace } from '@/lib/backup';
import { findCombination, SOURCE_COLUMN, type Combination } from '@/lib/combineTables';
import { ACCEPTED_FILES, dataFormat } from '@/lib/dataFormats';
import type { ImportedTable } from '@/lib/dataImport';
import { logger } from '@/lib/logger';
import { isBlockingOtherServers } from '@/lib/otherServers';
import type { CatalogTable } from '@/lib/schemaCatalog';
import { toast } from '@/lib/toast';
import { cn, formatRowCount, toErrorMessage } from '@/lib/utils';
import { ImportReviewPanel } from './ImportReviewPanel';

interface FileUploaderProps {
  imports: DataImport;
  tables: readonly CatalogTable[];
  onPreview: (tableName: string) => void;
  onQuery: (tableName: string) => void;
  onVisualize: (tableName: string) => void;
}

export const FileUploader: React.FC<FileUploaderProps> = ({ imports, tables, onPreview, onQuery, onVisualize }) => {
  const { isReady, initializationStage } = useDuckDB();
  const { importFiles, importText, importUrl, importSampleData, jobs: allJobs, reviews, finishReview, isReviewing, setIsReviewing, adjust, combine } = imports;
  const [address, setAddress] = useState('');
  const [dismissed, setDismissed] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const isUrlBlocked = isReady && isBlockingOtherServers();

  // Paste files, or cells copied from a spreadsheet, anywhere on this page
  useEffect(() => {
    if (!isReady) return;
    const handlePaste = (event: ClipboardEvent) => {
      const target = event.target;
      if (target instanceof HTMLElement && target.closest('input, textarea, [contenteditable="true"]')) return;
      const files = Array.from(event.clipboardData?.files ?? []);
      const text = event.clipboardData?.getData('text/plain') ?? '';
      if (files.length > 0) importFiles(files);
      else if (text.trim()) importText(text);
      else return;
      event.preventDefault();
    };
    window.addEventListener('paste', handlePaste);
    return () => window.removeEventListener('paste', handlePaste);
  }, [isReady, importFiles, importText]);

  const handleUrlSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    importUrl(address.trim());
    setAddress('');
  };

  const review = reviews[0];
  const takenNames = useMemo(() => new Set(tables.map(({ name }) => name.toLowerCase())), [tables]);

  // Tables can be deleted after they were imported, here or in another window
  const jobs = useMemo(() => {
    const names = new Set(tables.map(({ name }) => name));
    return allJobs.map((job) => ({ ...job, tables: job.tables.filter(({ name }) => names.has(name)) }))
      .filter((job) => job.status !== 'done' || job.tables.length > 0 || job.restored);
  }, [allJobs, tables]);
  const isImporting = jobs.some(({ status }) => status === 'queued' || status === 'running');
  const [combination, setCombination] = useState<Combination | null>(null);
  useEffect(() => {
    let isCurrent = true;
    setCombination(null);
    if (isImporting) return;
    findCombination(jobs.flatMap((job) => job.tables.map(({ name }) => name)), tables).then(
      (found) => { if (isCurrent) setCombination(found); },
      (error) => logger.warn('Could not compare the imported tables:', error)
    );
    return () => { isCurrent = false; };
  }, [isImporting, jobs, tables]);
  const combinationKey = combination && JSON.stringify([combination.parts.map(({ name }) => name), combination.target?.name]);

  return (
    <div className="space-y-4">
      <div className="grid gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <button
          type="button"
          disabled={!isReady}
          onClick={() => fileInputRef.current?.click()}
          className="flex min-h-44 flex-col items-center justify-center gap-2 rounded-lg border-2 border-dashed p-6 text-center transition-colors enabled:hover:border-foreground/40 enabled:hover:bg-accent/40 disabled:opacity-60"
        >
          <FileUp className="h-7 w-7 text-muted-foreground" />
          <span className="font-medium">
            {isReady ? 'Drop files anywhere, or click to choose'
              : initializationStage === 'error' ? 'The database failed to start. Reload the page to try again.'
              : 'Starting the database…'}
          </span>
          <span className="text-sm text-muted-foreground">
            CSV, TSV, Parquet, JSON, Excel or a DuckDB database. You can also paste cells from a spreadsheet.
          </span>
        </button>
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept={ACCEPTED_FILES}
          className="hidden"
          onChange={(event) => {
            importFiles(Array.from(event.target.files ?? []));
            // Lets the same file be chosen again
            event.target.value = '';
          }}
        />

        <div className="flex flex-col justify-between gap-4 rounded-lg border p-4">
          <form onSubmit={handleUrlSubmit} className="space-y-1.5">
            <Label htmlFor="import-url">Import from a URL</Label>
            <div className="flex gap-2">
              <Input
                id="import-url"
                value={address}
                onChange={(event) => setAddress(event.target.value)}
                placeholder="https://example.com/data.parquet"
                inputMode="url"
                disabled={isUrlBlocked}
                className="h-9"
              />
              <Button type="submit" variant="secondary" disabled={!isReady || !address.trim()}>
                <Link className="h-4 w-4" /> Import
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">
              {isUrlBlocked ? 'Other servers are blocked. You can allow them in the settings.' : 'Your browser downloads the file directly from that server.'}
            </p>
          </form>
          <div className="flex items-center justify-between gap-3">
            <div>
              <p className="text-sm font-medium">No data at hand?</p>
              <p className="text-xs text-muted-foreground">Explore with 5,000 generated café orders.</p>
            </div>
            <Button variant="secondary" onClick={importSampleData} disabled={!isReady}>
              <Sparkles className="h-4 w-4" /> Load sample data
            </Button>
          </div>
          <div className="flex items-center justify-between gap-3 border-t pt-3">
            <Label htmlFor="review-files" className="font-normal">Look at files before importing them</Label>
            <Switch id="review-files" checked={isReviewing} onCheckedChange={setIsReviewing} />
          </div>
        </div>
      </div>

      {review && (
        <ImportReviewPanel
          key={review.id}
          review={review}
          waiting={reviews.length - 1}
          takenNames={takenNames}
          onImport={(options) => finishReview(review, options)}
          onCancel={() => finishReview(review, null)}
        />
      )}

      {combination && combinationKey !== dismissed && !review && (
        <CombinationForm
          key={combinationKey}
          combination={combination}
          takenNames={takenNames}
          onCombine={async (name) => {
            await combine(combination, name);
            onPreview(name);
          }}
          onDismiss={() => setDismissed(combinationKey)}
        />
      )}

      {jobs.length > 0 && (
        <ul className="divide-y rounded-lg border" aria-label="Imports">
          {jobs.map((job) => (
            <ImportRow key={job.id} job={job} onPreview={onPreview} onQuery={onQuery} onVisualize={onVisualize} onAdjust={(table) => adjust(job, table)} />
          ))}
        </ul>
      )}
    </div>
  );
};

interface CombinationFormProps {
  combination: Combination;
  takenNames: ReadonlySet<string>;
  onCombine: (name: string) => Promise<void>;
  onDismiss: () => void;
}

/** Offers to put tables with the same columns into one. */
const CombinationForm: React.FC<CombinationFormProps> = ({ combination: { parts, target, name: suggestedName }, takenNames, onCombine, onDismiss }) => {
  const [name, setName] = useState(suggestedName);
  const [isWorking, setIsWorking] = useState(false);
  const isTaken = !target && takenNames.has(name.trim().toLowerCase()) && !parts.some((table) => table.name.toLowerCase() === name.trim().toLowerCase());
  // Its own parts go, but only after the new table was made
  const isPart = parts.some((table) => table.name.toLowerCase() === name.trim().toLowerCase());

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setIsWorking(true);
    try {
      await onCombine(name.trim());
      toast({ variant: 'success', title: target ? `Added to ${target.name}` : `Combined ${parts.length} tables into ${name.trim()}` });
    } catch (error) {
      toast({ variant: 'error', title: 'Could not combine the tables', description: toErrorMessage(error) });
      setIsWorking(false);
    }
  };

  return (
    <form onSubmit={submit} className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-blue-500/40 bg-blue-500/5 px-3 py-2.5" aria-label="Combine tables">
      <Combine className="h-4 w-4 shrink-0 text-blue-600 dark:text-blue-400" />
      <div className="min-w-60 flex-1 text-sm">
        <p className="font-medium">
          {target ? `${parts.length === 1 ? parts[0].name : `These ${parts.length} tables`} ${parts.length === 1 ? 'has' : 'have'} the same columns as ${target.name}`
            : `${parts.length} of these tables have the same columns`}
        </p>
        <p className="text-xs text-muted-foreground">
          {target ? `Add ${parts.length === 1 ? 'its' : 'their'} rows there. Rows added from the same file before are replaced.`
            : `Put them into one table. The column ${SOURCE_COLUMN} says where each row is from.`}
        </p>
      </div>
      {!target && (
        <Input value={name} onChange={(event) => setName(event.target.value)} aria-label="Name of the combined table" aria-invalid={isTaken || isPart} title={isTaken || isPart ? 'This name is in use' : undefined} className="h-8 w-48 aria-[invalid=true]:border-red-500 md:text-sm" />
      )}
      <Button type="submit" size="sm" disabled={isWorking || !name.trim() || isTaken || isPart}>
        {isWorking && <LoaderCircle className="h-3.5 w-3.5 animate-spin" />} {target ? `Add to ${target.name}` : 'Combine'}
      </Button>
      <Button type="button" size="icon" variant="ghost" className="h-7 w-7" onClick={onDismiss} title="Keep them apart" aria-label="Keep the tables apart"><X className="h-4 w-4" /></Button>
    </form>
  );
};

interface ImportRowProps extends Pick<FileUploaderProps, 'onPreview' | 'onQuery' | 'onVisualize'> {
  job: ImportJob;
  onAdjust: (table?: ImportedTable) => void;
}

const isAdjustable = ({ origin }: ImportJob) => origin !== undefined && dataFormat(origin.file.name) !== 'duckdb' && dataFormat(origin.file.name) !== null;

const ImportRow: React.FC<ImportRowProps> = ({ job, onPreview, onQuery, onVisualize, onAdjust }) => (
  <li className="space-y-1 px-3 py-2 text-sm">
    {job.status !== 'done' && (
      <div className="flex items-start gap-2">
        {job.status === 'error'
          ? <CircleAlert className="mt-0.5 h-4 w-4 shrink-0 text-red-600 dark:text-red-400" />
          : <LoaderCircle className={cn('mt-0.5 h-4 w-4 shrink-0 text-muted-foreground', job.status === 'running' && 'animate-spin')} />}
        <div className="min-w-0 flex-1">
          <span className="break-all font-medium">{job.label}</span>
          <p className={cn('whitespace-pre-line break-words text-xs', job.status === 'error' ? 'text-red-600 dark:text-red-400' : 'text-muted-foreground')}>
            {job.detail ?? (job.status === 'queued' ? 'Waiting' : 'Importing')}
          </p>
        </div>
        {job.status === 'error' && isAdjustable(job) && <Button size="sm" variant="outline" onClick={() => onAdjust()}>Change settings</Button>}
      </div>
    )}
    {job.restored && <RestoredNotice label={job.label} restored={job.restored} />}
    {job.tables.map((table) => (
      <div key={table.name} className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Check className="h-4 w-4 shrink-0 text-green-600 dark:text-green-400" />
        <span className="font-medium">{table.name}</span>
        <span className="min-w-0 flex-1 text-xs text-muted-foreground">
          {table.rowCount !== undefined && `${formatRowCount(table.rowCount)} `}
          {job.isAddition ? 'extended by' : table.replaced ? 'replaced from' : 'from'} <span className="break-all">{job.label}</span>{table.sheet !== undefined && !job.label.endsWith(`(${table.sheet})`) && ` (${table.sheet})`}
          {table.notes.map((note) => <span key={note} className="block">{note}</span>)}
          {table.warnings.map((warning) => (
            <span key={warning} className="block text-amber-700 dark:text-amber-400">{warning}</span>
          ))}
        </span>
        <span className="flex gap-1">
          {isAdjustable(job) && <Button size="sm" variant="ghost" onClick={() => onAdjust(table)} title="Change names, types and how the file is read">Adjust</Button>}
          <Button size="sm" variant="ghost" onClick={() => onPreview(table.name)}>Preview</Button>
          <Button size="sm" variant="ghost" onClick={() => onQuery(table.name)}>Query</Button>
          <Button size="sm" variant="ghost" onClick={() => onVisualize(table.name)}>Chart</Button>
        </span>
      </div>
    ))}
  </li>
);

const RestoredNotice: React.FC<{ label: string; restored: RestoredWorkspace }> = ({ label, restored: { queries, charts, tabs } }) => {
  const counted = (count: number, one: string, many: string) => (count > 0 ? [`${count} ${count === 1 ? one : many}`] : []);
  const parts = [...counted(queries, 'saved query', 'saved queries'), ...counted(charts, 'chart', 'charts'), ...counted(tabs.length, 'query tab', 'query tabs')];
  return (
    <div className="flex items-center gap-3">
      <Check className="h-4 w-4 shrink-0 text-green-600 dark:text-green-400" />
      <span><span className="font-medium">Restored {label}</span> <span className="text-xs text-muted-foreground">{parts.length > 0 ? `with ${parts.join(', ')}` : 'Its queries and charts were all here already'}</span></span>
    </div>
  );
};

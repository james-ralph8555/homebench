'use client';

import React, { useEffect, useRef, useState } from 'react';
import { Check, CircleAlert, FileUp, Link, LoaderCircle, Sparkles } from 'lucide-react';
import { useDuckDB } from '@/contexts/DuckDBContext';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Label } from '@/components/ui/Label';
import { Switch } from '@/components/ui/Switch';
import type { DataImport, ImportJob } from '@/hooks/useDataImport';
import { ACCEPTED_FILES } from '@/lib/dataFormats';
import { cn, formatRowCount } from '@/lib/utils';
import { SchemaPreviewInline } from './SchemaPreviewInline';

interface FileUploaderProps {
  imports: DataImport;
  onPreview: (tableName: string) => void;
  onQuery: (tableName: string) => void;
  onVisualize: (tableName: string) => void;
}

export const FileUploader: React.FC<FileUploaderProps> = ({ imports, onPreview, onQuery, onVisualize }) => {
  const { isReady, initializationStage } = useDuckDB();
  const { importFiles, importText, importUrl, importSampleData, jobs, reviews, finishReview, reviewTypes, setReviewTypes } = imports;
  const [address, setAddress] = useState('');
  const fileInputRef = useRef<HTMLInputElement>(null);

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
                className="h-9"
              />
              <Button type="submit" variant="secondary" disabled={!isReady || !address.trim()}>
                <Link className="h-4 w-4" /> Import
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">Your browser downloads the file directly from that server.</p>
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
            <Label htmlFor="review-types" className="font-normal">Review column types before importing files</Label>
            <Switch id="review-types" checked={reviewTypes} onCheckedChange={setReviewTypes} />
          </div>
        </div>
      </div>

      {jobs.length > 0 && (
        <ul className="divide-y rounded-lg border" aria-label="Imports">
          {jobs.map((job) => (
            <ImportRow key={job.id} job={job} onPreview={onPreview} onQuery={onQuery} onVisualize={onVisualize} />
          ))}
        </ul>
      )}

      {review && (
        <SchemaPreviewInline
          key={review.id}
          file={review.file}
          onImport={(types) => finishReview(review, types)}
          onCancel={() => finishReview(review, null)}
        />
      )}
    </div>
  );
};

interface ImportRowProps extends Pick<FileUploaderProps, 'onPreview' | 'onQuery' | 'onVisualize'> {
  job: ImportJob;
}

const ImportRow: React.FC<ImportRowProps> = ({ job, onPreview, onQuery, onVisualize }) => (
  <li className="space-y-1 px-3 py-2 text-sm">
    {job.status !== 'done' && (
      <div className="flex items-start gap-2">
        {job.status === 'error'
          ? <CircleAlert className="mt-0.5 h-4 w-4 shrink-0 text-red-600 dark:text-red-400" />
          : <LoaderCircle className={cn('mt-0.5 h-4 w-4 shrink-0 text-muted-foreground', job.status === 'running' && 'animate-spin')} />}
        <div className="min-w-0">
          <span className="break-all font-medium">{job.label}</span>
          <p className={cn('whitespace-pre-line break-words text-xs', job.status === 'error' ? 'text-red-600 dark:text-red-400' : 'text-muted-foreground')}>
            {job.detail ?? (job.status === 'queued' ? 'Waiting' : 'Importing')}
          </p>
        </div>
      </div>
    )}
    {job.tables.map((table) => (
      <div key={table.name} className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Check className="h-4 w-4 shrink-0 text-green-600 dark:text-green-400" />
        <span className="font-medium">{table.name}</span>
        <span className="min-w-0 flex-1 text-xs text-muted-foreground">
          {table.rowCount !== undefined && `${formatRowCount(table.rowCount)} `}
          {table.replaced ? 'replaced from' : 'from'} <span className="break-all">{job.label}</span>
          {table.warnings.map((warning) => (
            <span key={warning} className="block text-amber-700 dark:text-amber-400">{warning}</span>
          ))}
        </span>
        <span className="flex gap-1">
          <Button size="sm" variant="ghost" onClick={() => onPreview(table.name)}>Preview</Button>
          <Button size="sm" variant="ghost" onClick={() => onQuery(table.name)}>Query</Button>
          <Button size="sm" variant="ghost" onClick={() => onVisualize(table.name)}>Chart</Button>
        </span>
      </div>
    ))}
  </li>
);

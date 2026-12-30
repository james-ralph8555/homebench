'use client';

import React, { useEffect, useMemo, useState } from 'react';
import type { Table as ArrowTable } from 'apache-arrow';
import { LoaderCircle } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Label } from '@/components/ui/Label';
import type { ImportReview } from '@/hooks/useDataImport';
import { formatCell, namedColumns } from '@/lib/arrowValues';
import { COLUMN_TYPES } from '@/lib/columnTypes';
import { dataFormat } from '@/lib/dataFormats';
import { registerDataFile, selectColumns, tableNameFor, toTableName, type ColumnChoice, type ImportOptions } from '@/lib/dataImport';
import { executeReadQuery } from '@/lib/durableOperations';
import { planImport, type ReadOptions } from '@/lib/importPlan';
import { asSubquery } from '@/lib/sqlText';
import { cn, toErrorMessage } from '@/lib/utils';

const SAMPLE_ROWS = 50;

const DELIMITERS = [
  { value: ',', label: 'Comma ,' },
  { value: ';', label: 'Semicolon ;' },
  { value: '\t', label: 'Tab' },
  { value: '|', label: 'Bar |' },
  { value: ' ', label: 'Space' },
];

/** A column with what was chosen for it */
interface ReviewedColumn extends ColumnChoice {
  detectedType: string;
  isIncluded: boolean;
}

interface Preview {
  /** Returns the rows of the file with the types they were detected to have */
  query: string;
  notes: string[];
  sample: ArrowTable;
}

const sampleOf = async (query: string) => (await executeReadQuery(`${query} LIMIT ${SAMPLE_ROWS}`)) as ArrowTable;

const FIELD = 'h-8 rounded-md border border-input bg-background px-2 text-sm';

interface ImportReviewPanelProps {
  review: ImportReview;
  /** How many more files wait for a review */
  waiting: number;
  /** Names that are in use, apart from the table this replaces */
  takenNames: ReadonlySet<string>;
  onImport: (options: ImportOptions) => void;
  onCancel: () => void;
}

/** Settings for reading a file, with a live sample of the table they lead to. */
export const ImportReviewPanel: React.FC<ImportReviewPanelProps> = ({ review, waiting, takenNames, onImport, onCancel }) => {
  const { file, sheet, replaces } = review;
  const format = dataFormat(file.name);
  const [registeredName, setRegisteredName] = useState<string | null>(null);
  const [read, setRead] = useState<ReadOptions>({ sheet });
  const [preview, setPreview] = useState<Preview | null>(null);
  const [columns, setColumns] = useState<ReviewedColumn[]>([]);
  const [converted, setConverted] = useState<{ sample: ArrowTable; columns: ReviewedColumn[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isReading, setIsReading] = useState(true);
  const [tableName, setTableName] = useState(replaces ?? tableNameFor(file.name) + (sheet === undefined ? '' : `_${toTableName(sheet)}`));

  // DuckDB can read the file for as long as this is open
  useEffect(() => {
    let isOpen = true;
    const registering = registerDataFile(file);
    registering.then(
      ({ name }) => { if (isOpen) setRegisteredName(name); },
      (e: unknown) => {
        setError(toErrorMessage(e));
        setIsReading(false);
      }
    );
    return () => {
      isOpen = false;
      void registering.then(({ release }) => release(), () => {});
    };
  }, [file]);

  useEffect(() => {
    if (!registeredName) return;
    let isCurrent = true;
    setIsReading(true);
    const load = async () => {
      const { query, notes } = await planImport(registeredName, file, read);
      const described = (await executeReadQuery(`DESCRIBE ${query}`)) as ArrowTable;
      const sample = await sampleOf(query);
      if (!isCurrent) return;
      setPreview({ query, notes, sample });
      // Choices are kept for columns that are still there
      setColumns((previous) => described.toArray().map((row): ReviewedColumn => {
        const source = String(row.column_name);
        const detectedType = String(row.column_type);
        return { ...(previous.find((column) => column.source === source) ?? { source, name: source, type: null, isIncluded: true }), detectedType };
      }));
      setError(null);
    };
    load()
      .catch((e: unknown) => { if (isCurrent) setError(toErrorMessage(e).split(registeredName).join(file.name)); })
      .finally(() => { if (isCurrent) setIsReading(false); });
    return () => { isCurrent = false; };
  }, [registeredName, file, read]);

  const included = useMemo(() => columns.filter(({ isIncluded }) => isIncluded), [columns]);
  // Only types change what the sample shows
  const typeKey = JSON.stringify(included.map(({ source, type }) => [source, type]));
  useEffect(() => {
    if (!preview || included.length === 0) return;
    let isCurrent = true;
    selectColumns(`FROM ${asSubquery(preview.query)} LIMIT ${SAMPLE_ROWS}`, included.map((column) => ({ ...column, name: column.source }))).then(({ query }) => sampleOf(query)).then(
      (sample) => { if (isCurrent) setConverted({ sample, columns: included }); },
      (e: unknown) => { if (isCurrent) setError(toErrorMessage(e)); }
    );
    return () => { isCurrent = false; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preview, typeKey]);

  const change = (source: string, changes: Partial<ReviewedColumn>) =>
    setColumns((previous) => previous.map((column) => (column.source === source ? { ...column, ...changes } : column)));

  const names = included.map(({ name }) => name.trim().toLowerCase());
  const isDuplicate = (name: string) => names.filter((other) => other === name.trim().toLowerCase()).length > 1;
  const trimmedTableName = tableName.trim();
  const isNameTaken = trimmedTableName.toLowerCase() !== replaces?.toLowerCase() && takenNames.has(trimmedTableName.toLowerCase());
  const canImport = !isReading && !error && included.length > 0 && trimmedTableName !== '' && included.every(({ name }) => name.trim() && !isDuplicate(name));

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (!canImport) return;
    const isChanged = columns.some(({ source, name, type, isIncluded }) => !isIncluded || type || name.trim() !== source);
    onImport({
      read,
      tableName: trimmedTableName,
      columns: isChanged ? included.map(({ source, name, type }) => ({ source, name: name.trim(), type })) : undefined,
    });
  };

  const original = preview && new Map(namedColumns(preview.sample).map(({ name, vector }) => [name, vector]));
  return (
    <form onSubmit={submit} className="space-y-3 rounded-lg border p-4" aria-label={`Review ${file.name}`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="font-semibold">{replaces ? 'Adjust' : 'Review'} {file.name}{sheet !== undefined && ` (${sheet})`}</h3>
          <p className="text-sm text-muted-foreground">
            {replaces ? `Reads the file again and replaces the content of ${replaces}.` : 'Check how the file is read before it becomes a table.'}
            {waiting > 0 && ` ${waiting} more to review.`}
          </p>
        </div>
        <div className="flex gap-2">
          <Button type="button" variant="outline" onClick={onCancel}>Cancel</Button>
          <Button type="submit" disabled={!canImport}>{replaces ? 'Import again' : 'Import'}</Button>
        </div>
      </div>

      <div className="flex flex-wrap items-end gap-x-4 gap-y-3">
        <Field label="Table name">
          <Input value={tableName} onChange={(event) => setTableName(event.target.value)} aria-invalid={isNameTaken} className="h-8 w-56 md:text-sm" />
        </Field>
        {format === 'csv' && (
          <>
            <Field label="Values are separated by">
              <select className={FIELD} value={read.delimiter ?? ''} onChange={(event) => setRead({ ...read, delimiter: event.target.value || undefined })}>
                <option value="">Detect</option>
                {DELIMITERS.map(({ value, label }) => <option key={label} value={value}>{label}</option>)}
              </select>
            </Field>
            <Field label="Numbers look like">
              <select className={FIELD} value={read.numbers ?? ''} onChange={(event) => setRead({ ...read, numbers: (event.target.value || undefined) as ReadOptions['numbers'] })}>
                <option value="">Detect</option>
                <option value="us">1,234.56</option>
                <option value="eu">1.234,56</option>
              </select>
            </Field>
            <NumberField label="Skip lines at the top" min={0} value={read.skip} onChange={(skip) => setRead((previous) => ({ ...previous, skip }))} />
          </>
        )}
        {format === 'xlsx' && (
          <NumberField label="Table starts in row" min={1} value={read.firstRow} onChange={(firstRow) => setRead((previous) => ({ ...previous, firstRow }))} />
        )}
        {(format === 'csv' || format === 'xlsx') && (
          <Field label="First row">
            <select
              className={FIELD}
              value={read.hasHeader === undefined ? '' : String(read.hasHeader)}
              onChange={(event) => setRead({ ...read, hasHeader: event.target.value === '' ? undefined : event.target.value === 'true' })}
            >
              <option value="">Detect</option>
              <option value="true">Has the column names</option>
              <option value="false">Is data</option>
            </select>
          </Field>
        )}
        {isReading && <LoaderCircle className="mb-2 h-4 w-4 animate-spin text-muted-foreground" aria-label="Reading the file" />}
      </div>

      {isNameTaken && <p className="text-xs text-amber-700 dark:text-amber-400">There is another “{trimmedTableName}”. It stays, and this one gets a number added to its name.</p>}
      {preview?.notes.map((note) => <p key={note} className="text-xs text-muted-foreground">{note}</p>)}
      {error && <pre role="alert" className="max-h-60 overflow-auto whitespace-pre-wrap rounded-md border border-red-300 bg-red-50 p-3 font-mono text-xs text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-200">{error}</pre>}

      {!error && columns.length > 0 && (
        <div className={cn('max-h-[28rem] overflow-auto rounded-md border transition-opacity', isReading && 'opacity-50')}>
          <table className="text-sm">
            <thead className="sticky top-0 z-10 bg-muted">
              <tr>
                {columns.map(({ source, name, type, detectedType, isIncluded }) => (
                  <th key={source} className="min-w-40 space-y-1 p-2 text-left align-top font-normal">
                    <div className="flex items-center gap-1.5">
                      <input type="checkbox" checked={isIncluded} onChange={(event) => change(source, { isIncluded: event.target.checked })} title="Import this column" aria-label={`Import ${source}`} />
                      <input
                        value={name}
                        disabled={!isIncluded}
                        onChange={(event) => change(source, { name: event.target.value })}
                        aria-label={`Name of ${source}`}
                        aria-invalid={isIncluded && (!name.trim() || isDuplicate(name))}
                        className={cn(FIELD, 'h-7 w-full min-w-0 font-medium aria-[invalid=true]:border-red-500 disabled:opacity-50')}
                      />
                    </div>
                    <select
                      value={type ?? ''}
                      disabled={!isIncluded}
                      onChange={(event) => change(source, { type: event.target.value || null })}
                      aria-label={`Type of ${source}`}
                      className={cn(FIELD, 'h-7 w-full text-xs text-muted-foreground disabled:opacity-50', type && 'text-foreground')}
                    >
                      <option value="">{detectedType}</option>
                      {COLUMN_TYPES.filter((option) => option.type !== detectedType).map((option) => (
                        <option key={option.type} value={option.type}>{option.label} ({option.type})</option>
                      ))}
                    </select>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y">
              {Array.from({ length: preview?.sample.numRows ?? 0 }, (_, row) => (
                <tr key={row}>
                  {columns.map(({ source, isIncluded }) => {
                    const before = original?.get(source);
                    const written = before ? formatCell(before, row) : null;
                    const position = converted?.columns.findIndex((column) => column.source === source) ?? -1;
                    const after = position >= 0 ? converted?.sample.getChildAt(position) : null;
                    const text = after && row < after.length ? formatCell(after, row) : written;
                    const isLost = isIncluded && text === null && written !== null;
                    return (
                      <td key={source} className={cn('max-w-64 truncate px-2 py-1', !isIncluded && 'opacity-40')} title={isLost ? `“${written}” does not fit this type and would be left empty` : text ?? undefined}>
                        {isLost ? <span className="text-amber-700 line-through dark:text-amber-400">{written}</span>
                          : text ?? <span className="italic text-muted-foreground">NULL</span>}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
          {preview?.sample.numRows === 0 && <p className="p-3 text-sm text-muted-foreground">There are no rows to import.</p>}
        </div>
      )}
    </form>
  );
};

const Field: React.FC<{ label: string; children: React.ReactElement }> = ({ label, children }) => (
  <Label className="space-y-1.5 text-xs font-normal text-muted-foreground">
    <span className="block">{label}</span>
    <span className="block text-foreground">{children}</span>
  </Label>
);

/** A number that applies when typing pauses. An empty field leaves it to detection. */
const NumberField: React.FC<{ label: string; min: number; value: number | undefined; onChange: (value: number | undefined) => void }> = ({ label, min, value, onChange }) => {
  const [text, setText] = useState(value === undefined ? '' : String(value));
  useEffect(() => {
    const number = text.trim() === '' ? undefined : Math.max(min, Math.floor(Number(text)));
    if (number === value || Number.isNaN(number)) return;
    const timer = setTimeout(() => onChange(number), 400);
    return () => clearTimeout(timer);
  }, [text, min, value, onChange]);
  return (
    <Field label={label}>
      <input type="number" min={min} value={text} onChange={(event) => setText(event.target.value)} placeholder="Detect" className={cn(FIELD, 'w-28')} />
    </Field>
  );
};

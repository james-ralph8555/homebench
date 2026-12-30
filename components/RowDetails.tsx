'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { Table as ArrowTable } from 'apache-arrow';
import { ChevronDown, ChevronUp, Copy, X } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { formatCell, formatJson, jsonValue, namedColumns, uniqueNames, type JsonValue, type NamedColumn } from '@/lib/arrowValues';
import { toast } from '@/lib/toast';
import { toErrorMessage } from '@/lib/utils';
import { SearchInput } from './SearchInput';

/** Rows with more columns than this can be searched */
const MAX_UNSEARCHABLE = 12;

async function copy(text: string, title: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    toast({ variant: 'success', title });
  } catch (error) {
    toast({ variant: 'error', title: 'Could not copy', description: toErrorMessage(error) });
  }
}

/** The full value: nested ones and text that holds JSON are spread over several lines. */
function readableValue({ vector }: NamedColumn, row: number): string | null {
  const value = jsonValue(vector, row);
  if (value !== null && typeof value === 'object') return formatJson(value);
  const text = formatCell(vector, row);
  if (text && /^\s*[[{]/.test(text)) {
    try {
      return formatJson(JSON.parse(text) as JsonValue);
    } catch {
      // Not JSON after all
    }
  }
  return text;
}

interface RowDetailsProps {
  data: ArrowTable;
  /** Index of the row in `data` */
  row: number;
  /** Where the row is in the grid, which can be sorted and filtered */
  position: number;
  count: number;
  /** Go to the row this many places further */
  onStep: (offset: 1 | -1) => void;
  onClose: () => void;
}

/** One row with every column in full, for values that do not fit into a grid. */
export const RowDetails: React.FC<RowDetailsProps> = ({ data, row, position, count, onStep, onClose }) => {
  const [searchTerm, setSearchTerm] = useState('');
  const panelRef = useRef<HTMLElement>(null);
  const columns = useMemo(() => namedColumns(data), [data]);

  // On small screens it is below the grid
  useEffect(() => {
    panelRef.current?.scrollIntoView({ block: 'nearest' });
  }, []);

  const term = searchTerm.trim().toLowerCase();
  const shown = columns.filter(({ name }) => name.toLowerCase().includes(term));
  const rowAsJson = () => {
    const names = uniqueNames(columns);
    return JSON.stringify(Object.fromEntries(columns.map(({ vector }, i) => [names[i], jsonValue(vector, row)])), null, 2);
  };

  return (
    <section
      ref={panelRef}
      aria-label="Row details"
      className="flex max-h-[70vh] min-h-0 w-full shrink-0 flex-col rounded-md border lg:max-h-none lg:w-96"
      onKeyDown={(event) => {
        if (event.key === 'Escape') onClose();
      }}
    >
      <header className="flex items-center gap-1 border-b py-1 pl-3 pr-1">
        <h4 className="min-w-0 flex-1 truncate text-sm font-medium">Row {(position + 1).toLocaleString()} <span className="font-normal text-muted-foreground">of {count.toLocaleString()}</span></h4>
        <Button variant="ghost" size="icon" className="h-7 w-7" disabled={position === 0} onClick={() => onStep(-1)} title="Previous row" aria-label="Previous row">
          <ChevronUp className="h-4 w-4" />
        </Button>
        <Button variant="ghost" size="icon" className="h-7 w-7" disabled={position >= count - 1} onClick={() => onStep(1)} title="Next row" aria-label="Next row">
          <ChevronDown className="h-4 w-4" />
        </Button>
        <Button variant="ghost" size="icon" className="h-7 w-7" onClick={() => void copy(rowAsJson(), 'Copied the row as JSON')} title="Copy the row as JSON" aria-label="Copy the row as JSON">
          <Copy className="h-3.5 w-3.5" />
        </Button>
        <Button variant="ghost" size="icon" className="h-7 w-7" onClick={onClose} title="Close" aria-label="Close row details">
          <X className="h-4 w-4" />
        </Button>
      </header>
      {columns.length > MAX_UNSEARCHABLE && (
        <SearchInput value={searchTerm} onChange={setSearchTerm} label="Find a column" className="m-2" />
      )}
      <dl className="min-h-0 flex-1 divide-y overflow-y-auto">
        {shown.map((column, i) => {
          const text = readableValue(column, row);
          const isAddress = text !== null && /^https?:\/\/\S+$/.test(text);
          return (
            <div key={i} className="group relative px-3 py-2">
              <dt className="mb-0.5 pr-8 text-xs text-muted-foreground">{column.name}</dt>
              <dd className="max-h-72 overflow-auto whitespace-pre-wrap break-words text-sm">
                {text === null ? <span className="italic text-muted-foreground">NULL</span>
                  : isAddress ? <a href={text} target="_blank" rel="noreferrer" className="underline">{text}</a>
                  : text === '' ? <span className="italic text-muted-foreground">empty text</span>
                  : /^[[{]/.test(text) ? <code className="font-mono text-xs">{text}</code>
                  : text}
              </dd>
              {text && (
                <Button
                  variant="ghost"
                  size="icon"
                  className="absolute right-1 top-1 h-6 w-6 text-muted-foreground opacity-0 focus-visible:opacity-100 group-hover:opacity-100"
                  onClick={() => void copy(text, `Copied ${column.name}`)}
                  title="Copy the value"
                  aria-label={`Copy ${column.name}`}
                >
                  <Copy className="h-3 w-3" />
                </Button>
              )}
            </div>
          );
        })}
        {shown.length === 0 && <p className="px-3 py-4 text-xs text-muted-foreground">No column matches “{searchTerm.trim()}”</p>}
      </dl>
    </section>
  );
};

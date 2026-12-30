'use client';

import React, { useEffect, useState } from 'react';
import type { Table as ArrowTable } from 'apache-arrow';
import { filterSql, formatNumber, loadColumnOverview, type ColumnOverview as Column, type Distribution, type Overview } from '@/lib/columnOverview';
import { cn, toErrorMessage } from '@/lib/utils';
import { SearchInput } from './SearchInput';

/** Results with more columns than this can be searched */
const MAX_UNSEARCHABLE = 12;

interface ColumnOverviewProps {
  /** The query whose columns to describe */
  sql: string;
  /** Rows of its result, for the names and types of the columns */
  table: ArrowTable;
  onOpenQuery: (sql: string, label: string) => void;
}

/** What the columns of a result contain. Counts all of its rows, also those the grid leaves out. */
export const ColumnOverview: React.FC<ColumnOverviewProps> = ({ sql, table, onOpenQuery }) => {
  const [overview, setOverview] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [searchTerm, setSearchTerm] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setOverview(null);
    setError(null);
    loadColumnOverview(sql, table.schema, {
      signal,
      onProgress: (next) => { if (!signal.aborted) setOverview(next); },
    }).catch((e: unknown) => { if (!signal.aborted) setError(toErrorMessage(e)); });
    return () => controller.abort();
  }, [sql, table]);

  if (error) {
    return <p role="alert" className="whitespace-pre-wrap rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-200">{error}</p>;
  }
  if (!overview) return <div className="min-h-40 flex-1 animate-pulse rounded-md bg-muted/40" aria-label="Counting values" />;

  const { rowCount, isPartial, isEstimated, columns } = overview;
  const term = searchTerm.trim().toLowerCase();
  const shown = columns.filter(({ name }) => name.toLowerCase().includes(term));
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      {(columns.length > MAX_UNSEARCHABLE || isPartial) && (
        <div className="flex flex-wrap items-center gap-3">
          {columns.length > MAX_UNSEARCHABLE && <SearchInput value={searchTerm} onChange={setSearchTerm} label="Find a column" className="w-60" />}
          {isPartial && <p className="text-xs text-muted-foreground">Based on the first {(rowCount - 1).toLocaleString()} rows.</p>}
        </div>
      )}
      <div className="max-h-[70vh] min-h-0 overflow-auto rounded-md border lg:max-h-none">
        <table className="w-full min-w-[44rem] text-sm">
          <thead className="sticky top-0 z-10 bg-muted text-left text-xs text-muted-foreground">
            <tr>
              <th className="px-3 py-2 font-medium">Column</th>
              <th className="w-72 px-3 py-2 font-medium">Values</th>
              <th className="px-3 py-2 text-right font-medium">Missing</th>
              <th className="px-3 py-2 text-right font-medium">Different</th>
              <th className="px-3 py-2 font-medium">Range</th>
              <th className="px-3 py-2 text-right font-medium">Average</th>
              <th className="px-3 py-2 text-right font-medium">Median</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {shown.map((column, i) => (
              <ColumnRow
                key={i}
                column={column}
                rowCount={rowCount}
                isEstimated={isEstimated}
                onShowRows={(value) => onOpenQuery(filterSql(sql, column, value), `${column.name} = ${value.slice(0, 30)}`)}
              />
            ))}
          </tbody>
        </table>
        {shown.length === 0 && <p className="px-3 py-4 text-xs text-muted-foreground">No column matches “{searchTerm.trim()}”</p>}
      </div>
    </div>
  );
};

/** `12%`, and never 0% or 100% for something that is not */
function formatShare(count: number, total: number): string {
  const percent = (count / total) * 100;
  if (percent > 0 && percent < 1) return '< 1%';
  if (percent > 99 && percent < 100) return '> 99%';
  return `${Math.round(percent)}%`;
}

interface ColumnRowProps {
  column: Column;
  rowCount: number;
  isEstimated: boolean;
  onShowRows: (value: string) => void;
}

const ColumnRow: React.FC<ColumnRowProps> = ({ column, rowCount, isEstimated, onShowRows }) => {
  const { name, type, missing, distinct, min, max, mean, median, distribution } = column;
  const filled = rowCount - missing;
  const areAllDifferent = !isEstimated && distinct === filled && filled > 1;
  return (
    <tr className="align-middle">
      <td className="max-w-64 px-3 py-2">
        <span className="block truncate font-medium" title={name}>{name}</span>
        <span className="block truncate text-xs text-muted-foreground" title={type}>{type}</span>
      </td>
      <td className="px-3 py-2">
        {filled === 0 ? <span className="text-xs text-muted-foreground">No values</span>
          : distribution === undefined ? <div className="h-9 animate-pulse rounded bg-muted/40" />
          : distribution && <Values distribution={distribution} filled={filled} areAllDifferent={areAllDifferent} onShowRows={onShowRows} />}
      </td>
      <td className={cn('px-3 py-2 text-right tabular-nums', missing > 0 ? 'text-amber-700 dark:text-amber-400' : 'text-muted-foreground')} title={`${missing.toLocaleString()} of ${rowCount.toLocaleString()} rows`}>
        {missing > 0 ? formatShare(missing, rowCount) : '–'}
      </td>
      <td className="px-3 py-2 text-right tabular-nums" title={isEstimated ? 'An estimate' : undefined}>
        {typeof distinct === 'number' && (areAllDifferent ? 'all' : `${isEstimated ? '≈ ' : ''}${distinct.toLocaleString()}`)}
      </td>
      <td className="whitespace-nowrap px-3 py-2 tabular-nums">{min !== null && (min === max ? min : `${min} to ${max}`)}</td>
      <td className="px-3 py-2 text-right tabular-nums">{mean !== null && formatNumber(mean)}</td>
      <td className="px-3 py-2 text-right tabular-nums">{typeof median === 'number' && formatNumber(median)}</td>
    </tr>
  );
};

interface ValuesProps {
  distribution: Distribution;
  filled: number;
  areAllDifferent: boolean;
  onShowRows: (value: string) => void;
}

const Values: React.FC<ValuesProps> = ({ distribution, filled, areAllDifferent, onShowRows }) => {
  if (distribution.kind === 'histogram') {
    const highest = Math.max(...distribution.bars.map(({ count }) => count));
    return (
      <div className="flex h-9 items-end gap-px">
        {distribution.bars.map(({ label, count }) => (
          // The whole column reacts to the pointer, not only its colored part
          <div key={label} className="group flex h-full min-w-0 max-w-8 flex-1 items-end" title={`${label}: ${count.toLocaleString()} (${formatShare(count, filled)})`}>
            <div className="w-full rounded-t-[1px] bg-blue-500/70 group-hover:bg-blue-500" style={{ height: count === 0 ? 0 : `max(1px, ${(count / highest) * 100}%)` }} />
          </div>
        ))}
      </div>
    );
  }
  if (areAllDifferent) {
    return <p className="truncate text-xs text-muted-foreground">{distribution.values.map(({ value }) => value).join(', ')} …</p>;
  }
  return (
    <ul className="space-y-px text-xs">
      {distribution.values.map(({ value, count }) => (
        <li key={value}>
          <button
            type="button"
            onClick={() => onShowRows(value)}
            title={`${value}\n${count.toLocaleString()} rows. Click to see them.`}
            className="relative flex w-full items-center justify-between gap-2 overflow-hidden rounded-sm px-1.5 py-px text-left hover:ring-1 hover:ring-ring"
          >
            <span className="absolute inset-y-0 left-0 bg-blue-500/20" style={{ width: `${(count / filled) * 100}%` }} />
            <span className="relative min-w-0 truncate">{value || <span className="italic text-muted-foreground">empty text</span>}</span>
            <span className="relative shrink-0 tabular-nums text-muted-foreground">{formatShare(count, filled)}</span>
          </button>
        </li>
      ))}
    </ul>
  );
};

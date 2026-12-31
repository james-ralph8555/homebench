'use client';

import React, { useEffect, useState } from 'react';
import { ChartColumn, Check, CircleSlash, Columns3, Copy, LoaderCircle, Rows3, Table2, X } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import type { QueryRun, ResultView } from '@/hooks/useQueryRunner';
import { namedColumns, toDelimited, toTextRows } from '@/lib/arrowValues';
import { explainBlocked } from '@/lib/otherServers';
import { affectedRows, type StatementResult } from '@/lib/scriptRunner';
import { isSubquery, statementKeyword } from '@/lib/sqlText';
import { toast } from '@/lib/toast';
import { cn, formatDuration, formatRowCount, toErrorMessage } from '@/lib/utils';
import { ColumnOverview } from './ColumnOverview';
import { ExportButton } from './ExportButton';
import { ResultsGrid } from './ResultsGrid';

interface ResultsPanelProps {
  run: QueryRun;
  /** The results belong to an earlier run while the next one is still working. */
  isStale?: boolean;
  theme: 'light' | 'dark';
  onVisualize: (sql: string) => void;
  /** Keep the result as a table or view */
  onSaveAsTable: (sql: string) => void;
  onOpenQuery: (sql: string, label: string) => void;
}

const VIEWS: { view: ResultView; label: string; icon: typeof Rows3; title: string }[] = [
  { view: 'rows', label: 'Rows', icon: Rows3, title: 'Show the rows' },
  { view: 'columns', label: 'Columns', icon: Columns3, title: 'Show what the columns contain. Runs the query again.' },
];

/** Whether the result is a set of rows rather than DuckDB's confirmation of a command. */
function hasRows(sql: string, { table }: StatementResult): boolean {
  const [first, ...rest] = table.schema.fields;
  if (!first) return false;
  const isConfirmation = rest.length === 0 && (first.name === 'Count' || first.name === 'Success') && !isSubquery(sql);
  return !isConfirmation;
}

function describeResult(sql: string, result: StatementResult): string {
  if (hasRows(sql, result)) return result.truncated ? `${result.table.numRows.toLocaleString()}+ rows` : formatRowCount(result.table.numRows);
  const affected = affectedRows(result.table);
  return affected === undefined ? 'done' : `${formatRowCount(affected)} affected`;
}

async function copyRows({ table }: StatementResult): Promise<void> {
  try {
    await navigator.clipboard.writeText(toDelimited(namedColumns(table), '\t'));
    toast({ variant: 'success', title: `Copied ${formatRowCount(table.numRows)}`, description: 'Ready to paste into a spreadsheet.' });
  } catch (error) {
    toast({ variant: 'error', title: 'Could not copy the rows', description: toErrorMessage(error) });
  }
}

export const ResultsPanel: React.FC<ResultsPanelProps> = React.memo(({ run, isStale = false, theme, onVisualize, onSaveAsTable, onOpenQuery }) => {
  const { statements, results, status } = run;
  const [selected, setSelected] = useState<number | null>(null);
  const [view, setView] = useState<ResultView>(run.initialView);
  useEffect(() => {
    setSelected(null);
    setView(run.initialView);
  }, [run.id, run.initialView]);

  // Open the failed statement, otherwise the last one that returned rows
  const lastWithRows = results.map((result, i) => hasRows(statements[i].text, result)).lastIndexOf(true);
  const initial = status === 'error' ? results.length : lastWithRows === -1 ? results.length - 1 : lastWithRows;
  const index = Math.min(selected ?? initial, statements.length - 1);
  const result = index >= 0 ? results[index] : undefined;
  const sql = index >= 0 ? statements[index].text : '';

  if (status === 'dropped') {
    return (
      <p className="flex flex-1 items-center justify-center rounded-lg border border-dashed px-6 py-10 text-center text-sm text-muted-foreground">
        These results were removed to make room for newer ones. Run the query again to see them.
      </p>
    );
  }

  return (
    <div className={cn('flex min-h-0 flex-1 flex-col gap-2 transition-opacity', isStale && 'opacity-50')}>
      {statements.length > 1 && (
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Statements">
          {statements.map((statement, i) => {
            const statementResult = results[i];
            const isFailed = status === 'error' && i === results.length;
            const isActive = status === 'running' && i === results.length;
            const isStopped = status === 'cancelled' && i === results.length;
            return (
              <button
                key={i}
                type="button"
                aria-pressed={i === index}
                disabled={!statementResult && !isFailed}
                onClick={() => setSelected(i)}
                title={statement.text.slice(0, 300)}
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs transition-colors enabled:hover:bg-accent disabled:text-muted-foreground',
                  i === index && (statementResult || isFailed) && 'border-foreground/40 bg-accent'
                )}
              >
                {statementResult ? <Check className="h-3 w-3 text-green-600 dark:text-green-400" />
                  : isFailed ? <X className="h-3 w-3 text-red-600 dark:text-red-400" />
                  : isActive ? <LoaderCircle className="h-3 w-3 animate-spin" />
                  : <CircleSlash className="h-3 w-3" />}
                <span className="font-medium">{i + 1} {statementKeyword(statement.text)}</span>
                <span className="text-muted-foreground">
                  {statementResult ? describeResult(statement.text, statementResult) : isFailed ? 'failed' : isActive ? 'running' : isStopped ? 'stopped' : 'not run'}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {status === 'cancelled' && (
        <p className="rounded-md border px-3 py-2 text-sm text-muted-foreground">
          Stopped after {formatDuration(run.duration ?? 0)}.
          {results.length > 0 && ` ${results.length} of ${statements.length} statements had already finished.`}
        </p>
      )}

      {status === 'error' && index === results.length && (
        <div role="alert" className="rounded-md border border-red-300 bg-red-50 p-3 dark:border-red-900 dark:bg-red-950/40">
          <h4 className="text-sm font-semibold text-red-800 dark:text-red-200">
            {statements.length > 1 ? `Statement ${index + 1} of ${statements.length} failed` : 'Query failed'}
          </h4>
          <pre className="mt-1 max-h-60 overflow-auto whitespace-pre-wrap font-mono text-xs text-red-700 dark:text-red-300">{run.error}</pre>
          <p className="mt-2 text-sm text-red-800 empty:hidden dark:text-red-200">{explainBlocked(`${sql} ${run.error}`)}</p>
        </div>
      )}

      {result && (hasRows(sql, result) ? (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-3">
              {isSubquery(sql) && (
                <div role="group" aria-label="View" className="flex rounded-md bg-muted p-0.5">
                  {VIEWS.map(({ view: option, label, icon: Icon, title }) => (
                    <button
                      key={option}
                      type="button"
                      aria-pressed={view === option}
                      onClick={() => setView(option)}
                      title={title}
                      className={cn(
                        'inline-flex h-7 items-center gap-1.5 rounded-sm px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground',
                        view === option && 'bg-background text-foreground shadow'
                      )}
                    >
                      <Icon className="h-3.5 w-3.5" /> {label}
                    </button>
                  ))}
                </div>
              )}
              <p className="text-xs text-muted-foreground" data-testid="result-summary">
                {result.truncated ? `First ${formatRowCount(result.table.numRows)} of a larger result` : formatRowCount(result.table.numRows)}
                {` × ${result.table.numCols} ${result.table.numCols === 1 ? 'column' : 'columns'} · ${formatDuration(result.duration)}`}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {isSubquery(sql) && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => onVisualize(sql)}
                  disabled={result.table.numRows === 0}
                  title="Chart all rows of this query. Runs it again."
                >
                  <ChartColumn className="h-3.5 w-3.5" /> Chart
                </Button>
              )}
              <Button variant="outline" size="sm" onClick={() => void copyRows(result)} disabled={result.table.numRows === 0}>
                <Copy className="h-3.5 w-3.5" /> Copy
              </Button>
              {isSubquery(sql) && (
                <Button variant="outline" size="sm" onClick={() => onSaveAsTable(sql)} title="Keep this result as a table or view">
                  <Table2 className="h-3.5 w-3.5" /> Save as table
                </Button>
              )}
              {isSubquery(sql) && <ExportButton query={sql} />}
            </div>
          </div>
          {statementKeyword(sql) === 'EXPLAIN' ? (
            <pre className="min-h-0 flex-1 overflow-auto rounded-md border p-3 font-mono text-xs leading-relaxed">
              {toTextRows(result.table).map((row) => row.explain_value).join('\n')}
            </pre>
          ) : view === 'columns' && isSubquery(sql) ? (
            <ColumnOverview key={`${run.id}-${index}`} sql={sql} table={result.table} onOpenQuery={onOpenQuery} />
          ) : (
            <ResultsGrid key={`${run.id}-${index}`} data={result.table} theme={theme} />
          )}
        </>
      ) : (
        <p className="flex items-center gap-2 rounded-md border px-3 py-2 text-sm">
          <Check className="h-4 w-4 text-green-600 dark:text-green-400" />
          <span className="font-medium">{statementKeyword(sql)}</span>
          <span className="text-muted-foreground">{describeResult(sql, result)} · {formatDuration(result.duration)}</span>
        </p>
      ))}
    </div>
  );
});

ResultsPanel.displayName = 'ResultsPanel';

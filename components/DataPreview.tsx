'use client';

import React, { useState, useEffect } from 'react';
import type { Table as ArrowTable } from 'apache-arrow';
import type { CatalogTable } from '@/lib/schemaCatalog';
import { executeReadQuery } from '@/lib/durableOperations';
import { formatCell, isNumericType } from '@/lib/arrowValues';
import { quoteIdent } from '@/lib/sqlText';
import { cn, formatRowCount, toErrorMessage } from '@/lib/utils';

const PREVIEW_ROWS = 100;

interface DataPreviewProps {
  table: CatalogTable;
}

/** The first rows of a table, with each column's type in the header. */
export const DataPreview: React.FC<DataPreviewProps> = ({ table }) => {
  const [rows, setRows] = useState<ArrowTable | null>(null);
  const [error, setError] = useState<string | null>(null);

  // A new `table` object arrives whenever the schema was reloaded, so this also
  // picks up changed rows
  useEffect(() => {
    let isCurrent = true;
    executeReadQuery(`SELECT * FROM ${quoteIdent(table.name)} LIMIT ${PREVIEW_ROWS}`).then(
      (result) => {
        if (!isCurrent) return;
        setRows(result as ArrowTable);
        setError(null);
      },
      (e: unknown) => {
        if (isCurrent) setError(toErrorMessage(e));
      }
    );
    return () => { isCurrent = false; };
  }, [table]);

  if (error) {
    return (
      <div className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg p-4">
        <h4 className="font-semibold text-red-800 dark:text-red-200 mb-2">
          Preview Error
        </h4>
        <p className="text-red-600 dark:text-red-300 text-sm">{error}</p>
      </div>
    );
  }

  if (!rows) {
    return (
      <div className="flex items-center justify-center py-12">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-500 mr-3"></div>
        <span>Loading preview...</span>
      </div>
    );
  }

  const columns = rows.schema.fields.map((field, i) => ({ field, vector: rows.getChildAt(i)! }));

  return (
    <div className="space-y-2">
      <p className="text-sm text-muted-foreground">
        <span className="font-semibold text-foreground">{table.name}</span>
        {table.rowCount !== null && ` · ${formatRowCount(table.rowCount)}`} · {table.columns.length} {table.columns.length === 1 ? 'column' : 'columns'}
        {table.rowCount !== null && table.rowCount > PREVIEW_ROWS && ` · showing the first ${PREVIEW_ROWS}`}
      </p>
      <div className="max-h-[28rem] overflow-auto rounded-lg border">
        <table className="min-w-full text-sm">
          <thead className="sticky top-0 bg-muted">
            <tr>
              {columns.map(({ field }, i) => (
                <th key={i} className={cn('whitespace-nowrap px-3 py-2 font-medium', isNumericType(field.type) ? 'text-right' : 'text-left')}>
                  {field.name}
                  <span className="block text-xs font-normal text-muted-foreground">{table.columns[i]?.type}</span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y">
            {Array.from({ length: rows.numRows }, (_, row) => (
              <tr key={row} className="hover:bg-accent/40">
                {columns.map(({ field, vector }, i) => {
                  const text = formatCell(vector, row);
                  return (
                    <td
                      key={i}
                      title={text ?? undefined}
                      className={cn('max-w-xs truncate px-3 py-1.5', isNumericType(field.type) && 'text-right tabular-nums')}
                    >
                      {text ?? <span className="italic text-muted-foreground">NULL</span>}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};

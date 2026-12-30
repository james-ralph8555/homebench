'use client';

import React, { useState } from 'react';
import { ChartColumn, Ellipsis, Play, Search, Sigma, Trash2 } from 'lucide-react';
import { TriangleIcon, RefreshIcon } from './icons';
import { Button } from '@/components/ui/Button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/DropdownMenu';
import { Input } from '@/components/ui/Input';
import { useDuckDB } from '@/contexts/DuckDBContext';
import type { SchemaCatalog } from '@/hooks/useSchemaCatalog';
import type { CatalogTable } from '@/lib/schemaCatalog';
import { cn, formatRowCount } from '@/lib/utils';

interface SchemaExplorerProps {
  catalog: SchemaCatalog;
  /** Put a table or column name into the editor */
  onInsertName: (name: string, kind: 'table' | 'column') => void;
  onQuery: (tableName: string) => void;
  onSummarize: (tableName: string) => void;
  onVisualize: (tableName: string) => void;
  onDrop: (table: CatalogTable) => void;
  onImportData: () => void;
}

export const SchemaExplorer: React.FC<SchemaExplorerProps> = ({
  catalog,
  onInsertName,
  onQuery,
  onSummarize,
  onVisualize,
  onDrop,
  onImportData
}) => {
  const { initializationStage, multiTabStatus } = useDuckDB();
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [filter, setFilter] = useState('');

  const toggle = (name: string) => {
    setExpanded((previous) => {
      const next = new Set(previous);
      if (!next.delete(name)) next.add(name);
      return next;
    });
  };

  if (catalog.error) {
    return (
      <div className="p-4 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded">
        <p className="text-red-600 dark:text-red-300 text-sm">
          Failed to load schema: {catalog.error}
        </p>
        <button
          onClick={() => void catalog.refresh()}
          className="mt-2 text-sm text-red-700 dark:text-red-400 underline hover:no-underline"
        >
          Try again
        </button>
      </div>
    );
  }

  if (!catalog.isLoaded) {
    const isConnecting = multiTabStatus?.role === 'client' && !multiTabStatus.isConnected;
    return (
      <div className="flex items-center justify-center p-4 text-sm">
        {initializationStage === 'error' ? (
          <span className="text-red-600 dark:text-red-400">Database failed to load</span>
        ) : (
          <>
            <div className="animate-spin rounded-full h-5 w-5 border-b-2 border-blue-500"></div>
            <span className="ml-2">{isConnecting ? 'Connecting to the database tab...' : 'Loading database...'}</span>
          </>
        )}
      </div>
    );
  }

  if (catalog.tables.length === 0) {
    return (
      <div className="space-y-2 py-4 text-center text-sm text-muted-foreground">
        <p>No tables yet</p>
        <Button size="sm" variant="secondary" onClick={onImportData}>Import data</Button>
      </div>
    );
  }

  const term = filter.trim().toLowerCase();
  // A table matches by its own name, or shows only the columns that match
  const matches = catalog.tables.flatMap((table) => {
    if (!term || table.name.toLowerCase().includes(term)) {
      return [{ table, columns: table.columns, isExpanded: expanded.has(table.name) }];
    }
    const columns = table.columns.filter(({ name }) => name.toLowerCase().includes(term));
    return columns.length > 0 ? [{ table, columns, isExpanded: true }] : [];
  });

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-1">
        <div className="relative flex-1">
          <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            placeholder="Find tables and columns"
            aria-label="Find tables and columns"
            className="h-8 pl-8 text-xs md:text-xs"
          />
        </div>
        <Button size="icon" variant="ghost" className="h-8 w-8" onClick={() => void catalog.refresh()} title="Refresh schema" aria-label="Refresh schema">
          <RefreshIcon size={14} className={cn(catalog.isLoading && 'animate-spin')} />
        </Button>
      </div>

      <ul className="max-h-[45vh] space-y-1 overflow-y-auto">
        {matches.map(({ table, columns, isExpanded }) => (
          <li key={table.name} className="rounded-md border">
            <div className="flex items-center gap-1 rounded-md bg-muted/50 py-0.5 pl-1.5 pr-0.5">
              <button
                type="button"
                onClick={() => toggle(table.name)}
                aria-expanded={isExpanded}
                aria-label={`Columns of ${table.name}`}
                className="rounded p-1 text-muted-foreground hover:text-foreground"
              >
                <TriangleIcon size={12} className={cn('transition-transform', isExpanded && 'rotate-90')} />
              </button>
              <button
                type="button"
                onClick={() => onInsertName(table.name, 'table')}
                title={`${table.comment ? `${table.comment}\n` : ''}Click to insert ${table.name} into the editor`}
                className="min-w-0 flex-1 truncate text-left text-sm font-medium hover:text-blue-600 dark:hover:text-blue-400"
              >
                {table.name}
              </button>
              <span className="whitespace-nowrap text-xs text-muted-foreground">
                {table.rowCount === null ? 'view' : formatRowCount(table.rowCount)}
              </span>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button size="icon" variant="ghost" className="h-7 w-7" aria-label={`Actions for ${table.name}`}>
                    <Ellipsis className="h-4 w-4" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start" className="[&_svg]:mr-2 [&_svg]:h-4 [&_svg]:w-4">
                  <DropdownMenuItem onSelect={() => onQuery(table.name)}><Play /> Query first 100 rows</DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => onSummarize(table.name)}><Sigma /> Column statistics</DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => onVisualize(table.name)}><ChartColumn /> Chart</DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={() => onDrop(table)} className="text-red-600 focus:text-red-600 dark:text-red-400">
                    <Trash2 /> Delete {table.kind}…
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>

            {isExpanded && (
              <ul className="py-1">
                {columns.map((column) => (
                  <li key={column.name}>
                    <button
                      type="button"
                      onClick={() => onInsertName(column.name, 'column')}
                      title={`${column.type}\nClick to insert ${column.name} into the editor`}
                      className="flex w-full items-center justify-between gap-3 px-3 py-1 text-left text-xs hover:bg-accent"
                    >
                      <span className="truncate font-mono">{column.name}</span>
                      <span className="max-w-[45%] shrink-0 truncate text-muted-foreground">{column.type}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </li>
        ))}
        {matches.length === 0 && <li className="py-3 text-center text-xs text-muted-foreground">Nothing matches “{filter.trim()}”</li>}
      </ul>
    </div>
  );
};

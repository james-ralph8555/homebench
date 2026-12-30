'use client';

import React, { useCallback, useDeferredValue, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { useLiveQuery } from '@/hooks/useLiveQuery';
import type { QueryToOpen } from '@/hooks/useQueryTabs';
import { clearQueryHistory, getQueryHistory, restoreQueryHistory, searchQueryHistory } from '@/lib/queryStore';
import { toast } from '@/lib/toast';
import { toErrorMessage } from '@/lib/utils';
import { TrashIcon } from './icons';
import { SearchInput } from './SearchInput';

const MAX_SHOWN = 100;

function formatRelativeTime(date: Date): string {
  const minutes = Math.floor((Date.now() - date.getTime()) / 60000);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  if (hours < 24) return `${hours}h ago`;
  if (days < 7) return `${days}d ago`;
  return date.toLocaleDateString();
}

const reportError = (title: string) => (error: unknown) => toast({ variant: 'error', title, description: toErrorMessage(error) });

interface RecentQueriesProps {
  onOpen: (query: QueryToOpen) => void;
}

export const RecentQueries: React.FC<RecentQueriesProps> = ({ onOpen }) => {
  const [searchTerm, setSearchTerm] = useState('');
  const term = useDeferredValue(searchTerm.trim());
  const queries = useLiveQuery(useCallback(() => (term ? searchQueryHistory(term, MAX_SHOWN) : getQueryHistory(MAX_SHOWN)), [term]));

  const clear = () => {
    clearQueryHistory().then(
      (removed) => toast({
        title: 'Cleared the query history',
        action: { label: 'Undo', onClick: () => void restoreQueryHistory(removed).catch(reportError('Could not bring the history back')) }
      }),
      reportError('Could not clear the history')
    );
  };

  if (!queries) return null;
  if (queries.length === 0 && !term) return <p className="px-2 py-1 text-xs text-muted-foreground">Queries you run appear here.</p>;

  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-1">
        <SearchInput value={searchTerm} onChange={setSearchTerm} label="Search history" className="flex-1" />
        <Button onClick={clear} size="icon" variant="ghost" className="h-8 w-8 text-muted-foreground" title="Clear the history" aria-label="Clear query history">
          <TrashIcon size={14} />
        </Button>
      </div>
      <ul className="max-h-80 overflow-y-auto">
        {queries.map((query) => (
          <li key={query.id}>
            <button
              type="button"
              onClick={() => onOpen({ sql: query.sql })}
              title={query.sql.slice(0, 500)}
              className="block w-full rounded-md px-2 py-1.5 text-left hover:bg-accent/60"
            >
              <span className="line-clamp-2 whitespace-pre-wrap break-words font-mono text-xs">{query.sql.slice(0, 200)}</span>
              <span className="block text-xs text-muted-foreground">{formatRelativeTime(query.executedAt)}</span>
            </button>
          </li>
        ))}
        {queries.length === 0 && <li className="px-2 py-2 text-xs text-muted-foreground">Nothing matches “{term}”</li>}
      </ul>
    </div>
  );
};

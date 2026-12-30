'use client';

import React, { useState, useEffect } from 'react';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { QueryHistory, getQueryHistory, searchQueryHistory, clearQueryHistory } from '@/lib/queryStore';
import { SearchIcon, TrashIcon } from './icons';

interface RecentQueriesProps {
  onQuerySelect: (sql: string) => void;
  /** Changes when a query was added to the history */
  refreshTrigger: number;
}

export const RecentQueries: React.FC<RecentQueriesProps> = ({ onQuerySelect, refreshTrigger }) => {
  const [queries, setQueries] = useState<QueryHistory[]>([]);
  const [searchTerm, setSearchTerm] = useState('');
  const [loading, setLoading] = useState(false);

  const loadQueries = async (search?: string) => {
    setLoading(true);
    try {
      const results = search 
        ? await searchQueryHistory(search, 100)
        : await getQueryHistory(100);
      setQueries(results);
    } catch (error) {
      console.error('Failed to load query history:', error);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    const debounceTimer = setTimeout(() => {
      loadQueries(searchTerm);
    }, searchTerm ? 300 : 0);

    return () => clearTimeout(debounceTimer);
  }, [searchTerm, refreshTrigger]);

  const handleClearHistory = async () => {
    if (window.confirm('Are you sure you want to clear all query history?')) {
      await clearQueryHistory();
      await loadQueries();
    }
  };

  const formatRelativeTime = (date: Date) => {
    const now = new Date();
    const diff = now.getTime() - date.getTime();
    const minutes = Math.floor(diff / 60000);
    const hours = Math.floor(diff / 3600000);
    const days = Math.floor(diff / 86400000);

    if (minutes < 1) return 'just now';
    if (minutes < 60) return `${minutes}m ago`;
    if (hours < 24) return `${hours}h ago`;
    if (days < 7) return `${days}d ago`;
    return date.toLocaleDateString();
  };

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-1">
        <div className="relative flex-1">
          <SearchIcon className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="Search history"
            aria-label="Search history"
            className="h-8 pl-8 text-xs md:text-xs"
          />
        </div>
        <Button
          onClick={handleClearHistory}
          size="icon"
          variant="ghost"
          className="h-8 w-8 text-muted-foreground hover:text-red-600"
          title="Clear query history"
          aria-label="Clear query history"
        >
          <TrashIcon size={14} />
        </Button>
      </div>

      {queries.length === 0 ? (
        <p className="py-4 text-center text-sm text-muted-foreground">
          {loading ? 'Loading...' : searchTerm ? 'No matching queries' : 'No queries run yet'}
        </p>
      ) : (
        <div className="max-h-80 space-y-1.5 overflow-y-auto">
          {queries.map((query) => (
            <button
              key={query.id}
              type="button"
              onClick={() => onQuerySelect(query.sql)}
              title={query.sql.slice(0, 500)}
              className="block w-full rounded-md border px-3 py-2 text-left hover:bg-accent/50"
            >
              <span className="line-clamp-3 whitespace-pre-wrap break-words font-mono text-xs">{query.sql.slice(0, 200)}</span>
              <span className="mt-1 block text-xs text-muted-foreground">{formatRelativeTime(query.executedAt)}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
};

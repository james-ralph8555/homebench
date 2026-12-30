'use client';

import React, { useState, useEffect, useCallback } from 'react';
import { DocumentIcon, TrashIcon } from './icons';
import { Button } from '@/components/ui/Button';
import { SavedQuery, getAllQueries, deleteQuery } from '@/lib/queryStore';
import { toast } from '@/lib/toast';
import { toErrorMessage } from '@/lib/utils';

interface SavedQueriesProps {
  onQuerySelect: (sql: string, name: string) => void;
  /** Changes when a query was saved elsewhere */
  refreshTrigger: number;
}

export const SavedQueries: React.FC<SavedQueriesProps> = ({ onQuerySelect, refreshTrigger }) => {
  const [queries, setQueries] = useState<SavedQuery[]>([]);
  const [isLoading, setIsLoading] = useState(true);

  const loadQueries = useCallback(async () => {
    try {
      const savedQueries = await getAllQueries();
      setQueries(savedQueries);
    } catch (error) {
      console.error('Failed to load saved queries:', error);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadQueries();
  }, [loadQueries, refreshTrigger]);

  const handleDeleteQuery = async (id: number) => {
    if (!confirm('Are you sure you want to delete this query?')) return;

    try {
      await deleteQuery(id);
      await loadQueries();
    } catch (error) {
      toast({ variant: 'error', title: 'Could not delete the query', description: toErrorMessage(error) });
    }
  };

  if (isLoading) {
    return (
      <div className="flex items-center justify-center p-4">
        <div className="animate-spin rounded-full h-6 w-6 border-b-2 border-blue-500"></div>
      </div>
    );
  }

  if (queries.length === 0) {
    return (
      <div className="py-4 text-center text-sm text-muted-foreground">
        <DocumentIcon size={24} className="mx-auto mb-2" />
        <p>No saved queries yet</p>
        <p className="text-xs">Use Save above the editor to keep one</p>
      </div>
    );
  }

  return (
    <div className="max-h-64 space-y-1.5 overflow-y-auto">
      {queries.map((query) => (
        <div key={query.id} className="group flex items-start gap-1 rounded-md border hover:bg-accent/50">
          <button
            type="button"
            onClick={() => onQuerySelect(query.sql, query.name)}
            title={query.sql.slice(0, 500)}
            className="min-w-0 flex-1 px-3 py-2 text-left"
          >
            <span className="block truncate text-sm font-medium">{query.name}</span>
            <span className="block truncate text-xs text-muted-foreground">
              {query.description || query.updatedAt.toLocaleDateString()}
            </span>
          </button>
          <Button
            onClick={() => handleDeleteQuery(query.id!)}
            variant="ghost"
            size="icon"
            className="mr-1 mt-1.5 h-7 w-7 text-muted-foreground hover:text-red-600"
            title="Delete query"
            aria-label={`Delete ${query.name}`}
          >
            <TrashIcon size={14} />
          </Button>
        </div>
      ))}
    </div>
  );
};

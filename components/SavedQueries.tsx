'use client';

import React, { useState } from 'react';
import { Ellipsis, Pencil, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/DropdownMenu';
import { Input } from '@/components/ui/Input';
import { useLiveQuery } from '@/hooks/useLiveQuery';
import type { QueryToOpen } from '@/hooks/useQueryTabs';
import { deleteQuery, getAllQueries, restoreQuery, updateQuery, type SavedQuery } from '@/lib/queryStore';
import { toast } from '@/lib/toast';
import { toErrorMessage } from '@/lib/utils';
import { SearchInput } from './SearchInput';

/** Lists longer than this can be searched */
const MAX_UNSEARCHABLE = 6;

const reportError = (title: string) => (error: unknown) => toast({ variant: 'error', title, description: toErrorMessage(error) });

interface SavedQueriesProps {
  onOpen: (query: QueryToOpen) => void;
}

export const SavedQueries: React.FC<SavedQueriesProps> = ({ onOpen }) => {
  const queries = useLiveQuery(getAllQueries);
  const [searchTerm, setSearchTerm] = useState('');
  const [renamingId, setRenamingId] = useState<number | null>(null);

  if (!queries) return null;

  if (queries.length === 0) {
    return <p className="px-2 py-1 text-xs text-muted-foreground">Queries you save appear here. Use Save above the editor to keep one.</p>;
  }

  const rename = (query: SavedQuery, name: string) => {
    setRenamingId(null);
    if (name.trim() && name.trim() !== query.name) updateQuery(query.id!, { name: name.trim() }).catch(reportError('Could not rename the query'));
  };

  const remove = (query: SavedQuery) => {
    deleteQuery(query.id!).then(
      () => toast({
        title: `Deleted “${query.name}”`,
        action: { label: 'Undo', onClick: () => void restoreQuery(query).catch(reportError('Could not bring the query back')) }
      }),
      reportError('Could not delete the query')
    );
  };

  const term = searchTerm.trim().toLowerCase();
  const matches = queries.filter(({ name, sql, description }) => [name, sql, description ?? ''].some((text) => text.toLowerCase().includes(term)));

  return (
    <div className="space-y-1.5">
      {queries.length > MAX_UNSEARCHABLE && <SearchInput value={searchTerm} onChange={setSearchTerm} label="Search saved queries" />}
      <ul className="max-h-72 overflow-y-auto">
        {matches.map((query) => (
          <li key={query.id} className="group flex items-center rounded-md hover:bg-accent/60">
            {query.id === renamingId ? (
              <Input
                autoFocus
                defaultValue={query.name}
                aria-label={`New name for ${query.name}`}
                onFocus={(event) => event.currentTarget.select()}
                onBlur={(event) => rename(query, event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') event.currentTarget.value = query.name;
                  if (event.key === 'Enter' || event.key === 'Escape') event.currentTarget.blur();
                }}
                className="my-0.5 h-8 px-2 md:text-sm"
              />
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => onOpen({ sql: query.sql, label: query.name, savedQueryId: query.id })}
                  title={query.sql.slice(0, 500)}
                  className="min-w-0 flex-1 px-2 py-1.5 text-left"
                >
                  <span className="block truncate text-sm">{query.name}</span>
                  {query.description && <span className="block truncate text-xs text-muted-foreground">{query.description}</span>}
                </button>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button size="icon" variant="ghost" className="h-7 w-7 shrink-0 text-muted-foreground" aria-label={`Actions for ${query.name}`}>
                      <Ellipsis className="h-4 w-4" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent
                    align="end"
                    className="[&_svg]:mr-2 [&_svg]:h-4 [&_svg]:w-4"
                    // The new name's field has the focus by then
                    onCloseAutoFocus={(event) => event.preventDefault()}
                  >
                    <DropdownMenuItem onSelect={() => setRenamingId(query.id!)}><Pencil /> Rename</DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onSelect={() => remove(query)} className="text-red-600 focus:text-red-600 dark:text-red-400"><Trash2 /> Delete</DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </>
            )}
          </li>
        ))}
        {matches.length === 0 && <li className="px-2 py-2 text-xs text-muted-foreground">Nothing matches “{searchTerm.trim()}”</li>}
      </ul>
    </div>
  );
};

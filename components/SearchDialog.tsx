'use client';

import React, { useCallback, useMemo, useState } from 'react';
import { Bookmark, Columns3, Eye, FileCode, History, Table2, type LucideIcon } from 'lucide-react';
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/Command';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/Dialog';
import { useLiveQuery } from '@/hooks/useLiveQuery';
import type { QueryTabs, QueryToOpen } from '@/hooks/useQueryTabs';
import { getQueryHistory, type SavedQuery } from '@/lib/queryStore';
import type { CatalogTable } from '@/lib/schemaCatalog';
import { search, type Searchable } from '@/lib/search';
import { formatIdent } from '@/lib/sqlText';
import { formatRowCount } from '@/lib/utils';

const MAX_PER_GROUP = 6;
/** Recent queries that can be found */
const MAX_HISTORY = 500;

interface Entry extends Searchable {
  key: string;
  icon: LucideIcon;
  detail?: string;
  run: () => void;
}

export interface SearchAction {
  name: string;
  icon: LucideIcon;
  /** Other words someone may look for */
  context?: string;
  run: () => void;
}

interface SearchDialogProps {
  tables: readonly CatalogTable[];
  queryTabs: QueryTabs;
  savedQueries: readonly SavedQuery[];
  actions: readonly SearchAction[];
  onShowTab: (id: string) => void;
  onQueryTable: (name: string) => void;
  onOpenQuery: (query: QueryToOpen, isRun?: boolean) => void;
  onClose: () => void;
}

const oneLine = (sql: string) => sql.replace(/\s+/g, ' ').trim().slice(0, 200);

/** Finds tables, columns, queries and actions by typing. */
export const SearchDialog: React.FC<SearchDialogProps> = ({
  tables, queryTabs, savedQueries, actions, onShowTab, onQueryTable, onOpenQuery, onClose,
}) => {
  const [typed, setTyped] = useState('');
  const history = useLiveQuery(useCallback(() => getQueryHistory(MAX_HISTORY), []));

  const groups = useMemo((): { heading: string; entries: Entry[]; isShownEmpty: boolean }[] => {
    const { tabs, activeTab } = queryTabs;
    const seen = new Set(savedQueries.map(({ sql }) => sql.trim()));
    return [
      {
        heading: 'Tables',
        isShownEmpty: true,
        entries: tables.map(({ name, kind, rowCount }) => ({
          key: `table ${name}`, name, icon: kind === 'view' ? Eye : Table2, detail: rowCount === null ? kind : formatRowCount(rowCount), run: () => onQueryTable(name),
        })),
      },
      {
        heading: 'Columns: count their values',
        isShownEmpty: false,
        entries: tables.flatMap(({ name: table, columns }) => columns.map(({ name, type }): Entry => ({
          key: `column ${table} ${name}`,
          name,
          context: table,
          icon: Columns3,
          detail: `${table} · ${type}`,
          run: () => onOpenQuery({
            sql: `SELECT ${formatIdent(name)}, count(*) AS count\nFROM ${formatIdent(table)}\nGROUP BY ALL\nORDER BY 2 DESC\nLIMIT 100;`,
            label: `${name} in ${table}`,
          }, true),
        }))),
      },
      {
        heading: 'Open tabs',
        isShownEmpty: true,
        entries: tabs.filter(({ id, content }) => id !== activeTab.id && content.trim()).map(({ id, label, content }) => ({
          key: `tab ${id}`, name: label, context: content, icon: FileCode, detail: oneLine(content), run: () => onShowTab(id),
        })),
      },
      {
        heading: 'Saved queries',
        isShownEmpty: true,
        entries: savedQueries.map(({ id, name, sql, description }) => ({
          key: `saved ${id}`, name, context: `${description ?? ''} ${sql}`, icon: Bookmark, detail: description || oneLine(sql),
          run: () => onOpenQuery({ sql, label: name, savedQueryId: id }),
        })),
      },
      { heading: 'Actions', isShownEmpty: true, entries: actions.map((action) => ({ key: `action ${action.name}`, ...action })) },
      {
        heading: 'Recent queries',
        isShownEmpty: false,
        // Each only once, and not what is listed as saved
        entries: (history ?? []).filter(({ sql }) => !seen.has(sql) && seen.add(sql)).map(({ id, sql, executedAt }) => ({
          key: `recent ${id}`, name: oneLine(sql), icon: History, detail: executedAt.toLocaleDateString(), run: () => onOpenQuery({ sql }),
        })),
      },
    ];
  }, [tables, queryTabs, savedQueries, actions, history, onShowTab, onQueryTable, onOpenQuery]);

  const found = useMemo(() => {
    const phrase = typed.trim();
    const words = phrase.toLowerCase().split(/\s+/);
    return groups.flatMap(({ heading, entries, isShownEmpty }) => {
      if (!phrase && !isShownEmpty) return [];
      // The name of a table alone does not ask for each of its columns
      const matches = search(entries, phrase).filter(({ key, name }) => !key.startsWith('column ') || words.some((word) => name.toLowerCase().includes(word)));
      return matches.length > 0 ? [{ heading, entries: matches.slice(0, heading === 'Actions' ? undefined : MAX_PER_GROUP), total: matches.length }] : [];
    });
  }, [groups, typed]);

  const run = (entry: Entry) => {
    onClose();
    entry.run();
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent
        aria-describedby={undefined}
        className="top-[12vh] max-w-xl translate-y-0 gap-0 overflow-hidden p-0 [&>button]:hidden"
      >
        <DialogTitle className="sr-only">Search</DialogTitle>
        {/* Ranked by `search`, so the list must not filter again */}
        <Command shouldFilter={false} label="Search">
          <CommandInput value={typed} onValueChange={setTyped} placeholder="Find tables, columns, queries and actions" />
          <CommandList className="max-h-[min(60vh,28rem)]">
            <CommandEmpty>Nothing found for “{typed.trim()}”.</CommandEmpty>
            {found.map(({ heading, entries, total }) => (
              <CommandGroup key={heading} heading={total > entries.length ? `${heading} (${entries.length} of ${total.toLocaleString()})` : heading}>
                {entries.map((entry) => {
                  const Icon = entry.icon;
                  return (
                    <CommandItem key={entry.key} value={entry.key} onSelect={() => run(entry)}>
                      <Icon className="text-muted-foreground" />
                      <span className="min-w-0 shrink-0 max-w-[60%] truncate">{entry.name}</span>
                      {entry.detail && <span className="ml-auto min-w-0 truncate text-xs text-muted-foreground">{entry.detail}</span>}
                    </CommandItem>
                  );
                })}
              </CommandGroup>
            ))}
          </CommandList>
        </Command>
      </DialogContent>
    </Dialog>
  );
};

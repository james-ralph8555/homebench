'use client';

import React, { useEffect, useRef, useState } from 'react';
import type { Table as ArrowTable } from 'apache-arrow';
import { ChevronLeft, ListFilter, X } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from '@/components/ui/Command';
import { Input } from '@/components/ui/Input';
import { Label } from '@/components/ui/Label';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/Popover';
import {
  daysOf,
  describeCondition,
  nameValue,
  numberRangeSql,
  setFilter,
  suggestPeriods,
  valuesSql,
  type DashboardFilter,
  type FilterColumn,
  type FilterCondition,
} from '@/lib/dashboardFilters';
import { executeReadQuery } from '@/lib/durableOperations';
import { logger } from '@/lib/logger';
import { cn, toErrorMessage } from '@/lib/utils';
import { KIND_ICONS } from './icons';
import { SearchInput } from './SearchInput';

/** Values to list at a time; others can be searched for */
const MAX_VALUES = 100;
/** Changes are passed on after a pause, because each makes all charts ask the database */
const PAUSE_MS = 300;

interface DashboardFiltersProps {
  filters: readonly DashboardFilter[];
  /** What the charts can be filtered by */
  columns: readonly FilterColumn[];
  onChange: (change: (filters: DashboardFilter[]) => DashboardFilter[]) => void;
}

const isSameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** The filters that apply to all charts of the dashboard, and the way to add some. */
export const DashboardFilters: React.FC<DashboardFiltersProps> = ({ filters, columns, onChange }) => {
  const [isAdding, setIsAdding] = useState(false);
  const [picked, setPicked] = useState<FilterColumn | null>(null);

  const change = (target: Pick<DashboardFilter, 'column' | 'chartId'>, condition: FilterCondition | null) =>
    onChange((current) => setFilter(current, target, condition));
  /** What applies to a column already, first of all the filter that would be changed */
  const conditionOf = (name: string): FilterCondition | null => {
    const known = filters.filter(({ column }) => isSameName(column, name));
    return (known.find(({ chartId }) => chartId === undefined) ?? known[0])?.condition ?? null;
  };

  return (
    <div role="group" aria-label="Filters" className="flex flex-wrap items-center gap-2">
      <Popover
        open={isAdding}
        onOpenChange={(isOpen) => {
          setIsAdding(isOpen);
          if (isOpen) setPicked(null);
        }}
      >
        <PopoverTrigger asChild>
          <Button variant="outline" size="sm" disabled={columns.length === 0}><ListFilter className="h-3.5 w-3.5" /> Filter</Button>
        </PopoverTrigger>
        <PopoverContent className={cn(!picked && 'p-0')}>
          {picked ? (
            <>
              <button type="button" onClick={() => setPicked(null)} title="Choose another column" className="mb-2 flex max-w-full items-center gap-1 text-sm font-medium hover:text-muted-foreground">
                <ChevronLeft className="h-4 w-4 shrink-0" /> <span className="truncate">{picked.name}</span>
              </button>
              <FilterEditor
                key={picked.name}
                column={picked}
                initial={conditionOf(picked.name)}
                onChange={(condition) => change({ column: picked.name }, condition)}
              />
            </>
          ) : <ColumnPicker columns={columns} onPick={setPicked} />}
        </PopoverContent>
      </Popover>

      {filters.map((filter) => {
        const { column, condition, chartId } = filter;
        const editable = columns.find(({ name }) => isSameName(name, column));
        const description = describeCondition(condition);
        return (
          <Popover key={`${chartId} ${column}`}>
            <div className={cn('flex h-8 max-w-full items-center rounded-md border bg-accent/40 text-xs', !editable && 'opacity-60')}>
              <PopoverTrigger asChild>
                <button
                  type="button"
                  disabled={!editable}
                  title={editable ? `${column}: ${description}\nClick to change` : 'None of the charts has this column'}
                  className="flex h-full min-w-0 items-center gap-1.5 rounded-l-md pl-2.5 pr-1.5 enabled:hover:bg-accent"
                >
                  <span className="shrink-0 text-muted-foreground">{column}</span> <span className="truncate font-medium">{description}</span>
                </button>
              </PopoverTrigger>
              <button type="button" onClick={() => change(filter, null)} title="Remove this filter" aria-label={`Remove the filter for ${column}`} className="flex h-full items-center rounded-r-md px-1.5 text-muted-foreground hover:bg-accent hover:text-foreground">
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            {editable && (
              <PopoverContent aria-label={`Filter for ${column}`}>
                <FilterEditor column={editable} initial={condition} onChange={(next) => change({ column, chartId }, next)} />
              </PopoverContent>
            )}
          </Popover>
        );
      })}

      {filters.length > 1 && <Button variant="ghost" size="sm" onClick={() => onChange(() => [])}>Clear all</Button>}
      {filters.length === 0 && columns.length > 0 && (
        <p className="text-xs text-muted-foreground">or click a bar, slice or point to see only what belongs to it</p>
      )}
    </div>
  );
};

const ColumnPicker: React.FC<{ columns: readonly FilterColumn[]; onPick: (column: FilterColumn) => void }> = ({ columns, onPick }) => (
  <Command>
    <CommandInput placeholder="Filter by column" />
    <CommandList className="p-1">
      <CommandEmpty>No such column</CommandEmpty>
      {columns.map((column) => {
        const Icon = KIND_ICONS[column.kind];
        return (
          <CommandItem key={`${column.kind} ${column.name}`} value={`${column.name} ${column.kind}`} onSelect={() => onPick(column)}>
            <Icon className="text-muted-foreground" /> <span className="truncate">{column.name}</span>
          </CommandItem>
        );
      })}
    </CommandList>
  </Command>
);

/**
 * A value that is passed on once it has not changed for a moment, or when the component
 * goes away. Nothing (`null`) waits for that, so that a filter can be emptied and filled again.
 */
function useSettledValue<T>(initial: T | null, onSettle: (value: T | null) => void): [T | null, (value: T | null) => void] {
  const [value, setValue] = useState(initial);
  const waiting = useRef<{ value: T | null; timer?: number } | null>(null);
  const callback = useRef(onSettle);
  useEffect(() => { callback.current = onSettle; });

  const settle = useRef(() => {
    if (!waiting.current) return;
    window.clearTimeout(waiting.current.timer);
    const { value: settled } = waiting.current;
    waiting.current = null;
    callback.current(settled);
  });
  useEffect(() => settle.current, []);

  return [value, (next) => {
    setValue(next);
    window.clearTimeout(waiting.current?.timer);
    waiting.current = { value: next, timer: next === null ? undefined : window.setTimeout(settle.current, PAUSE_MS) };
  }];
}

interface EditorProps {
  column: FilterColumn;
  condition: FilterCondition | null;
  onChange: (condition: FilterCondition | null) => void;
}

const FilterEditor: React.FC<{ column: FilterColumn; initial: FilterCondition | null; onChange: EditorProps['onChange'] }> = ({ column, initial, onChange }) => {
  const [condition, setCondition] = useSettledValue(initial, onChange);
  const Editor = { category: ValuesEditor, datetime: DatesEditor, numeric: NumbersEditor }[column.kind];
  return <Editor column={column} condition={condition} onChange={setCondition} />;
};

interface Option {
  value: string | null;
  rows?: number;
}

const ValuesEditor: React.FC<EditorProps> = ({ column, condition, onChange }) => {
  const [search, setSearch] = useState('');
  const [found, setFound] = useState<Option[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let isCurrent = true;
    const load = () => (executeReadQuery(valuesSql(column, search.trim(), MAX_VALUES)) as Promise<ArrowTable>).then(
      (table) => { if (isCurrent) setFound(table.toArray().map(({ value, n }) => ({ value: value as string | null, rows: Number(n) }))); },
      (e: unknown) => { if (isCurrent) setError(toErrorMessage(e)); }
    );
    const timer = window.setTimeout(load, search ? PAUSE_MS : 0);
    return () => {
      isCurrent = false;
      window.clearTimeout(timer);
    };
  }, [column, search]);

  const chosen = condition?.kind === 'values' ? condition.values : [];
  const toggle = (value: string | null) => {
    const values = chosen.includes(value) ? chosen.filter((other) => other !== value) : [...chosen, value];
    onChange(values.length > 0 ? { kind: 'values', values } : null);
  };

  if (error) return <p role="alert" className="text-xs text-red-700 dark:text-red-300">{error}</p>;
  if (!found) return <div className="h-32 animate-pulse rounded-md bg-muted/40" />;
  // Chosen values can be rarer than the ones in the list
  const options: Option[] = search ? found : [...chosen.filter((value) => !found.some((option) => option.value === value)).map((value) => ({ value })), ...found];
  return (
    <div className="space-y-2">
      {(search || found.length > 8) && <SearchInput value={search} onChange={setSearch} label="Find values" />}
      <ul className="-mx-1 max-h-64 overflow-y-auto">
        {options.map(({ value, rows }) => (
          <li key={value === null ? 'missing' : `value ${value}`}>
            <label className="flex cursor-pointer items-center gap-2 rounded-sm px-1 py-1 text-sm hover:bg-accent">
              <input type="checkbox" checked={chosen.includes(value)} onChange={() => toggle(value)} />
              <span className={cn('min-w-0 flex-1 truncate', !value && 'italic text-muted-foreground')} title={value ?? undefined}>{nameValue(value)}</span>
              {rows !== undefined && <span className="text-xs tabular-nums text-muted-foreground">{rows.toLocaleString('en-US')}</span>}
            </label>
          </li>
        ))}
        {options.length === 0 && <li className="px-1 py-2 text-xs text-muted-foreground">Nothing matches “{search}”</li>}
      </ul>
      {found.length === MAX_VALUES && <p className="text-xs text-muted-foreground">The {MAX_VALUES} most frequent. Search to find others.</p>}
    </div>
  );
};

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** Whether typing a date is done: the year grows from 0002 to 2025 */
const isPlausible = (day: string) => day === '' || /^[1-9]\d{3}-/.test(day);

const DatesEditor: React.FC<EditorProps> = ({ column, condition, onChange }) => {
  // What is typed has to stay in the fields until it is a date
  const [days, setDays] = useState(() => {
    const { first = '', last = '' } = condition?.kind === 'dates' ? daysOf(condition) : {};
    return { first, last };
  });
  const changeDays = (changes: Partial<typeof days>) => {
    const next = { ...days, ...changes };
    setDays(next);
    if (!isPlausible(next.first) || !isPlausible(next.last)) return;
    onChange(next.first || next.last ? { kind: 'dates', grain: 'day', from: next.first || undefined, to: next.last || undefined } : null);
  };
  const periods = column.range ? suggestPeriods(column.range) : [];
  const [oldest, newest] = (column.range ?? []).map((moment) => new Date(moment));

  return (
    <div className="space-y-3">
      {periods.length > 0 && (
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Periods">
          {periods.map((period) => {
            const isChosen = JSON.stringify(period) === JSON.stringify(condition);
            const description = describeCondition(period);
            return (
              <Button
                key={description}
                size="sm"
                variant={isChosen ? 'default' : 'outline'}
                aria-pressed={isChosen}
                className="h-7 px-2 text-xs"
                onClick={() => {
                  setDays({ first: '', last: '' });
                  onChange(isChosen ? null : period);
                }}
              >
                {capitalize(description)}
              </Button>
            );
          })}
        </div>
      )}
      <div className="grid grid-cols-2 gap-2">
        {([['first', 'From'], ['last', 'To']] as const).map(([side, label]) => (
          <div key={side} className="space-y-1">
            <Label htmlFor={`filter-${side}`} className="text-xs text-muted-foreground">{label}</Label>
            <Input id={`filter-${side}`} type="date" value={days[side]} onChange={(event) => changeDays({ [side]: event.target.value })} className="h-8 px-2 text-xs md:text-xs" />
          </div>
        ))}
      </div>
      {oldest && newest && (
        <p className="text-xs text-muted-foreground">
          The data goes from {[oldest, newest].map((date) => date.toLocaleDateString('en-US', { timeZone: 'UTC', dateStyle: 'medium' })).join(' to ')}.
        </p>
      )}
    </div>
  );
};

const NumbersEditor: React.FC<EditorProps> = ({ column, condition, onChange }) => {
  const [range, setRange] = useState<{ min?: number; max?: number }>({});
  const { min, above, max } = condition?.kind === 'numbers' ? condition : {};
  const [texts, setTexts] = useState({ min: String(min ?? above ?? ''), max: String(max ?? '') });

  useEffect(() => {
    let isCurrent = true;
    (executeReadQuery(numberRangeSql(column)) as Promise<ArrowTable>).then(
      (table) => { if (isCurrent) setRange({ min: table.getChild('min')?.get(0) ?? undefined, max: table.getChild('max')?.get(0) ?? undefined }); },
      // The fields work without it
      (error: unknown) => logger.warn(`Could not read the range of ${column.name}:`, error)
    );
    return () => { isCurrent = false; };
  }, [column]);

  const changeTexts = (changes: Partial<typeof texts>) => {
    const next = { ...texts, ...changes };
    setTexts(next);
    const [from, to] = [next.min, next.max].map((text) => (text.trim() === '' ? undefined : Number(text)));
    if (Number.isNaN(from) || Number.isNaN(to)) return;
    onChange(from === undefined && to === undefined ? null : { kind: 'numbers', min: from, max: to });
  };

  return (
    <div className="grid grid-cols-2 gap-2">
      {([['min', 'From'], ['max', 'To']] as const).map(([side, label]) => (
        <div key={side} className="space-y-1">
          <Label htmlFor={`filter-${side}`} className="text-xs text-muted-foreground">{label}</Label>
          <Input
            id={`filter-${side}`}
            type="number"
            step="any"
            value={texts[side]}
            placeholder={range[side]?.toLocaleString('en-US', { maximumFractionDigits: 2 })}
            onChange={(event) => changeTexts({ [side]: event.target.value })}
            className="h-8 px-2 text-xs md:text-xs"
          />
        </div>
      ))}
    </div>
  );
};

'use client';

import React from 'react';
import { Braces, CalendarDays, ChevronLeft, ChevronRight, Hash, Type, type LucideIcon } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Label } from '@/components/ui/Label';
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '@/components/ui/Select';
import { Switch } from '@/components/ui/Switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/Tabs';
import {
  AGGREGATE_LABELS,
  chartAggregates,
  chartFields,
  chartTitle,
  DEFAULT_BINS,
  DEFAULT_LIMITS,
  measureLabel,
  resolveTimeGrain,
  type ChartColumn,
  type ChartConfig,
  type ChartSource,
  type ColumnKind,
  type FieldSpec,
  type TimeGrain,
} from '@/lib/chartQuery';
import type { CatalogTable } from '@/lib/schemaCatalog';

/** Radix Select has no empty value */
const NONE = '__none__';

const KIND_ICONS: Record<ColumnKind, LucideIcon> = { numeric: Hash, datetime: CalendarDays, category: Type, other: Braces };

const TIME_GRAINS: TimeGrain[] = ['none', 'second', 'minute', 'hour', 'day', 'week', 'month', 'quarter', 'year'];
const grainLabel = (grain: TimeGrain) => (grain === 'none' ? 'exact value' : grain);

interface SettingProps {
  id: string;
  label: string;
  children: React.ReactNode;
}

const Setting: React.FC<SettingProps> = ({ id, label, children }) => (
  <div className="space-y-1.5">
    <Label htmlFor={id} className="text-xs text-muted-foreground">{label}</Label>
    {children}
  </div>
);

interface ChoiceProps<T extends string> {
  id: string;
  label: string;
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (value: T) => void;
}

function Choice<T extends string>({ id, label, value, options, onChange }: ChoiceProps<T>) {
  return (
    <Setting id={id} label={label}>
      <Select value={value} onValueChange={(next) => onChange(next as T)}>
        <SelectTrigger id={id} className="h-9"><SelectValue /></SelectTrigger>
        <SelectContent>
          {options.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}
        </SelectContent>
      </Select>
    </Setting>
  );
}

interface ColumnSelectProps {
  spec: FieldSpec;
  value: string | undefined;
  columns: readonly ChartColumn[];
  onChange: (column: string | undefined) => void;
}

const ColumnSelect: React.FC<ColumnSelectProps> = ({ spec, value, columns, onChange }) => {
  const id = `chart-${spec.field}`;
  const options = columns.filter(({ kind }) => spec.kinds.includes(kind));
  return (
    <Setting id={id} label={spec.required ? spec.label : `${spec.label} (optional)`}>
      <Select value={value ?? (spec.required ? '' : NONE)} onValueChange={(next) => onChange(next === NONE ? undefined : next)}>
        <SelectTrigger id={id} className="h-9"><SelectValue placeholder="Choose a column" /></SelectTrigger>
        <SelectContent>
          {!spec.required && <SelectItem value={NONE}>None</SelectItem>}
          {options.map(({ name, kind, type }) => {
            const Icon = KIND_ICONS[kind];
            return (
              <SelectItem key={name} value={name} title={type}>
                <span className="flex min-w-0 items-center gap-2 pr-1">
                  <Icon className="h-3.5 w-3.5 shrink-0 text-muted-foreground" /><span className="truncate">{name}</span>
                </span>
              </SelectItem>
            );
          })}
        </SelectContent>
      </Select>
    </Setting>
  );
};

interface NumberSettingProps {
  id: string;
  label: string;
  value: number | undefined;
  placeholder: string;
  max: number;
  onChange: (value: number | undefined) => void;
}

const NumberSetting: React.FC<NumberSettingProps> = ({ id, label, value, placeholder, max, onChange }) => (
  <Setting id={id} label={label}>
    <Input
      id={id}
      type="number"
      min={1}
      max={max}
      value={value ?? ''}
      placeholder={placeholder}
      onChange={(event) => {
        const next = Math.trunc(event.target.valueAsNumber);
        onChange(next >= 1 ? Math.min(next, max) : undefined);
      }}
      className="h-9"
    />
  </Setting>
);

interface ToggleProps {
  id: string;
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}

const Toggle: React.FC<ToggleProps> = ({ id, label, checked, onChange }) => (
  <div className="flex items-center justify-between">
    <Label htmlFor={id} className="font-normal">{label}</Label>
    <Switch id={id} checked={checked} onCheckedChange={onChange} />
  </div>
);

interface ChartConfigSidebarProps {
  source: ChartSource;
  onSourceChange: (source: ChartSource) => void;
  tables: readonly CatalogTable[];
  /** SQL of the most recent query result */
  latestQuery: string | null;
  /** Null until the source's columns are known */
  config: ChartConfig | null;
  columns: readonly ChartColumn[];
  onConfigChange: (config: ChartConfig) => void;
  isCollapsed: boolean;
  onCollapseToggle: () => void;
}

export const ChartConfigSidebar: React.FC<ChartConfigSidebarProps> = ({
  source,
  onSourceChange,
  tables,
  latestQuery,
  config,
  columns,
  onConfigChange,
  isCollapsed,
  onCollapseToggle
}) => {
  if (isCollapsed) {
    return (
      <Button onClick={onCollapseToggle} variant="ghost" size="icon" title="Show chart settings" aria-label="Show chart settings">
        <ChevronLeft className="h-4 w-4" />
      </Button>
    );
  }

  const queries = [
    ...(source.kind === 'query' ? [{ value: 'query:current', sql: source.sql, label: source.sql === latestQuery ? 'Latest query result' : 'Charted query' }] : []),
    ...(latestQuery !== null && !(source.kind === 'query' && source.sql === latestQuery) ? [{ value: 'query:latest', sql: latestQuery, label: 'Latest query result' }] : []),
  ];

  return (
    <div className="w-full space-y-4 rounded-lg border p-4">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold">Chart settings</h3>
        <Button onClick={onCollapseToggle} variant="ghost" size="icon" className="hidden h-7 w-7 lg:inline-flex" title="Hide chart settings" aria-label="Hide chart settings">
          <ChevronRight className="h-4 w-4" />
        </Button>
      </div>

      <Setting id="chart-source" label="Data">
        <Select
          value={source.kind === 'table' ? `table:${source.name}` : 'query:current'}
          onValueChange={(value) => {
            const query = queries.find((option) => option.value === value);
            onSourceChange(query ? { kind: 'query', sql: query.sql } : { kind: 'table', name: value.slice('table:'.length) });
          }}
        >
          <SelectTrigger id="chart-source" className="h-9"><SelectValue /></SelectTrigger>
          <SelectContent>
            {queries.length > 0 && (
              <SelectGroup>
                <SelectLabel>Queries</SelectLabel>
                {queries.map(({ value, sql, label }) => <SelectItem key={value} value={value} title={sql.slice(0, 500)}>{label}</SelectItem>)}
              </SelectGroup>
            )}
            {tables.length > 0 && (
              <SelectGroup>
                <SelectLabel>Tables</SelectLabel>
                {tables.map(({ name }) => <SelectItem key={name} value={`table:${name}`}>{name}</SelectItem>)}
              </SelectGroup>
            )}
          </SelectContent>
        </Select>
      </Setting>

      {config && (
        <Tabs defaultValue="data">
          <TabsList className="grid h-9 w-full grid-cols-2">
            <TabsTrigger value="data">Columns</TabsTrigger>
            <TabsTrigger value="appearance">Appearance</TabsTrigger>
          </TabsList>
          <TabsContent value="data" className="space-y-3 pt-3">
            <ColumnSettings config={config} columns={columns} onConfigChange={onConfigChange} />
          </TabsContent>
          <TabsContent value="appearance" className="space-y-3 pt-3">
            <AppearanceSettings config={config} onConfigChange={onConfigChange} />
          </TabsContent>
        </Tabs>
      )}
    </div>
  );
};

const ColumnSettings: React.FC<{
  config: ChartConfig;
  columns: readonly ChartColumn[];
  onConfigChange: (config: ChartConfig) => void;
}> = ({ config, columns, onConfigChange }) => {
  const { type } = config;
  const change = (changes: Partial<ChartConfig>) => onConfigChange({ ...config, ...changes });
  const x = columns.find(({ name }) => name === config.x);
  const aggregates = chartAggregates(type);
  const fields = chartFields(config);
  const isRanked = x?.kind === 'category' && (type === 'bar' || type === 'heatmap' || type === 'box');

  return (
    <>
      {fields.filter(({ field }) => field !== 'y' || aggregates.length === 0).map((spec) => (
        <ColumnSelect key={spec.field} spec={spec} value={config[spec.field]} columns={columns} onChange={(column) => change({ [spec.field]: column })} />
      ))}

      {aggregates.length > 0 && (
        <div className="grid grid-cols-2 gap-2">
          <Choice
            id="chart-aggregate"
            label="Measure"
            value={config.aggregate}
            options={aggregates.map((value) => ({ value, label: AGGREGATE_LABELS[value] }))}
            onChange={(aggregate) => change({ aggregate })}
          />
          {fields.filter(({ field }) => field === 'y').map((spec) => (
            <ColumnSelect key={spec.field} spec={{ ...spec, label: 'of' }} value={config.y} columns={columns} onChange={(y) => change({ y })} />
          ))}
        </div>
      )}

      {x?.kind === 'datetime' && type !== 'scatter' && (
        <Choice
          id="chart-time-grain"
          label={`Group ${x.name} by`}
          value={config.timeGrain}
          options={[
            { value: 'auto' as const, label: `Automatic (${grainLabel(resolveTimeGrain({ type, timeGrain: 'auto' }, x))})` },
            ...TIME_GRAINS.map((value) => ({ value, label: grainLabel(value) })),
          ]}
          onChange={(timeGrain) => change({ timeGrain })}
        />
      )}

      {isRanked && (
        <Choice
          id="chart-sort"
          label="Order"
          value={config.sort}
          options={[{ value: 'value' as const, label: 'Largest first' }, { value: 'label' as const, label: 'Alphabetical' }]}
          onChange={(sort) => change({ sort })}
        />
      )}
      {(isRanked || type === 'pie') && (
        <NumberSetting
          id="chart-limit"
          label={type === 'pie' ? 'Most slices' : 'Most categories'}
          value={config.limit}
          placeholder={String(DEFAULT_LIMITS[type] ?? 30)}
          max={type === 'pie' ? 50 : 500}
          onChange={(limit) => change({ limit })}
        />
      )}
      {type === 'histogram' && (
        <NumberSetting id="chart-bins" label="Bins (approximate)" value={config.bins} placeholder={String(DEFAULT_BINS)} max={500} onChange={(bins) => change({ bins })} />
      )}
    </>
  );
};

const AppearanceSettings: React.FC<{
  config: ChartConfig;
  onConfigChange: (config: ChartConfig) => void;
}> = ({ config, onConfigChange }) => {
  const { type } = config;
  const change = (changes: Partial<ChartConfig>) => onConfigChange({ ...config, ...changes });
  const hasAxes = type !== 'pie' && type !== 'number';
  const isMeasured = chartAggregates(type).length > 0;

  return (
    <>
      <Setting id="chart-title" label="Title">
        <Input id="chart-title" value={config.title ?? ''} placeholder={chartTitle(config)} onChange={(event) => change({ title: event.target.value || undefined })} className="h-9" />
      </Setting>
      {hasAxes && (
        <div className="grid grid-cols-2 gap-2">
          <Setting id="chart-x-title" label="X axis title">
            <Input id="chart-x-title" value={config.xTitle ?? ''} placeholder={config.x} onChange={(event) => change({ xTitle: event.target.value || undefined })} className="h-9" />
          </Setting>
          <Setting id="chart-y-title" label="Y axis title">
            <Input id="chart-y-title" value={config.yTitle ?? ''} placeholder={type === 'heatmap' ? config.series : isMeasured ? measureLabel(config) : config.y} onChange={(event) => change({ yTitle: event.target.value || undefined })} className="h-9" />
          </Setting>
        </div>
      )}
      {(type === 'bar' || type === 'area') && config.series && (
        <Toggle id="chart-stacked" label="Stack series" checked={config.stacked} onChange={(stacked) => change({ stacked })} />
      )}
      {type === 'bar' && (
        <Toggle id="chart-horizontal" label="Horizontal bars" checked={config.horizontal} onChange={(horizontal) => change({ horizontal })} />
      )}
      {hasAxes && type !== 'heatmap' && (
        <Toggle id="chart-log" label="Logarithmic scale" checked={config.logScale} onChange={(logScale) => change({ logScale })} />
      )}
      {type !== 'heatmap' && type !== 'box' && type !== 'histogram' && type !== 'number' && (
        <Toggle
          id="chart-legend"
          label="Legend"
          checked={config.showLegend ?? (type === 'pie' ? false : config.series !== undefined)}
          onChange={(showLegend) => change({ showLegend })}
        />
      )}
    </>
  );
};

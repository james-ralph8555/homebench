'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ChartColumnIcon, ChevronDown, Download, LayoutDashboard, LoaderCircle, Plus, RefreshCw, Sparkles, Upload } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/DropdownMenu';
import { useLiveQuery } from '@/hooks/useLiveQuery';
import type { SchemaCatalog } from '@/hooks/useSchemaCatalog';
import { loadChart, profileSource } from '@/lib/chartData';
import { exportDashboard } from '@/lib/chartExportUtils';
import { chartTitle, columnKind, suggestDashboard, type ChartColumn, type ChartSource, type ChartWidth } from '@/lib/chartQuery';
import { chooseMark, describeCondition, filterColumns, isChosenIn, resolveLatest, type Choice, type DashboardFilter } from '@/lib/dashboardFilters';
import { addCharts, changeFilters, moveChart, readFilters, removeChart, restoreChart, updateChart, watchCharts } from '@/lib/dashboardStore';
import type { SavedChart } from '@/lib/queryStore';
import type { CatalogTable } from '@/lib/schemaCatalog';
import { toast } from '@/lib/toast';
import { cn, toErrorMessage } from '@/lib/utils';
import { DashboardCard, figureForCard, MAX_CARD_POINTS } from './DashboardCard';
import { DashboardFilters } from './DashboardFilters';

/** Narrow cards pair up on small screens; everything else gets the full width there. */
const WIDTH_CLASSES: Record<ChartWidth, string> = {
  3: 'col-span-6 lg:col-span-3',
  4: 'col-span-12 md:col-span-6 lg:col-span-4',
  6: 'col-span-12 lg:col-span-6',
  12: 'col-span-12',
};

const reportError = (title: string) => (error: unknown) => toast({ variant: 'error', title, description: toErrorMessage(error) });

interface SourceColumns {
  source: ChartSource;
  columns: ChartColumn[];
}

/** The columns of everything that is charted, or null until they are known. Leaves out sources that cannot be read. */
function useSourceColumns(charts: readonly SavedChart[] | null, tables: readonly CatalogTable[]): SourceColumns[] | null {
  const [profiles, setProfiles] = useState<SourceColumns[] | null>(null);
  const sources = JSON.stringify([...new Set(charts?.map(({ source }) => JSON.stringify(source)))]);

  useEffect(() => {
    let isCurrent = true;
    const profiling = (JSON.parse(sources) as string[]).map(async (text) => {
      const source = JSON.parse(text) as ChartSource;
      return { source, columns: (await profileSource(source, tables)).columns };
    });
    void Promise.allSettled(profiling).then((settled) => {
      if (isCurrent) setProfiles(settled.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : [])));
    });
    return () => { isCurrent = false; };
  }, [sources, tables]);
  return profiles;
}

/** What a chart has to limit its rows to, and what was chosen in the chart itself. */
function filtersFor(chart: SavedChart, filters: readonly DashboardFilter[]): { filters: Choice[]; chosen: Choice[] } {
  const isOwn = (filter: DashboardFilter) => isChosenIn(filter, chart);
  return { filters: filters.filter((filter) => !isOwn(filter)), chosen: filters.filter(isOwn) };
}

interface DashboardProps {
  catalog: SchemaCatalog;
  theme: 'light' | 'dark';
  /** Most points to draw individually */
  maxPoints: number;
  onNewChart: () => void;
  onEditChart: (chart: SavedChart) => void;
  onOpenQuery: (sql: string, label: string) => void;
  onImportData: () => void;
  onLoadSampleData: () => void;
}

/** Saved charts, drawn from the current data. */
export const Dashboard: React.FC<DashboardProps> = ({
  catalog,
  theme,
  maxPoints,
  onNewChart,
  onEditChart,
  onOpenQuery,
  onImportData,
  onLoadSampleData,
}) => {
  const { tables } = catalog;
  const [charts, setCharts] = useState<SavedChart[] | null>(null);
  const [task, setTask] = useState<'suggest' | 'export' | null>(null);
  const [draggedId, setDraggedId] = useState<number | null>(null);
  const [dropId, setDropId] = useState<number | null>(null);
  const cardPoints = Math.min(maxPoints, MAX_CARD_POINTS);

  useEffect(() => watchCharts(setCharts, reportError('Could not load the dashboard')), []);

  const savedFilters = useLiveQuery(readFilters);
  const profiles = useSourceColumns(charts, tables);
  const columns = useMemo(() => filterColumns(profiles ?? []), [profiles]);
  /** The filters in dates, or null until it is known what the latest ones are */
  const filters = useMemo(() => {
    if (!savedFilters || (!profiles && savedFilters.some(({ condition }) => condition.kind === 'latest'))) return null;
    return resolveLatest(savedFilters, profiles?.map((profile) => profile.columns) ?? []);
  }, [savedFilters, profiles]);

  const updateFilters = useCallback((change: (current: DashboardFilter[]) => DashboardFilter[]) => {
    changeFilters(change).catch(reportError('Could not change the filters'));
  }, []);
  const choose = useCallback((chartId: number, choices: Choice[], isAdding: boolean) => {
    updateFilters((current) => chooseMark(current, chartId, choices, isAdding));
  }, [updateFilters]);

  const run = async (kind: 'suggest' | 'export', failure: string, work: () => Promise<void>) => {
    setTask(kind);
    await work().catch(reportError(failure));
    setTask(null);
  };

  const suggestFor = (name: string) => run('suggest', `Could not chart ${name}`, async () => {
    const source: ChartSource = { kind: 'table', name };
    const { columns } = await profileSource(source, tables);
    const identity = (chart: Pick<SavedChart, 'source' | 'config'>) => JSON.stringify([chart.source, chart.config]);
    const existing = new Set(charts?.map(identity));
    const missing = suggestDashboard(columns).map((chart) => ({ source, ...chart })).filter((chart) => !existing.has(identity(chart)));
    if (missing.length === 0) toast({ title: `The suggested charts for ${name} are already here` });
    await addCharts(missing);
  });

  const exportPage = (all: readonly SavedChart[], current: readonly DashboardFilter[]) => run('export', 'Could not export the dashboard', async () => {
    const loading = all.map(async (chart) => {
      const { source, config, width } = chart;
      const { filters: applied, chosen } = filtersFor(chart, current);
      const figure = figureForCard(await loadChart(source, config, tables, cardPoints, applied), theme, chosen);
      return figure ? [{ title: config.title || chartTitle(config), figure, width }] : [];
    });
    const cards = (await Promise.all(loading.map((card) => card.catch(() => [])))).flat();
    if (cards.length === 0) throw new Error('None of the charts has anything to show.');
    const fileName = await exportDashboard(cards, theme, current.map(({ column, condition }) => `${column}: ${describeCondition(condition)}`));
    const left = all.length - cards.length;
    toast({
      variant: 'success',
      title: `Exported ${fileName}`,
      description: left > 0 ? `${left} ${left === 1 ? 'chart' : 'charts'} without anything to show left out` : undefined,
    });
  });

  const move = (id: number, targetId: number) => void moveChart(id, targetId).catch(reportError('Could not move the chart'));

  const remove = (chart: SavedChart) => {
    removeChart(chart.id).then(
      () => toast({
        title: `Removed ${chart.config.title || chartTitle(chart.config)}`,
        action: { label: 'Undo', onClick: () => void restoreChart(chart).catch(reportError('Could not bring the chart back')) },
      }),
      reportError('Could not remove the chart')
    );
  };

  if (!charts || !savedFilters || !filters || !catalog.isLoaded) {
    return catalog.error ? (
      <p role="alert" className="py-20 text-center text-sm text-red-700 dark:text-red-300">{catalog.error}</p>
    ) : (
      <div className="animate-pulse stable-skeleton-visualization" />
    );
  }

  const chartable = tables.filter(({ columns }) => columns.some(({ type }) => columnKind(type) !== 'other'));
  const suggestIcon = task === 'suggest' ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />;
  const suggestButton = chartable.length === 1 ? (
    <Button variant="secondary" size="sm" disabled={task !== null} onClick={() => void suggestFor(chartable[0].name)}>
      {suggestIcon} Add charts for {chartable[0].name}
    </Button>
  ) : chartable.length > 1 && (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="secondary" size="sm" disabled={task !== null}>
          {suggestIcon} Add charts for a table <ChevronDown className="h-3.5 w-3.5" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="max-h-72 max-w-xs overflow-y-auto">
        {chartable.map(({ name }) => <DropdownMenuItem key={name} onSelect={() => void suggestFor(name)}>{name}</DropdownMenuItem>)}
      </DropdownMenuContent>
    </DropdownMenu>
  );

  if (charts.length === 0) {
    return (
      <div className="flex flex-col items-center gap-3 rounded-lg border border-dashed px-6 py-20 text-center">
        <LayoutDashboard className="h-8 w-8 text-muted-foreground" />
        <div>
          <h3 className="font-semibold">Your dashboard is empty</h3>
          <p className="text-sm text-muted-foreground">
            {chartable.length > 0
              ? 'Start with suggested charts, or save one from the Visualization page. They always show your current data.'
              : 'Import some data first. The charts you save here always show its current state.'}
          </p>
        </div>
        <div className="flex flex-wrap justify-center gap-2">
          {chartable.length > 0 ? (
            <>
              {suggestButton}
              <Button variant="outline" size="sm" onClick={onNewChart}><ChartColumnIcon className="h-3.5 w-3.5" /> New chart</Button>
            </>
          ) : (
            <>
              <Button size="sm" onClick={onImportData}><Upload className="h-3.5 w-3.5" /> Import data</Button>
              <Button variant="secondary" size="sm" onClick={onLoadSampleData}><Sparkles className="h-3.5 w-3.5" /> Load sample data</Button>
            </>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">Dashboard</h2>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" disabled={catalog.isLoading} onClick={() => void catalog.refresh()} title="Read the data again">
            <RefreshCw className={cn('h-3.5 w-3.5', catalog.isLoading && 'animate-spin')} /> Refresh
          </Button>
          <Button variant="outline" size="sm" disabled={task !== null} onClick={() => void exportPage(charts, filters)} title="Save all charts as one interactive web page">
            {task === 'export' ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />} Export
          </Button>
          {suggestButton}
          <Button size="sm" onClick={onNewChart}><Plus className="h-3.5 w-3.5" /> New chart</Button>
        </div>
      </div>

      <DashboardFilters filters={savedFilters} columns={columns} onChange={updateFilters} />

      <div className="grid grid-cols-12 gap-4">
        {charts.map((chart, i) => (
          <section
            key={chart.id}
            data-testid="dashboard-card"
            onDragOver={(event) => {
              if (draggedId === null) return;
              event.preventDefault();
              setDropId(chart.id);
            }}
            onDrop={(event) => {
              if (draggedId === null) return;
              event.preventDefault();
              move(draggedId, chart.id);
            }}
            className={cn(
              'flex min-w-0 flex-col rounded-lg border p-3',
              WIDTH_CLASSES[chart.width],
              draggedId === chart.id && 'opacity-50',
              dropId === chart.id && draggedId !== chart.id && 'ring-2 ring-ring'
            )}
          >
            <DashboardCard
              chart={chart}
              tables={tables}
              theme={theme}
              maxPoints={cardPoints}
              {...filtersFor(chart, filters)}
              onChoose={choose}
              onEdit={() => onEditChart(chart)}
              onOpenQuery={onOpenQuery}
              onWidthChange={(width) => void updateChart(chart.id, { width }).catch(reportError('Could not resize the chart'))}
              onMoveEarlier={i > 0 ? () => move(chart.id, charts[i - 1].id) : undefined}
              onMoveLater={i < charts.length - 1 ? () => move(chart.id, charts[i + 1].id) : undefined}
              onRemove={() => remove(chart)}
              onDragStart={() => setDraggedId(chart.id)}
              onDragEnd={() => { setDraggedId(null); setDropId(null); }}
            />
          </section>
        ))}
      </div>
    </div>
  );
};

'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { Table as ArrowTable } from 'apache-arrow';
import { ChartColumnIcon, LayoutDashboard, LoaderCircle, Save, SquarePen } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { profileSource, type LoadedChart, type SourceProfile } from '@/lib/chartData';
import {
  buildChartQuery,
  chartTitle,
  findMissingField,
  suggestCharts,
  withChartType,
  type ChartColumn,
  type ChartConfig,
  type ChartSource,
} from '@/lib/chartQuery';
import { addCharts, updateChart } from '@/lib/dashboardStore';
import { executeReadQuery } from '@/lib/durableOperations';
import { canUseWebGL } from '@/lib/plotly';
import { buildFigure } from '@/lib/plotlyTransform';
import type { CatalogTable } from '@/lib/schemaCatalog';
import { toast } from '@/lib/toast';
import { cn, formatRowCount, toErrorMessage } from '@/lib/utils';
import { ChartConfigSidebar } from './ChartConfigSidebar';
import { ChartExportButton } from './ChartExportButton';
import { CHART_ICONS, ChartTypeSelector } from './ChartTypeSelector';
import { PlotlyChart } from './PlotlyChart';

/** What to chart. Kept by the parent because this component unmounts with its tab. */
export interface ChartState {
  source: ChartSource | null;
  config: ChartConfig | null;
  /** The chart of the dashboard this is an edited version of */
  savedId?: number;
}

interface VisualizationProps {
  state: ChartState;
  onStateChange: React.Dispatch<React.SetStateAction<ChartState>>;
  tables: readonly CatalogTable[];
  /** SQL of the most recent query result */
  latestQuery: string | null;
  theme: 'light' | 'dark';
  useWebGL: boolean;
  /** Most points to draw individually */
  maxPoints: number;
  onOpenQuery: (sql: string, label: string) => void;
  onImportData: () => void;
  onShowDashboard: () => void;
}

const NO_COLUMNS: ChartColumn[] = [];

/** Whether every column the settings name still exists, which it may not after switching the source. */
function fitsColumns({ x, y, series, size }: ChartConfig, columns: readonly ChartColumn[]): boolean {
  return [x, y, series, size].every((name) => name === undefined || columns.some((column) => column.name === name));
}

export const Visualization: React.FC<VisualizationProps> = ({
  state,
  onStateChange,
  tables,
  latestQuery,
  theme,
  useWebGL,
  maxPoints,
  onOpenQuery,
  onImportData,
  onShowDashboard,
}) => {
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(false);
  const [profile, setProfile] = useState<{ source: ChartSource; value: SourceProfile } | null>(null);
  const [chart, setChart] = useState<LoadedChart | null>(null);
  const [error, setError] = useState<string | null>(null);

  const { source: chosenSource, config: chosenConfig, savedId } = state;
  const source = useMemo<ChartSource | null>(() => {
    if (chosenSource && (chosenSource.kind === 'query' || tables.some(({ name }) => name === chosenSource.name))) return chosenSource;
    if (latestQuery !== null) return { kind: 'query', sql: latestQuery };
    return tables.length > 0 ? { kind: 'table', name: tables[0].name } : null;
  }, [chosenSource, tables, latestQuery]);

  // `tables` changes when the schema was reloaded, so this also notices new data
  useEffect(() => {
    if (!source) return;
    let isCurrent = true;
    setError(null);
    profileSource(source, tables).then(
      (value) => { if (isCurrent) setProfile({ source, value }); },
      (e: unknown) => { if (isCurrent) setError(toErrorMessage(e)); }
    );
    return () => { isCurrent = false; };
  }, [source, tables]);

  const isProfiled = profile !== null && profile.source === source;
  const columns = isProfiled ? profile.value.columns : NO_COLUMNS;
  const suggestions = useMemo(() => (columns.length > 0 ? suggestCharts(columns) : []), [columns]);
  const isChosenConfigUsable = chosenConfig !== null && columns.length > 0 && fitsColumns(chosenConfig, columns);
  const config = isChosenConfigUsable ? chosenConfig : suggestions[0] ?? null;
  const missingField = config && findMissingField(config, columns);

  // Appearance settings are not part of the SQL, so changing them queries nothing
  const sql = useMemo(
    () => (source && config && !missingField ? buildChartQuery(source, config, columns, maxPoints) : null),
    [source, config, missingField, columns, maxPoints]
  );
  const settings = useRef({ config, columns });
  useEffect(() => {
    settings.current = { config, columns };
  }, [config, columns]);

  useEffect(() => {
    const { config: queriedConfig, columns: queriedColumns } = settings.current;
    if (!sql || !queriedConfig) return;
    let isCurrent = true;
    setError(null);
    executeReadQuery(sql).then(
      (table) => { if (isCurrent) setChart({ sql, table: table as ArrowTable, config: queriedConfig, columns: queriedColumns, notFilteredBy: [] }); },
      (e: unknown) => { if (isCurrent) setError(toErrorMessage(e)); }
    );
    return () => { isCurrent = false; };
  }, [sql, tables]);

  // Until the next result arrives, keep drawing the last one with its own settings
  const isUpToDate = chart !== null && chart.sql === sql;
  const figure = useMemo(() => {
    if (!chart || chart.table.numRows === 0) return null;
    return buildFigure({
      table: chart.table,
      config: isUpToDate && config ? config : chart.config,
      columns: isUpToDate ? columns : chart.columns,
      theme,
      useWebGL: useWebGL && canUseWebGL(),
    });
  }, [chart, isUpToDate, config, columns, theme, useWebGL]);

  if (!source) {
    return (
      <div className="flex flex-col items-center gap-3 rounded-lg border border-dashed py-20 text-center">
        <ChartColumnIcon className="h-8 w-8 text-muted-foreground" />
        <div>
          <h3 className="font-semibold">Nothing to chart yet</h3>
          <p className="text-sm text-muted-foreground">Import some data, or run a query and choose Chart above its results.</p>
        </div>
        <Button variant="secondary" onClick={onImportData}>Import data</Button>
      </div>
    );
  }

  const changeConfig = (next: ChartConfig) => onStateChange({ ...state, source, config: next });
  const isLoading = !error && !missingField && !isUpToDate;
  const title = config ? config.title || chartTitle(config) : '';
  const finished = isUpToDate && figure && config ? { figure, table: chart.table, config, title, theme } : null;

  /** Save the chart, in place of the edited one if its id is given. */
  const save = async (replacedId?: number) => {
    if (!config) return;
    try {
      const isReplaced = replacedId !== undefined && await updateChart(replacedId, { source, config });
      if (!isReplaced) await addCharts([{ source, config, width: config.type === 'number' ? 3 : 6 }]);
      // Nothing but this, because the settings may have been changed while it was being saved
      onStateChange((current) => (current.savedId === savedId ? { ...current, savedId: undefined } : current));
      if (isReplaced) onShowDashboard();
      else toast({ variant: 'success', title: 'Added to the dashboard', action: { label: 'View', onClick: onShowDashboard } });
    } catch (e) {
      toast({ variant: 'error', title: 'Could not save the chart', description: toErrorMessage(e) });
    }
  };

  return (
    <div className={cn('grid items-start gap-4', isSidebarCollapsed ? 'lg:grid-cols-[minmax(0,1fr)_2.25rem]' : 'lg:grid-cols-[minmax(0,1fr)_19rem]')}>
      <div className="min-w-0 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          {config && <ChartTypeSelector value={config.type} onChange={(type) => changeConfig(withChartType(config, type, columns))} />}
          <div className="flex flex-wrap gap-2">
            {savedId !== undefined && (
              <Button size="sm" disabled={!finished} onClick={() => void save(savedId)}>
                <Save className="h-3.5 w-3.5" /> Save changes
              </Button>
            )}
            <Button variant="outline" size="sm" disabled={!finished} onClick={() => void save()}>
              <LayoutDashboard className="h-3.5 w-3.5" /> {savedId === undefined ? 'Add to dashboard' : 'Add as new chart'}
            </Button>
            <ChartExportButton chart={finished} />
          </div>
        </div>

        {suggestions.length > 1 && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-xs text-muted-foreground">Suggestions</span>
            {suggestions.map((suggestion) => {
              const Icon = CHART_ICONS[suggestion.type];
              return (
                <Button
                  key={suggestion.type}
                  variant="outline"
                  size="sm"
                  className="h-7 px-2 font-normal"
                  onClick={() => changeConfig(suggestion)}
                >
                  <Icon className="h-3.5 w-3.5 text-muted-foreground" /> {chartTitle(suggestion)}
                </Button>
              );
            })}
          </div>
        )}

        <div className="relative rounded-lg border p-2">
          {isLoading && <LoaderCircle className="absolute right-3 top-3 z-10 h-4 w-4 animate-spin text-muted-foreground" aria-label="Loading chart" />}
          {error ? (
            <div role="alert" className="p-4">
              <h4 className="text-sm font-semibold text-red-800 dark:text-red-200">This chart could not be made</h4>
              <pre className="mt-1 whitespace-pre-wrap font-mono text-xs text-red-700 dark:text-red-300">{error}</pre>
            </div>
          ) : missingField ? (
            <p className="py-24 text-center text-sm text-muted-foreground">
              Choose a column for <span className="font-medium text-foreground">{missingField.label}</span> in the chart settings.
            </p>
          ) : figure ? (
            <div className={cn('transition-opacity', isLoading && 'opacity-50')}>
              <PlotlyChart figure={figure} hasToolbar={figure.number === undefined} />
            </div>
          ) : (
            <p className="py-24 text-center text-sm text-muted-foreground">
              {isLoading ? 'Preparing chart…' : profile?.value.rowCount ? 'There are no values this chart can show.' : 'The source has no rows to chart.'}
            </p>
          )}
        </div>

        <div className="space-y-1 text-xs text-muted-foreground">
          {figure?.notes.map((note) => <p key={note}>{note}</p>)}
          {isProfiled && (
            <p data-testid="chart-source-size">
              Based on {formatRowCount(profile.value.rowCount)} of {source.kind === 'table' ? source.name : 'the query result'}
            </p>
          )}
        </div>

        {sql && (
          <details className="rounded-lg border text-sm">
            <summary className="cursor-pointer px-3 py-2 text-muted-foreground hover:text-foreground">SQL behind this chart</summary>
            <div className="space-y-2 border-t p-3">
              <pre className="max-h-72 overflow-auto font-mono text-xs">{sql}</pre>
              <Button variant="outline" size="sm" onClick={() => onOpenQuery(sql, title)}>
                <SquarePen className="h-3.5 w-3.5" /> Open in editor
              </Button>
            </div>
          </details>
        )}
      </div>

      <ChartConfigSidebar
        source={source}
        onSourceChange={(next) => onStateChange({ ...state, source: next, config })}
        tables={tables}
        latestQuery={latestQuery}
        config={config}
        columns={columns}
        onConfigChange={changeConfig}
        isCollapsed={isSidebarCollapsed}
        onCollapseToggle={() => setIsSidebarCollapsed((collapsed) => !collapsed)}
      />
    </div>
  );
};

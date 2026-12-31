'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Ellipsis, LoaderCircle } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuPortal,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/DropdownMenu';
import { loadChart, type LoadedChart } from '@/lib/chartData';
import { chartTitle, type ChartConfig, type ChartSource, type ChartWidth } from '@/lib/chartQuery';
import type { Choice } from '@/lib/dashboardFilters';
import { explainBlocked } from '@/lib/otherServers';
import { buildFigure, cardFigure, markChosen, type ChartFigure } from '@/lib/plotlyTransform';
import type { SavedChart } from '@/lib/queryStore';
import type { CatalogTable } from '@/lib/schemaCatalog';
import { toErrorMessage } from '@/lib/utils';
import { PlotlyChart } from './PlotlyChart';

/** Cards draw every point as SVG: browsers limit how many charts can use WebGL at a time. */
export const MAX_CARD_POINTS = 2000;

const WIDTHS: { value: ChartWidth; label: string }[] = [
  { value: 3, label: 'Quarter' },
  { value: 4, label: 'Third' },
  { value: 6, label: 'Half' },
  { value: 12, label: 'Full' },
];

/** What a card shows, with the chosen parts standing out, or null if there are no values. */
export function figureForCard(chart: LoadedChart, theme: 'light' | 'dark', chosen: readonly Choice[]): ChartFigure | null {
  if (chart.table.numRows === 0) return null;
  const figure = cardFigure(buildFigure({ ...chart, theme, useWebGL: false }));
  if (chart.notFilteredBy.length > 0) figure.notes = [...figure.notes, `Not filtered by ${chart.notFilteredBy.join(' or ')}`];
  return markChosen(figure, chosen);
}

interface DashboardCardProps {
  chart: SavedChart;
  tables: readonly CatalogTable[];
  theme: 'light' | 'dark';
  maxPoints: number;
  /** Limits its rows to those that pass */
  filters: readonly Choice[];
  /** What was chosen in this very chart */
  chosen: readonly Choice[];
  /** Has to stay the same, or all charts are drawn again */
  onChoose: (chartId: number, choices: Choice[], isAdding: boolean) => void;
  onEdit: () => void;
  onOpenQuery: (sql: string, label: string) => void;
  onWidthChange: (width: ChartWidth) => void;
  /** Undefined for the first and the last chart, which cannot move further */
  onMoveEarlier?: () => void;
  onMoveLater?: () => void;
  onRemove: () => void;
  onDragStart: () => void;
  onDragEnd: () => void;
}

export const DashboardCard: React.FC<DashboardCardProps> = ({
  chart,
  tables,
  theme,
  maxPoints,
  filters: currentFilters,
  chosen: currentlyChosen,
  onChoose,
  onEdit,
  onOpenQuery,
  onWidthChange,
  onMoveEarlier,
  onMoveLater,
  onRemove,
  onDragStart,
  onDragEnd,
}) => {
  const [loaded, setLoaded] = useState<LoadedChart | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Every change to the dashboard brings new objects, but only a different chart needs new data
  const definition = JSON.stringify([chart.source, chart.config, currentFilters]);
  const [source, config, filters] = useMemo(() => JSON.parse(definition) as [ChartSource, ChartConfig, Choice[]], [definition]);
  const choice = JSON.stringify(currentlyChosen);
  const chosen = useMemo(() => JSON.parse(choice) as Choice[], [choice]);

  useEffect(() => {
    let isCurrent = true;
    setIsLoading(true);
    setError(null);
    loadChart(source, config, tables, maxPoints, filters).then(
      (result) => { if (isCurrent) setLoaded(result); },
      // Without the excerpt of the SQL, which a card is too narrow for
      (e: unknown) => { if (isCurrent) setError(toErrorMessage(e).split(/\n+LINE \d+:/)[0]); }
    ).finally(() => { if (isCurrent) setIsLoading(false); });
    return () => { isCurrent = false; };
  }, [source, config, filters, tables, maxPoints]);

  const figure = useMemo(() => loaded && figureForCard(loaded, theme, chosen), [loaded, theme, chosen]);
  const choose = useCallback((choices: Choice[], isAdding: boolean) => onChoose(chart.id, choices, isAdding), [onChoose, chart.id]);
  const title = config.title || chartTitle(config);
  const height = config.type === 'number' ? 64 : 280;

  return (
    <>
      <header
        draggable
        onDragStart={(event) => {
          event.dataTransfer.effectAllowed = 'move';
          event.dataTransfer.setData('application/x-homebench-chart', String(chart.id));
          const card = event.currentTarget.parentElement;
          if (card) event.dataTransfer.setDragImage(card, 24, 24);
          onDragStart();
        }}
        onDragEnd={onDragEnd}
        className="flex cursor-grab items-center gap-1 active:cursor-grabbing"
      >
        <h3 className="min-w-0 flex-1 truncate text-sm font-medium" title={`${title}, from ${source.kind === 'table' ? source.name : 'a query'}`}>{title}</h3>
        {isLoading && <LoaderCircle className="h-3.5 w-3.5 shrink-0 animate-spin text-muted-foreground" aria-label="Loading chart" />}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" className="h-7 w-7 shrink-0 text-muted-foreground" title="Chart actions" aria-label={`Actions for ${title}`}>
              <Ellipsis className="h-4 w-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-48">
            <DropdownMenuItem onSelect={onEdit}>Edit chart</DropdownMenuItem>
            {loaded && <DropdownMenuItem onSelect={() => onOpenQuery(loaded.sql, title)}>Open SQL in editor</DropdownMenuItem>}
            <DropdownMenuSeparator />
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>Width</DropdownMenuSubTrigger>
              <DropdownMenuPortal>
                <DropdownMenuSubContent>
                  <DropdownMenuRadioGroup value={String(chart.width)} onValueChange={(value) => onWidthChange(Number(value) as ChartWidth)}>
                    {WIDTHS.map(({ value, label }) => <DropdownMenuRadioItem key={value} value={String(value)}>{label}</DropdownMenuRadioItem>)}
                  </DropdownMenuRadioGroup>
                </DropdownMenuSubContent>
              </DropdownMenuPortal>
            </DropdownMenuSub>
            {onMoveEarlier && <DropdownMenuItem onSelect={onMoveEarlier}>Move earlier</DropdownMenuItem>}
            {onMoveLater && <DropdownMenuItem onSelect={onMoveLater}>Move later</DropdownMenuItem>}
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={onRemove} className="text-red-600 dark:text-red-400">Remove</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </header>

      <div className="flex min-h-0 flex-1 flex-col justify-center">
        {error ? (
          <div role="alert" className="flex flex-col items-start justify-center gap-2 overflow-auto text-xs" style={{ minHeight: height }}>
            <p className="whitespace-pre-wrap break-words text-red-700 dark:text-red-300">{error}</p>
            <p className="empty:hidden">{explainBlocked(`${source.kind === 'query' ? source.sql : ''} ${error}`)}</p>
            <Button variant="outline" size="sm" onClick={onEdit}>Edit chart</Button>
          </div>
        ) : figure?.number !== undefined ? (
          <p className="flex items-center text-2xl font-semibold tabular-nums sm:text-3xl" style={{ minHeight: height }}>{figure.number}</p>
        ) : figure ? (
          <PlotlyChart figure={figure} height={height} hasToolbar={false} onChoose={choose} />
        ) : isLoading ? (
          <div className="animate-pulse rounded-md bg-muted/40" style={{ height }} />
        ) : (
          <p className="flex items-center justify-center text-sm text-muted-foreground" style={{ minHeight: height }}>
            {filters.length > 0 ? 'Nothing passes the filters' : 'No values to show'}
          </p>
        )}
      </div>
      {!error && figure?.notes.map((note) => <p key={note} className="truncate text-xs text-muted-foreground" title={note}>{note}</p>)}
    </>
  );
};

'use client';

import React, { Suspense, useEffect, useRef } from 'react';
import type { Config, PlotMouseEvent } from 'plotly.js';
import type { Choice } from '@/lib/dashboardFilters';
import { loadPlotly } from '@/lib/plotly';
import type { ChartFigure } from '@/lib/plotlyTransform';

// Browser-only, and too large to load before there is a chart
const Plot = React.lazy(async () => {
  const [{ default: createPlotlyComponent }, Plotly] = await Promise.all([import('react-plotly.js/factory'), loadPlotly()]);
  return { default: createPlotlyComponent(Plotly) };
});

const CONFIG: Partial<Config> = {
  displaylogo: false,
  // The Export menu makes images with a readable background; this button would not
  modeBarButtonsToRemove: ['toImage', 'lasso2d', 'select2d'],
};
const PLAIN_CONFIG: Partial<Config> = { displayModeBar: false };

/** Boxes have no number, and cells of a heatmap have a row and a column. Where a stacked area has no value, it is null. */
type PointNumber = number | [row: number, column: number] | null | undefined;

/** The rows behind the mark at the pointer. */
function choicesAtPointer({ choicesAt }: ChartFigure, { points }: Readonly<PlotMouseEvent>): Choice[] {
  // The pointer is over all areas at once, and one of them has a value there
  const point = points.find(({ pointNumber }) => (pointNumber as PointNumber) !== null);
  if (!choicesAt || !point) return [];
  const pointNumber = point.pointNumber as PointNumber;
  if (Array.isArray(pointNumber)) return choicesAt(point.curveNumber, pointNumber[0] * (point.data.x as unknown[]).length + pointNumber[1]);
  return choicesAt(point.curveNumber, pointNumber ?? 0);
}

interface PlotlyChartProps {
  figure: ChartFigure;
  height?: number;
  /** Buttons to zoom and pan, shown while the pointer is over the chart */
  hasToolbar?: boolean;
  /** Called when someone clicks a bar, slice or other mark. `isAdding` is for clicks with Ctrl or ⌘. */
  onChoose?: (choices: Choice[], isAdding: boolean) => void;
}

/** Drawing takes a while, so it only happens again when the figure is a new one. `onChoose` has to stay the same as well. */
export const PlotlyChart = React.memo(function PlotlyChart({ figure, height = 480, hasToolbar = true, onChoose }: PlotlyChartProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const graphRef = useRef<HTMLElement | null>(null);

  // Follow the container, which also changes width when the sidebar collapses
  useEffect(() => {
    if (!containerRef.current) return;
    const observer = new ResizeObserver(() => {
      const graph = graphRef.current;
      if (graph?.offsetParent) void loadPlotly().then((Plotly) => Plotly.Plots.resize(graph));
    });
    observer.observe(containerRef.current);
    return () => observer.disconnect();
  }, []);

  const showChoosable = (isChoosable: boolean) => containerRef.current?.classList.toggle('is-choosable', isChoosable);

  return (
    // Tailwind makes every svg a block, which would stack the toolbar buttons
    <div
      ref={containerRef}
      className="[&.is-choosable_.nsewdrag]:!cursor-pointer [&.is-choosable_.slice]:!cursor-pointer [&_.modebar-btn_svg]:inline"
      style={{ height }}
    >
      <Suspense fallback={<div className="h-full animate-pulse rounded-md bg-muted/40" />}>
        <Plot
          data={figure.data}
          layout={{ ...figure.layout, autosize: true }}
          config={hasToolbar ? CONFIG : PLAIN_CONFIG}
          onHover={onChoose && ((event) => showChoosable(choicesAtPointer(figure, event).length > 0))}
          onUnhover={onChoose && (() => showChoosable(false))}
          onClick={onChoose && ((event) => {
            const choices = choicesAtPointer(figure, event);
            if (choices.length > 0) onChoose(choices, event.event.ctrlKey || event.event.metaKey);
          })}
          onInitialized={(_figure, graph) => { graphRef.current = graph; }}
          style={{ width: '100%', height: '100%' }}
        />
      </Suspense>
    </div>
  );
});

'use client';

import React, { Suspense, useEffect, useRef } from 'react';
import type { Config } from 'plotly.js';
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

interface PlotlyChartProps {
  figure: ChartFigure;
  height?: number;
  /** Buttons to zoom and pan, shown while the pointer is over the chart */
  hasToolbar?: boolean;
}

/** Drawing takes a while, so it only happens again when the figure is a new one. */
export const PlotlyChart = React.memo(function PlotlyChart({ figure, height = 480, hasToolbar = true }: PlotlyChartProps) {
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

  return (
    // Tailwind makes every svg a block, which would stack the toolbar buttons
    <div ref={containerRef} className="[&_.modebar-btn_svg]:inline" style={{ height }}>
      <Suspense fallback={<div className="h-full animate-pulse rounded-md bg-muted/40" />}>
        <Plot
          data={figure.data}
          layout={{ ...figure.layout, autosize: true }}
          config={hasToolbar ? CONFIG : PLAIN_CONFIG}
          onInitialized={(_figure, graph) => { graphRef.current = graph; }}
          style={{ width: '100%', height: '100%' }}
        />
      </Suspense>
    </div>
  );
});

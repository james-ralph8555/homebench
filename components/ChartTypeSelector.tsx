'use client';

import React from 'react';
import { ChartArea, ChartCandlestick, ChartColumn, ChartColumnBig, ChartLine, ChartPie, ChartScatter, Grid3x3, Hash, type LucideIcon } from 'lucide-react';
import type { ChartType } from '@/lib/chartQuery';
import { cn } from '@/lib/utils';

export const CHART_ICONS: Record<ChartType, LucideIcon> = {
  bar: ChartColumn,
  line: ChartLine,
  area: ChartArea,
  scatter: ChartScatter,
  pie: ChartPie,
  histogram: ChartColumnBig,
  box: ChartCandlestick,
  heatmap: Grid3x3,
  number: Hash,
};

const CHART_TYPES: { type: ChartType; label: string; description: string }[] = [
  { type: 'bar', label: 'Bar', description: 'Compare categories' },
  { type: 'line', label: 'Line', description: 'Follow a value over time' },
  { type: 'area', label: 'Area', description: 'Show how parts add up over time' },
  { type: 'scatter', label: 'Scatter', description: 'Relate two numbers' },
  { type: 'pie', label: 'Pie', description: 'Show shares of a whole' },
  { type: 'histogram', label: 'Histogram', description: 'Show how a number is distributed' },
  { type: 'box', label: 'Box', description: 'Compare distributions between groups' },
  { type: 'heatmap', label: 'Heatmap', description: 'Compare a value across two dimensions' },
  { type: 'number', label: 'Number', description: 'Show a single value' },
];

interface ChartTypeSelectorProps {
  value: ChartType;
  onChange: (type: ChartType) => void;
}

export const ChartTypeSelector: React.FC<ChartTypeSelectorProps> = ({ value, onChange }) => (
  <div role="group" aria-label="Chart type" className="inline-flex max-w-full flex-wrap gap-1 rounded-md bg-muted p-1">
    {CHART_TYPES.map(({ type, label, description }) => {
      const Icon = CHART_ICONS[type];
      return (
        <button
          key={type}
          type="button"
          aria-pressed={type === value}
          title={description}
          onClick={() => onChange(type)}
          className={cn(
            'inline-flex items-center gap-1.5 rounded-sm px-2.5 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-1',
            type === value && 'bg-background text-foreground shadow'
          )}
        >
          <Icon className="h-3.5 w-3.5" /> {label}
        </button>
      );
    })}
  </div>
);

/** Turns the result of a chart query (see `lib/chartQuery.ts`) into a Plotly figure. */

import type { Table as ArrowTable } from 'apache-arrow';
import type { Data, Layout, LayoutAxis } from 'plotly.js';
import { AGGREGATE_LABELS, chartTitle, measureLabel, type ChartColumn, type ChartConfig } from './chartQuery';

export interface ChartFigure {
  data: Data[];
  layout: Partial<Layout>;
  /** What the chart leaves out, for display next to it */
  notes: string[];
  /** The text of a number chart, for places that show it without Plotly */
  number?: string;
}

interface FigureOptions {
  table: ArrowTable;
  config: ChartConfig;
  columns: readonly ChartColumn[];
  theme: 'light' | 'dark';
  /** Draw large numbers of points on the GPU */
  useWebGL: boolean;
}

/** Chart queries return only these types */
type Cell = string | number | null;

const PALETTE = [
  '#3b82f6', '#f97316', '#10b981', '#a855f7', '#eab308', '#ef4444',
  '#06b6d4', '#ec4899', '#84cc16', '#6366f1', '#14b8a6', '#f59e0b',
];
const OTHER_COLOR = '#94a3b8';

export const CHART_THEMES = {
  dark: { text: '#e2e8f0', grid: '#1e293b', line: '#475569', background: '#020817' },
  light: { text: '#334155', grid: '#e2e8f0', line: '#94a3b8', background: '#ffffff' },
} as const;

/** SVG handles this many marks well; beyond it WebGL is worth its lower image quality */
const WEBGL_MIN_POINTS = 2000;

const cells = (table: ArrowTable, name: string): Cell[] => {
  const vector = table.getChild(name);
  return vector ? Array.from({ length: table.numRows }, (_, i): Cell => vector.get(i)) : [];
};
const label = (value: Cell): Cell => value ?? '(none)';
const count = (n: number): string => n.toLocaleString('en-US');
const compareCells = (a: Cell, b: Cell): number =>
  typeof a === 'number' && typeof b === 'number' ? a - b : String(a).localeCompare(String(b));

export function buildFigure({ table, config, columns, theme, useWebGL }: FigureOptions): ChartFigure {
  const colors = CHART_THEMES[theme];
  const { data, layout, notes, number } = buildTraces(table, config, columns, useWebGL);
  const axisStyle: Partial<LayoutAxis> = {
    gridcolor: colors.grid,
    zerolinecolor: colors.line,
    linecolor: colors.line,
    automargin: true,
  };
  // The vertical line at the pointer. Setting these on an axis also turns the line on.
  const hoverLine: Partial<LayoutAxis> = layout.hovermode === 'x unified'
    ? { spikecolor: colors.line, spikethickness: 1, spikedash: 'solid' }
    : {};
  return {
    data,
    notes,
    number,
    layout: {
      title: { text: config.title || chartTitle(config), x: 0.02, xanchor: 'left', font: { size: 16 } },
      font: { family: 'Inter, system-ui, sans-serif', size: 12, color: colors.text },
      colorway: PALETTE,
      // The page's own color: Plotly derives contrasts from it, and exported files need one
      paper_bgcolor: colors.background,
      plot_bgcolor: colors.background,
      margin: { l: 56, r: 24, t: 56, b: 48 },
      hoverlabel: { bgcolor: colors.background, bordercolor: colors.line, font: { color: colors.text } },
      showlegend: config.showLegend ?? data.length > 1,
      legend: { bgcolor: 'rgba(0,0,0,0)' },
      ...layout,
      xaxis: { ...axisStyle, ...hoverLine, ...layout.xaxis },
      yaxis: { ...axisStyle, ...layout.yaxis },
    },
  };
}

/** The same figure for a card, which has less room and shows the title itself. */
export function cardFigure(figure: ChartFigure): ChartFigure {
  const { title: _title, ...layout } = figure.layout;
  return {
    ...figure,
    layout: {
      ...layout,
      margin: { l: 48, r: 16, t: 8, b: 36 },
      legend: { ...layout.legend, orientation: 'h', x: 0, y: 1.02, yanchor: 'bottom' },
    },
  };
}

function buildTraces(table: ArrowTable, config: ChartConfig, columns: readonly ChartColumn[], useWebGL: boolean): ChartFigure {
  switch (config.type) {
    case 'number':
      return numberFigure(table);
    case 'pie':
      return pieFigure(table, config);
    case 'histogram':
      return histogramFigure(table, config, columns);
    case 'box':
      return boxFigure(table, config, columns);
    case 'heatmap':
      return heatmapFigure(table, config, columns);
    case 'scatter':
      return scatterFigure(table, config, columns, useWebGL);
    default:
      return groupedFigure(table, config, columns, useWebGL);
  }
}

const UNITS = [{ size: 1e12, suffix: 'T' }, { size: 1e9, suffix: 'B' }, { size: 1e6, suffix: 'M' }];

function numberFigure(table: ArrowTable): ChartFigure {
  const value = Number(cells(table, 'y')[0]);
  const size = Math.abs(value);
  const format = (n: number, options: Intl.NumberFormatOptions) => n.toLocaleString('en-US', options);
  const inFull = format(value, size < 1 ? { maximumSignificantDigits: 3 } : { maximumFractionDigits: 2 });
  const unit = UNITS.find((candidate) => size >= candidate.size);
  const number = unit
    ? `${format(value / unit.size, { maximumSignificantDigits: 3 })}${unit.suffix}`
    : size >= 1000 ? format(value, { maximumFractionDigits: 0 }) : inFull;
  return {
    data: [],
    number,
    // Below a million, only decimals are left out, which say little next to so many digits
    notes: unit ? [inFull] : [],
    layout: {
      annotations: [{ text: number, x: 0.5, y: 0.5, xref: 'paper', yref: 'paper', showarrow: false, font: { size: 72 } }],
      xaxis: { visible: false },
      yaxis: { visible: false },
      dragmode: false,
    },
  };
}

/** Axis for the values of a column. Categories keep the order the query put them in. */
function dimensionAxis(column: ChartColumn | undefined, values: readonly Cell[], title: string | undefined): Partial<LayoutAxis> {
  const axis: Partial<LayoutAxis> = { title: { text: title } };
  if (column?.kind === 'numeric') return { ...axis, type: 'linear' };
  if (column?.kind === 'datetime') return { ...axis, type: 'date' };
  return { ...axis, type: 'category', showgrid: false, categoryorder: 'array', categoryarray: [...new Set(values)] };
}

interface Series {
  name: string;
  value: Cell;
  rows: number[];
  /** Whether it adds up the series that are too small to show */
  isMerged: boolean;
}

/** The rows of every series, in the order of their size where the query ranks them. */
function splitSeries(table: ArrowTable): Series[] {
  const values = cells(table, 'series');
  const merged = cells(table, 'merged');
  const positions = cells(table, 'series_position');
  const groups = new Map<Cell, Series>();
  values.forEach((value, row) => {
    // Merged series have no value, like rows whose value is missing
    const key = positions.length > 0 ? positions[row] : value;
    const isMerged = typeof merged[row] === 'number';
    const group = groups.get(key) ?? { name: isMerged ? `Other (${count(Number(merged[row]))})` : String(label(value)), value, rows: [], isMerged };
    group.rows.push(row);
    groups.set(key, group);
  });
  return positions.length > 0 ? [...groups].sort(([a], [b]) => Number(a) - Number(b)).map(([, group]) => group) : [...groups.values()];
}

function groupedFigure(table: ArrowTable, config: ChartConfig, columns: readonly ChartColumn[], useWebGL: boolean): ChartFigure {
  const xColumn = columns.find(({ name }) => name === config.x);
  const xs = cells(table, 'x').map(label);
  const ys = cells(table, 'y');
  const groups: Series[] = config.series
    ? splitSeries(table)
    : [{ name: measureLabel(config), value: null, rows: xs.map((_, row) => row), isMerged: false }];
  const seriesKind = columns.find(({ name }) => name === config.series)?.kind;
  // Categories go by size, dates and numbers have an order of their own
  if (seriesKind !== 'category') groups.sort((a, b) => Number(a.isMerged) - Number(b.isMerged) || compareCells(a.value, b.value));
  const isBar = config.type === 'bar';
  const isStacked = config.stacked && groups.length > 1;
  const isHorizontal = isBar && config.horizontal;

  const data = groups.map(({ name, rows, isMerged }): Data => {
    const x = rows.map((row) => xs[row]);
    const y = rows.map((row) => ys[row]);
    const color = isMerged ? OTHER_COLOR : undefined;
    if (isBar) return { type: 'bar', name, orientation: isHorizontal ? 'h' : 'v', x: isHorizontal ? y : x, y: isHorizontal ? x : y, marker: { color } };
    const isArea = config.type === 'area';
    return {
      type: !isArea && useWebGL && table.numRows > WEBGL_MIN_POINTS ? 'scattergl' : 'scatter',
      name,
      mode: rows.length > 60 || isArea ? 'lines' : 'lines+markers',
      line: { width: 2, color },
      x,
      y,
      ...(isArea ? (isStacked ? { stackgroup: 'all' } : { fill: 'tozeroy' }) : {}),
    };
  });

  const categoryAxis = dimensionAxis(xColumn, xs, config.xTitle || config.x);
  const valueAxis: Partial<LayoutAxis> = { title: { text: config.yTitle || measureLabel(config) }, type: config.logScale ? 'log' : 'linear' };
  const notes: string[] = [];
  const xTotal = Number(cells(table, 'x_total')[0] ?? 0);
  const shown = new Set(xs).size;
  if (xColumn?.kind === 'category') {
    if (xTotal > shown) notes.push(`Showing the ${count(shown)} largest of ${count(xTotal)} values of ${config.x}`);
  } else if (xTotal > table.numRows) {
    notes.push(`Showing a sample of ${count(table.numRows)} of ${count(xTotal)} points`);
  }
  const seriesTotal = Number(cells(table, 'series_total')[0] ?? 0);
  const named = groups.filter(({ isMerged }) => !isMerged).length;
  if (seriesTotal > named) {
    notes.push(`Showing the ${named} largest of ${count(seriesTotal)} values of ${config.series}${named < groups.length ? ', the rest as Other' : ''}`);
  }

  return {
    data,
    notes,
    layout: {
      // Unlike 'stack', this puts negative values below the axis instead of on top of others
      barmode: isStacked ? 'relative' : 'group',
      hovermode: isBar ? 'closest' : 'x unified',
      xaxis: isHorizontal ? valueAxis : categoryAxis,
      // Horizontal bars read from the top down
      yaxis: isHorizontal ? { ...categoryAxis, autorange: 'reversed' } : valueAxis,
    },
  };
}

function pieFigure(table: ArrowTable, config: ChartConfig): ChartFigure {
  const merged = cells(table, 'merged');
  const labels = cells(table, 'x').map((value, row) => (merged[row] === null ? label(value) : `Other (${count(Number(merged[row]))})`));
  const excluded = Number(cells(table, 'excluded')[0] ?? 0);
  return {
    data: [{
      type: 'pie',
      labels,
      values: cells(table, 'y'),
      sort: false,
      direction: 'clockwise',
      hole: 0.45,
      textinfo: 'label+percent',
      textposition: 'auto',
      automargin: true,
      marker: { colors: labels.map((_, i) => (merged[i] === null ? PALETTE[i % PALETTE.length] : OTHER_COLOR)) },
    }],
    layout: { showlegend: config.showLegend ?? false },
    notes: excluded > 0 ? [`Leaving out ${count(excluded)} values of ${config.x} without a positive ${measureLabel(config)}`] : [],
  };
}

function histogramFigure(table: ArrowTable, config: ChartConfig, columns: readonly ChartColumn[]): ChartFigure {
  const uppers = cells(table, 'upper').map(Number);
  const width = uppers.length > 1 ? uppers[1] - uppers[0] : 1;
  // A bin holds the values above its lower edge up to and including its upper
  // edge, so whole numbers 1 to 5 fill (0, 5] and are drawn from 0.5 to 5.5
  const isInteger = /INT/.test(columns.find(({ name }) => name === config.x)?.type ?? '');
  const centers = uppers.map((upper) => upper - width / 2 + (isInteger ? 0.5 : 0));
  const round = (value: number) => Number(value.toPrecision(12)).toLocaleString('en-US', { maximumFractionDigits: 6 });
  const ranges = uppers.map((upper) => {
    if (isInteger && width === 1) return round(upper);
    return `${round(upper - width + (isInteger ? 1 : 0))} – ${round(upper)}`;
  });
  return {
    data: [{
      type: 'bar',
      name: config.x,
      x: centers,
      y: cells(table, 'y'),
      width,
      customdata: ranges,
      hovertemplate: '%{customdata}: %{y:,} rows<extra></extra>',
    }],
    layout: {
      bargap: 0.04,
      xaxis: { title: { text: config.xTitle || config.x }, type: 'linear' },
      yaxis: { title: { text: config.yTitle || AGGREGATE_LABELS.count }, type: config.logScale ? 'log' : 'linear' },
    },
    notes: [],
  };
}

function boxFigure(table: ArrowTable, config: ChartConfig, columns: readonly ChartColumn[]): ChartFigure {
  const xs = cells(table, 'x').map(label);
  const xColumn = columns.find(({ name }) => name === config.x);
  const total = Number(cells(table, 'x_total')[0] ?? 0);
  const trace = {
    type: 'box' as const,
    name: config.y,
    x: xs,
    q1: cells(table, 'q1'),
    median: cells(table, 'q2'),
    q3: cells(table, 'q3'),
    mean: cells(table, 'mean'),
    lowerfence: cells(table, 'lower'),
    upperfence: cells(table, 'upper'),
  };
  return {
    data: [trace],
    layout: {
      showlegend: false,
      xaxis: config.x ? dimensionAxis(xColumn, xs, config.xTitle || config.x) : { visible: false },
      yaxis: { title: { text: config.yTitle || config.y }, type: config.logScale ? 'log' : 'linear' },
    },
    notes: total > xs.length ? [`Showing the ${count(xs.length)} most frequent of ${count(total)} values of ${config.x}`] : [],
  };
}

function heatmapFigure(table: ArrowTable, config: ChartConfig, columns: readonly ChartColumn[]): ChartFigure {
  // Categories stay in the query's order; dates and numbers go in their own
  const axisValues = (values: Cell[], name: string | undefined): Cell[] => {
    const unique = [...new Set(values)];
    const kind = columns.find((column) => column.name === name)?.kind;
    return kind === 'category' ? unique : unique.sort(compareCells);
  };
  const xs = cells(table, 'x').map(label);
  const series = cells(table, 'series').map(label);
  const xValues = axisValues(xs, config.x);
  const yValues = axisValues(splitSeries(table).map(({ value }) => label(value)), config.series);
  const columnOf = new Map(xValues.map((value, i) => [value, i]));
  const rowOf = new Map(yValues.map((value, i) => [value, i]));
  const z: Cell[][] = yValues.map(() => xValues.map(() => null));
  cells(table, 'y').forEach((value, row) => {
    z[rowOf.get(series[row])!][columnOf.get(xs[row])!] = value;
  });

  const notes: string[] = [];
  const xTotal = Number(cells(table, 'x_total')[0] ?? 0);
  const seriesTotal = Number(cells(table, 'series_total')[0] ?? 0);
  if (xTotal > xValues.length) notes.push(`Showing the ${count(xValues.length)} largest of ${count(xTotal)} values of ${config.x}`);
  if (seriesTotal > yValues.length) notes.push(`Showing the ${count(yValues.length)} largest of ${count(seriesTotal)} values of ${config.series}`);
  return {
    data: [{
      type: 'heatmap',
      x: xValues.map(String),
      y: yValues.map(String),
      z,
      colorscale: 'Viridis',
      hoverongaps: false,
      colorbar: { title: { text: measureLabel(config), side: 'right' } },
      hovertemplate: `${config.x}: %{x}<br>${config.series}: %{y}<br>${measureLabel(config)}: %{z:,}<extra></extra>`,
    }],
    layout: {
      showlegend: false,
      xaxis: { title: { text: config.xTitle || config.x }, type: 'category' },
      yaxis: { title: { text: config.yTitle || config.series }, type: 'category', autorange: 'reversed' },
    },
    notes,
  };
}

function scatterFigure(table: ArrowTable, config: ChartConfig, columns: readonly ChartColumn[], useWebGL: boolean): ChartFigure {
  const xColumn = columns.find(({ name }) => name === config.x);
  const isColorNumeric = columns.find(({ name }) => name === config.series)?.kind === 'numeric';
  const xs = cells(table, 'x').map(label);
  const ys = cells(table, 'y');
  const colorValues = cells(table, 'series');
  const sizes = cells(table, 'size').map((size) => Math.max(0, Number(size ?? 0)));
  const largest = sizes.reduce((max, size) => Math.max(max, size), 0);

  const groups = config.series && !isColorNumeric
    ? splitSeries(table).sort((a, b) => b.rows.length - a.rows.length)
    : [{ name: config.y, rows: xs.map((_, row) => row) }];
  const named = groups.slice(0, PALETTE.length);
  const rest = groups.slice(PALETTE.length);

  const trace = (name: string | undefined, rows: number[], color?: string): Data => ({
    type: useWebGL && table.numRows > WEBGL_MIN_POINTS ? 'scattergl' : 'scatter',
    mode: 'markers',
    name,
    x: rows.map((row) => xs[row]),
    y: rows.map((row) => ys[row]),
    marker: {
      opacity: 0.7,
      color: isColorNumeric ? rows.map((row) => Number(colorValues[row])) : color,
      ...(isColorNumeric && { colorscale: 'Viridis', showscale: true, colorbar: { title: { text: config.series } } }),
      // Marker area grows with the value, up to 28 pixels across
      ...(largest > 0
        ? { size: rows.map((row) => sizes[row]), sizemode: 'area', sizeref: (2 * largest) / 28 ** 2, sizemin: 3 }
        : { size: 6 }),
    },
  });

  const total = Number(cells(table, 'x_total')[0] ?? 0);
  return {
    data: [
      ...named.map(({ name, rows }) => trace(name, rows)),
      ...(rest.length > 0 ? [trace(`Other (${count(rest.length)})`, rest.flatMap(({ rows }) => rows), OTHER_COLOR)] : []),
    ],
    layout: {
      hovermode: 'closest',
      xaxis: dimensionAxis(xColumn, xs, config.xTitle || config.x),
      yaxis: { title: { text: config.yTitle || config.y }, type: config.logScale ? 'log' : 'linear' },
    },
    notes: total > table.numRows ? [`Showing a random sample of ${count(table.numRows)} of ${count(total)} points`] : [],
  };
}

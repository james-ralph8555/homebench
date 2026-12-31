/** Saves charts and their data as files, entirely in the browser. */

import type { Table as ArrowTable } from 'apache-arrow';
import type { Config } from 'plotly.js';
import { cellValue, namedColumns, toDelimited, type NamedColumn } from './arrowValues';
import { chartAggregates, measureLabel, type ChartConfig, type ChartWidth } from './chartQuery';
import { loadPlotly } from './plotly';
import { CHART_THEMES, type ChartFigure } from './plotlyTransform';
import { saveBlob, saveUrl } from './saveFile';

export type ChartExportFormat = 'png' | 'svg' | 'html' | 'csv' | 'json';

export interface ExportedChart {
  figure: ChartFigure;
  /** The rows the chart draws */
  table: ArrowTable;
  config: ChartConfig;
  title: string;
  theme: 'light' | 'dark';
}

export interface ExportedCard {
  title: string;
  figure: ChartFigure;
  width: ChartWidth;
}

/** Save the chart in the given format. Returns the file name. */
export async function exportChart(chart: ExportedChart, format: ChartExportFormat): Promise<string> {
  const slug = chart.title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'chart';
  const fileName = `${slug}.${format}`;
  switch (format) {
    case 'png':
    case 'svg': {
      const Plotly = await loadPlotly();
      const size = { width: 1200, height: 700 };
      const url = await Plotly.toImage(
        { data: chart.figure.data, layout: { ...chart.figure.layout, ...size, autosize: false } },
        { ...size, format, scale: 2 }
      );
      saveUrl(url, fileName);
      break;
    }
    case 'html':
      saveBlob(new Blob([await chartPage(chart)], { type: 'text/html' }), fileName);
      break;
    case 'csv':
      saveBlob(new Blob([toDelimited(chartedData(chart), ',')], { type: 'text/csv' }), fileName);
      break;
    case 'json': {
      const columns = chartedData(chart);
      const rows = Array.from({ length: chart.table.numRows }, (_, row) =>
        Object.fromEntries(columns.map(({ name, vector }) => [name, cellValue(vector, row)]))
      );
      saveBlob(new Blob([JSON.stringify(rows, null, 2)], { type: 'application/json' }), fileName);
      break;
    }
  }
  return fileName;
}

/** The charted rows with columns named after what they show, without those that only serve the drawing. */
export function chartedData({ table, config }: Pick<ExportedChart, 'table' | 'config'>): NamedColumn[] {
  const isHistogram = config.type === 'histogram';
  const names: Record<string, string | undefined> = {
    x: config.x,
    series: config.series,
    y: isHistogram ? 'rows' : chartAggregates(config.type).length > 0 ? measureLabel(config) : config.y,
    size: config.size,
    merged: `merged values of ${config.series ?? config.x}`,
    n: 'rows',
    mean: 'mean',
    q1: 'first quartile',
    q2: 'median',
    q3: 'third quartile',
    lower: 'lower whisker',
    upper: isHistogram ? `${config.x} up to` : 'upper whisker',
  };
  const used = new Set<string>();
  return namedColumns(table).flatMap(({ name, vector }) => {
    const readableName = names[name];
    const isEmpty = name === 'merged' && vector.nullCount === table.numRows;
    if (readableName === undefined || isEmpty) return [];
    // One column can serve two purposes
    let uniqueName = readableName;
    for (let n = 1; used.has(uniqueName); n++) uniqueName = `${readableName}_${n}`;
    used.add(uniqueName);
    return [{ name: uniqueName, vector }];
  });
}

/**
 * Save all charts of a dashboard as one interactive page. Returns the file name.
 * @param filters - What the charts are limited to, for the page to say so
 */
export async function exportDashboard(cards: readonly ExportedCard[], theme: 'light' | 'dark', filters: readonly string[] = []): Promise<string> {
  const date = new Date();
  const fileName = `dashboard-${date.toISOString().slice(0, 10)}.html`;
  const { text, grid } = CHART_THEMES[theme];
  const plots = cards.flatMap(({ figure }, i) => (figure.number === undefined ? [{ id: `chart-${i}`, figure }] : []));
  const page = await standalonePage({
    title: 'Dashboard',
    theme,
    style: `
    body { padding: 24px; color: ${text}; font: 14px/1.5 Inter, system-ui, sans-serif; }
    main { display: grid; grid-template-columns: repeat(12, minmax(0, 1fr)); gap: 16px; }
    section { border: 1px solid ${grid}; border-radius: 8px; padding: 12px; }
    h1 { margin: 0; font-size: 18px; }
    h2 { margin: 0 0 4px; font-size: 14px; font-weight: 500; }
    p { margin: 0; font-size: 12px; opacity: 0.7; }
    header { margin-bottom: 16px; }
    .number { font-size: 30px; font-weight: 600; opacity: 1; }
    .chart { height: 320px; }
    @media (max-width: 900px) { section { grid-column: 1 / -1 !important; } }
    @media print { section { break-inside: avoid; } }`,
    body: `<header><h1>Dashboard</h1><p>${escapeHtml(date.toLocaleString())}</p>${filters.length > 0 ? `<p>Only ${escapeHtml(filters.join(' · '))}</p>` : ''}</header>
  <main>${cards.map(({ title, figure, width }, i) => `
    <section style="grid-column: span ${width}">
      <h2>${escapeHtml(title)}</h2>
      ${figure.number === undefined ? `<div class="chart" id="chart-${i}"></div>` : `<p class="number">${escapeHtml(figure.number)}</p>`}
      ${figure.notes.map((note) => `<p>${escapeHtml(note)}</p>`).join('')}
    </section>`).join('')}
  </main>`,
    script: plots.map(({ id, figure }) => newPlot(id, figure, { responsive: true, displayModeBar: false })).join('\n    '),
  });
  saveBlob(new Blob([page], { type: 'text/html' }), fileName);
  return fileName;
}

async function chartPage({ title, figure, theme }: ExportedChart): Promise<string> {
  return standalonePage({
    title,
    theme,
    style: `
    html, body, #chart { height: 100%; }`,
    body: '<div id="chart"></div>',
    script: newPlot('chart', figure, { responsive: true, displaylogo: false }),
  });
}

// Titles and data can contain markup, which must neither run nor end the script
const escapeHtml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;');
const toScript = (value: unknown) => JSON.stringify(value).replace(/</g, '\\u003c');

const newPlot = (id: string, { data, layout }: ChartFigure, config: Partial<Config>) =>
  `Plotly.newPlot('${id}', ${toScript(data)}, ${toScript({ ...layout, autosize: true })}, ${toScript(config)});`;

interface Page {
  title: string;
  theme: 'light' | 'dark';
  style: string;
  body: string;
  script: string;
}

/** A page that works on its own. Opening it loads Plotly from its CDN. */
async function standalonePage({ title, theme, style, body, script }: Page): Promise<string> {
  const { version } = await loadPlotly();
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(title)}</title>
  <script src="https://cdn.plot.ly/plotly-${version}.min.js"></script>
  <style>
    body { margin: 0; background: ${CHART_THEMES[theme].background}; }${style}
  </style>
</head>
<body>
  ${body}
  <script>
    ${script}
  </script>
</body>
</html>
`;
}

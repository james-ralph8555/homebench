/** Saves charts and their data as files, entirely in the browser. */

import type { Table as ArrowTable } from 'apache-arrow';
import { cellValue, namedColumns, toDelimited, type NamedColumn } from './arrowValues';
import { chartAggregates, measureLabel, type ChartConfig } from './chartQuery';
import { loadPlotly } from './plotly';
import { CHART_THEMES, type ChartFigure } from './plotlyTransform';

export type ChartExportFormat = 'png' | 'svg' | 'html' | 'csv' | 'json';

export interface ExportedChart {
  figure: ChartFigure;
  /** The rows the chart draws */
  table: ArrowTable;
  config: ChartConfig;
  title: string;
  theme: 'light' | 'dark';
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
      download(url, fileName);
      break;
    }
    case 'html':
      downloadText(await chartPage(chart), fileName, 'text/html');
      break;
    case 'csv':
      downloadText(toDelimited(chartedData(chart), ','), fileName, 'text/csv');
      break;
    case 'json': {
      const columns = chartedData(chart);
      const rows = Array.from({ length: chart.table.numRows }, (_, row) =>
        Object.fromEntries(columns.map(({ name, vector }) => [name, cellValue(vector, row)]))
      );
      downloadText(JSON.stringify(rows, null, 2), fileName, 'application/json');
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

/** A standalone page with the interactive chart. Opening it loads Plotly from its CDN. */
async function chartPage(chart: ExportedChart): Promise<string> {
  const { version } = await loadPlotly();
  // Titles and data can contain markup, which must neither run nor end the script
  const escapeHtml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const toScript = (value: unknown) => JSON.stringify(value).replace(/</g, '\\u003c');
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(chart.title)}</title>
  <script src="https://cdn.plot.ly/plotly-${version}.min.js"></script>
  <style>
    html, body { height: 100%; margin: 0; background: ${CHART_THEMES[chart.theme].background}; }
    #chart { height: 100%; }
  </style>
</head>
<body>
  <div id="chart"></div>
  <script>
    Plotly.newPlot('chart', ${toScript(chart.figure.data)}, ${toScript({ ...chart.figure.layout, autosize: true })}, { responsive: true, displaylogo: false });
  </script>
</body>
</html>
`;
}

function downloadText(content: string, fileName: string, type: string): void {
  const url = URL.createObjectURL(new Blob([content], { type }));
  download(url, fileName);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function download(url: string, fileName: string): void {
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
}

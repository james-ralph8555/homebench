import { describe, expect, it, vi } from 'vitest';
import { exportDashboard } from '../chartExportUtils';
import type { ChartFigure } from '../plotlyTransform';

let saved: Blob;
vi.mock('../saveFile', () => ({ saveBlob: (blob: Blob) => { saved = blob; } }));
vi.mock('../plotly', () => ({ loadPlotly: async () => ({ version: '2.35.3' }) }));

const read = (blob: Blob) => new Promise<string>((resolve) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result));
  reader.readAsText(blob);
});

describe('exportDashboard', () => {
  it('shows markup in titles, filters, notes and data as text', async () => {
    const markup = '</script><script>alert(1)</script><img src=x onerror=alert(1)> & more';
    const plot: ChartFigure = { data: [{ type: 'bar', x: [markup], y: [1] }], layout: {}, notes: [markup] };
    await exportDashboard([
      { title: markup, figure: plot, width: 12 },
      { title: 'Count of rows', figure: { data: [], layout: {}, notes: [], number: '4.2M' }, width: 3 },
    ], 'dark', [`region: ${markup}`, 'day: last 7 days']);

    const page = new DOMParser().parseFromString(await read(saved), 'text/html');
    expect(page.querySelector('h2')?.textContent).toBe(markup);
    expect(page.querySelector('section p')?.textContent).toBe(markup);
    expect(page.querySelector('header p:last-child')?.textContent).toBe(`Only region: ${markup} · day: last 7 days`);
    expect(page.querySelectorAll('img')).toHaveLength(0);
    // Plotly itself, and the calls that draw the charts
    const scripts = [...page.querySelectorAll('script')];
    expect(scripts).toHaveLength(2);
    // Numbers are text and need no chart
    expect(page.querySelector('.number')?.textContent).toBe('4.2M');

    const drawn: unknown[][] = [];
    new Function('Plotly', scripts[1].textContent ?? '')({ newPlot: (...args: unknown[]) => drawn.push(args) });
    expect(drawn).toHaveLength(1);
    expect(page.getElementById(String(drawn[0][0]))).not.toBeNull();
    expect(drawn[0][1]).toEqual(plot.data);
  });
});

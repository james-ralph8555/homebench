/** The charts of the dashboard, kept in IndexedDB. */

import { liveQuery } from 'dexie';
import { db, type SavedChart } from './queryStore';

export type NewChart = Omit<SavedChart, 'id' | 'position'>;

const chartsInOrder = () => db.savedCharts.orderBy('position').toArray();

/**
 * Get all charts in order, now and after every change, including those made in
 * other tabs. Returns a function that ends this.
 */
export function watchCharts(onChange: (charts: SavedChart[]) => void, onError: (error: unknown) => void): () => void {
  const subscription = liveQuery(chartsInOrder).subscribe(onChange, onError);
  return () => subscription.unsubscribe();
}

/** Add charts to the end of the dashboard. */
export async function addCharts(charts: readonly NewChart[]): Promise<void> {
  await db.transaction('rw', db.savedCharts, async () => {
    const last = await db.savedCharts.orderBy('position').last();
    const next = (last?.position ?? 0) + 1;
    await db.savedCharts.bulkAdd(charts.map((chart, i) => ({ ...chart, position: next + i })));
  });
}

/** Change a chart. Returns whether it still exists; another tab may have removed it. */
export async function updateChart(id: number, changes: Partial<NewChart>): Promise<boolean> {
  return db.transaction('rw', db.savedCharts, async () => {
    const chart = await db.savedCharts.get(id);
    if (chart) await db.savedCharts.put({ ...chart, ...changes });
    return chart !== undefined;
  });
}

/** Put a chart in the place of another one, which moves over. */
export async function moveChart(id: number, targetId: number): Promise<void> {
  await db.transaction('rw', db.savedCharts, async () => {
    const charts = await chartsInOrder();
    const from = charts.findIndex((chart) => chart.id === id);
    const to = charts.findIndex((chart) => chart.id === targetId);
    if (from < 0 || to < 0) return;
    charts.splice(to, 0, ...charts.splice(from, 1));
    await db.savedCharts.bulkPut(charts.map((chart, i) => ({ ...chart, position: i + 1 })));
  });
}

export async function removeChart(id: number): Promise<void> {
  await db.savedCharts.delete(id);
}

/** Undo `removeChart`. */
export async function restoreChart(chart: SavedChart): Promise<void> {
  await db.savedCharts.put(chart);
}

/** How many charts show a table directly. Queries may read it as well. */
export async function countChartsOf(table: string): Promise<number> {
  return db.savedCharts.filter(({ source }) => source.kind === 'table' && source.name === table).count();
}

/** Let the charts of a table follow when it or its columns are renamed. Queries are left as they are. */
export async function renameInCharts(table: string, newTable: string, columns: ReadonlyMap<string, string>): Promise<void> {
  await db.transaction('rw', db.savedCharts, async () => {
    await db.savedCharts.toCollection().modify((chart) => {
      if (chart.source.kind !== 'table' || chart.source.name !== table) return;
      chart.source = { kind: 'table', name: newTable };
      for (const field of ['x', 'y', 'series', 'size'] as const) {
        const name = chart.config[field];
        if (name !== undefined) chart.config[field] = columns.get(name) ?? name;
      }
    });
  });
}

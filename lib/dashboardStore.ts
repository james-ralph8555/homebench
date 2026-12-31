/** The charts of the dashboard and its filters, kept in IndexedDB. */

import { liveQuery } from 'dexie';
import type { ChartConfig, ChartSource } from './chartQuery';
import type { DashboardFilter } from './dashboardFilters';
import { db, getPreference, setPreference, type SavedChart } from './queryStore';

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

const FILTERS_KEY = 'dashboardFilters';

/** The filters that apply to all charts. */
export const readFilters = () => getPreference<DashboardFilter[]>(FILTERS_KEY, []);

export async function changeFilters(change: (filters: DashboardFilter[]) => DashboardFilter[]): Promise<void> {
  await db.transaction('rw', db.preferences, async () => setPreference(FILTERS_KEY, change(await readFilters())));
}

/** How many charts show a table directly. Queries may read it as well. */
export async function countChartsOf(table: string): Promise<number> {
  return db.savedCharts.filter(({ source }) => source.kind === 'table' && source.name === table).count();
}

export interface TableRename {
  table: string;
  newTable: string;
  /** New names of its columns by the old ones */
  columns: ReadonlyMap<string, string>;
}

/** The same chart, after its table was renamed. SQL is left as it is. */
export function followRename<T extends { source: ChartSource | null; config: ChartConfig | null }>(chart: T, { table, newTable, columns }: TableRename): T {
  if (chart.source?.kind !== 'table' || chart.source.name !== table) return chart;
  const config = chart.config && { ...chart.config };
  if (config) {
    for (const field of ['x', 'y', 'series', 'size'] as const) {
      const name = config[field];
      if (name !== undefined) config[field] = columns.get(name) ?? name;
    }
  }
  return { ...chart, source: { kind: 'table', name: newTable }, config };
}

/** Let the charts of the dashboard follow a renamed table, and its filters follow the columns of a table they apply to. */
export async function renameInCharts(rename: TableRename): Promise<void> {
  const isCharted = await countChartsOf(rename.table) > 0;
  await db.savedCharts.toCollection().modify((chart, ref) => {
    ref.value = followRename(chart, rename);
  });
  if (isCharted) await changeFilters((filters) => filters.map((filter) => ({ ...filter, column: rename.columns.get(filter.column) ?? filter.column })));
}

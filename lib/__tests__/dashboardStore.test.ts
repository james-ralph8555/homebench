import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DashboardFilter } from '../dashboardFilters';
import {
  addCharts, changeFilters, moveChart, readFilters, removeChart, renameInCharts, restoreChart, updateChart, watchCharts, type NewChart,
} from '../dashboardStore';
import { db, type SavedChart } from '../queryStore';

const chart = (name: string): NewChart => ({
  source: { kind: 'table', name },
  config: { type: 'number', aggregate: 'count', timeGrain: 'auto', sort: 'value', stacked: true, horizontal: false, logScale: false },
  width: 6,
});

/** What the dashboard shows, as the names of the charted tables */
let shown: SavedChart[] = [];
const names = () => shown.map(({ source }) => (source.kind === 'table' ? source.name : source.sql));
const find = (name: string) => shown.find(({ source }) => source.kind === 'table' && source.name === name)!;
const expectShown = (expected: string[]) => vi.waitFor(() => expect(names()).toEqual(expected));

beforeEach(async () => {
  await db.savedCharts.clear();
  // The charts of the test before can have the same names
  shown = [];
  const stop = watchCharts((charts) => { shown = charts; }, (error) => { throw error; });
  await addCharts(['a', 'b', 'c', 'd'].map(chart));
  await expectShown(['a', 'b', 'c', 'd']);
  return stop;
});

describe('dashboardStore', () => {
  it('moves a chart to the place of another one, in both directions', async () => {
    await moveChart(find('a').id, find('c').id);
    await expectShown(['b', 'c', 'a', 'd']);
    await moveChart(find('d').id, find('b').id);
    await expectShown(['d', 'b', 'c', 'a']);
  });

  it('adds new charts at the end, also after others were moved or removed', async () => {
    await moveChart(find('d').id, find('a').id);
    await expectShown(['d', 'a', 'b', 'c']);
    await removeChart(find('c').id);
    await addCharts([chart('e'), chart('f')]);
    await expectShown(['d', 'a', 'b', 'e', 'f']);
  });

  it('brings a removed chart back where it was', async () => {
    const removed = find('b');
    await removeChart(removed.id);
    await expectShown(['a', 'c', 'd']);
    await restoreChart(removed);
    await expectShown(['a', 'b', 'c', 'd']);
  });

  it('says when the chart to change is gone, and does not bring it back', async () => {
    const { id } = find('b');
    expect(await updateChart(id, { width: 12 })).toBe(true);
    await vi.waitFor(() => expect(find('b').width).toBe(12));
    expect(names()).toEqual(['a', 'b', 'c', 'd']);
    // Another tab removed it while it was being edited here
    await removeChart(id);
    expect(await updateChart(id, { width: 3 })).toBe(false);
    await expectShown(['a', 'c', 'd']);
  });

  it('keeps filters that change at the same time, and lets them follow the columns of charted tables', async () => {
    const filter = (column: string): DashboardFilter => ({ column, condition: { kind: 'numbers', min: 1 } });
    await changeFilters(() => []);
    await Promise.all(['units', 'price'].map((column) => changeFilters((filters) => [...filters, filter(column)])));
    await renameInCharts({ table: 'not charted', newTable: 'not charted', columns: new Map([['units', 'other']]) });
    await renameInCharts({ table: 'a', newTable: 'a2', columns: new Map([['units', 'pieces']]) });
    expect(await readFilters()).toEqual([filter('pieces'), filter('price')]);
  });
});

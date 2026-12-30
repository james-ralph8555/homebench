// @vitest-environment node
import type { Table } from 'apache-arrow';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { openTestDatabase } from '../../test/duckdb';
import { downloadBackup, parseWorkspace, restoreWorkspace, type Workspace } from '../backup';
import type { ChartConfig } from '../chartQuery';
import { addCharts } from '../dashboardStore';
import { db, getAllQueries, saveQuery, setPreference } from '../queryStore';

let query: (sql: string) => Table;
const { downloadDatabase } = vi.hoisted(() => ({ downloadDatabase: vi.fn() }));
vi.mock('../opfsUtils', () => ({ downloadDatabase }));
vi.mock('../durableOperations', () => ({
  executeReadQuery: async (sql: string) => query(sql),
  executeScript: async (statements: string[]) => statements.forEach((sql) => query(sql)),
}));

const config = { type: 'bar', x: 'region', y: 'revenue' } as ChartConfig;

beforeEach(async () => {
  vi.stubGlobal('localStorage', { getItem: () => null });
  ({ query } = await openTestDatabase());
  await Promise.all([db.savedCharts.clear(), db.savedQueries.clear(), db.preferences.clear()]);
});

describe('backup', () => {
  it('brings queries and charts back where they are missing', async () => {
    await saveQuery({ name: "Ann's totals", sql: "SELECT 'it''s' AS a" });
    await saveQuery({ name: 'Second', sql: 'SELECT 2' });
    await addCharts([{ source: { kind: 'table', name: 'sales' }, config, width: 6 }, { source: { kind: 'query', sql: 'FROM sales' }, config, width: 12 }]);
    const before = await getAllQueries();
    // Two windows, and a tab without anything in it
    await setPreference('editorState', { activeTabId: 'a', tabs: [{ id: 'a', label: 'Query 1', content: 'SELECT 1' }, { id: 'b', label: 'Query 2', content: ' ' }] });
    await setPreference('editorState:other', { activeTabId: 'c', tabs: [{ id: 'c', label: 'Mine', content: 'SELECT 3' }] });

    await downloadBackup();
    expect(downloadDatabase).toHaveBeenCalledWith(expect.stringMatching(/^homebench-backup-\d{4}-\d\d-\d\d\.duckdb$/));
    const workspace = parseWorkspace(query('SELECT content FROM homebench_backup.workspace'));

    await Promise.all([db.savedCharts.clear(), db.savedQueries.clear()]);
    expect(await restoreWorkspace(workspace!, new Map())).toEqual({
      queries: 2,
      charts: 2,
      tabs: expect.arrayContaining([expect.objectContaining({ content: 'SELECT 1' }), expect.objectContaining({ label: 'Mine', content: 'SELECT 3' })]),
    });
    expect((await getAllQueries()).map(({ name, sql }) => ({ name, sql }))).toEqual(before.map(({ name, sql }) => ({ name, sql })));
    expect((await db.savedCharts.orderBy('position').toArray()).map(({ source, width }) => [source, width])).toEqual([
      [{ kind: 'table', name: 'sales' }, 6], [{ kind: 'query', sql: 'FROM sales' }, 12],
    ]);

    expect(await restoreWorkspace(workspace!, new Map())).toMatchObject({ queries: 0, charts: 0 });
  });

  it('points charts at renamed tables, and tabs at the queries as saved here', async () => {
    await saveQuery({ name: 'Mine', sql: 'SELECT 0' });
    const workspace: Workspace = {
      queries: [{ id: 1, name: 'Totals', sql: 'SELECT 1', description: undefined }],
      charts: [{ source: { kind: 'table', name: 'sales' }, config, width: 6 }],
      tabs: [{ label: 'Totals', content: 'SELECT 1', savedQueryId: 1 }, { label: 'Query 2', content: 'SELECT 5' }],
    };
    const { tabs } = await restoreWorkspace(workspace, new Map([['sales', 'sales_2']]));
    const totals = (await getAllQueries()).find(({ name }) => name === 'Totals');
    expect(tabs).toEqual([{ label: 'Totals', content: 'SELECT 1', savedQueryId: totals!.id }, { label: 'Query 2', content: 'SELECT 5', savedQueryId: undefined }]);
    expect((await db.savedCharts.toArray())[0].source).toEqual({ kind: 'table', name: 'sales_2' });
  });

  it('ignores content it cannot read', () => {
    expect(parseWorkspace(query("SELECT 'not json' AS content"))).toBeNull();
    expect(parseWorkspace(query("SELECT 1 AS content WHERE false"))).toBeNull();
  });
});

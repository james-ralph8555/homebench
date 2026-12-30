import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  addQueryToHistory,
  clearQueryHistory,
  db,
  deleteQuery,
  getAllQueries,
  getPreference,
  getQueryHistory,
  restoreQuery,
  restoreQueryHistory,
  saveQuery,
  searchQueryHistory,
  setPreference,
  updateQuery,
} from '../queryStore';

describe('queryStore (Dexie + IndexedDB)', () => {
  beforeEach(async () => {
    await db.savedQueries.clear();
    await db.preferences.clear();
    await db.queryHistory.clear();
  });

  it('updates a saved query in place and brings a deleted one back unchanged', async () => {
    const id = await saveQuery({ name: 'Test', sql: 'SELECT 1', description: 'Demo' });
    await updateQuery(id, { sql: 'SELECT 2' });
    const [query, ...others] = await getAllQueries();
    expect(others).toEqual([]);
    expect(query).toMatchObject({ id, name: 'Test', sql: 'SELECT 2', description: 'Demo' });

    await deleteQuery(id);
    expect(await getAllQueries()).toEqual([]);
    await restoreQuery(query);
    expect(await getAllQueries()).toEqual([query]);
  });

  it('replaces a preference instead of adding a second one', async () => {
    expect(await getPreference('theme', 'light')).toBe('light');
    await setPreference('theme', 'dark');
    await setPreference('theme', 'blue');
    expect(await getPreference('theme', 'light')).toBe('blue');
    expect(await db.preferences.count()).toBe(1);
  });

  it('finds the newest history entries first and can undo clearing them', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2025-01-01T10:00:00Z') });
    await addQueryToHistory('SELECT a');
    vi.setSystemTime(new Date('2025-01-01T11:00:00Z'));
    await addQueryToHistory('SELECT b');
    vi.useRealTimers();

    const sql = (entries: { sql: string }[]) => entries.map((entry) => entry.sql);
    expect(sql(await searchQueryHistory('select', 1))).toEqual(['SELECT b']);
    const removed = await clearQueryHistory();
    expect(await getQueryHistory()).toEqual([]);
    await restoreQueryHistory(removed);
    expect(sql(await getQueryHistory())).toEqual(['SELECT b', 'SELECT a']);
  });
});

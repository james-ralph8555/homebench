import Dexie, { Table } from 'dexie';
import type { ChartConfig, ChartSource, ChartWidth } from './chartQuery';

export interface SavedQuery {
  id?: number;
  name: string;
  sql: string;
  description?: string;
  createdAt: Date;
  updatedAt: Date;
  tags?: string[];
}

export interface QueryHistory {
  id?: number;
  sql: string;
  executedAt: Date;
}

export interface UserPreference {
  id?: number;
  key: string;
  value: any;
  updatedAt: Date;
}

/** A chart on the dashboard. See `lib/dashboardStore.ts`. */
export interface SavedChart {
  id: number;
  source: ChartSource;
  config: ChartConfig;
  width: ChartWidth;
  /** Charts are shown in ascending order of this */
  position: number;
}

class HomeBenchDatabase extends Dexie {
  public savedQueries!: Table<SavedQuery, number>;
  public queryHistory!: Table<QueryHistory, number>;
  public preferences!: Table<UserPreference, number>;
  public savedCharts!: Table<SavedChart, number, Omit<SavedChart, 'id'>>;

  public constructor() {
    super('HomeBenchDB');
    this.version(1).stores({
      savedQueries: '++id, name, createdAt, updatedAt, *tags',
      preferences: '++id, &key, updatedAt',
    });
    
    this.version(2).stores({
      savedQueries: '++id, name, createdAt, updatedAt, *tags',
      queryHistory: '++id, executedAt, sql',
      preferences: '++id, &key, updatedAt',
    });

    this.version(3).stores({ savedCharts: '++id, position' });
  }
}

export const db = new HomeBenchDatabase();

// Query management functions
export async function saveQuery(query: Omit<SavedQuery, 'id' | 'createdAt' | 'updatedAt'>): Promise<number> {
  const now = new Date();
  return await db.savedQueries.add({
    ...query,
    createdAt: now,
    updatedAt: now,
  });
}

export async function updateQuery(id: number, updates: Partial<SavedQuery>): Promise<void> {
  await db.savedQueries.update(id, {
    ...updates,
    updatedAt: new Date(),
  });
}

export async function deleteQuery(id: number): Promise<void> {
  await db.savedQueries.delete(id);
}

/** Undo `deleteQuery`. */
export async function restoreQuery(query: SavedQuery): Promise<void> {
  await db.savedQueries.put(query);
}

export async function getAllQueries(): Promise<SavedQuery[]> {
  return await db.savedQueries.orderBy('updatedAt').reverse().toArray();
}

// Preferences management functions
export async function setPreference(key: string, value: any): Promise<void> {
  const now = new Date();
  // Upsert by unique key to avoid duplicate-key errors on subsequent writes
  const existing = await db.preferences.where('key').equals(key).first();
  if (existing && typeof existing.id === 'number') {
    await db.preferences.update(existing.id, { value, updatedAt: now });
  } else {
    await db.preferences.add({ key, value, updatedAt: now });
  }
}

export async function getPreference<T>(key: string, defaultValue: T): Promise<T> {
  const pref = await db.preferences.where('key').equals(key).first();
  return pref ? pref.value : defaultValue;
}

// Query history management functions
export async function addQueryToHistory(sql: string): Promise<number> {
  const trimmedSql = sql.trim();
  if (!trimmedSql) return -1;
  
  // Don't add duplicate queries that were executed within the last minute
  const oneMinuteAgo = new Date(Date.now() - 60000);
  const recentDuplicate = await db.queryHistory
    .where('sql').equals(trimmedSql)
    .and(query => query.executedAt > oneMinuteAgo)
    .first();
    
  if (recentDuplicate) return recentDuplicate.id!;
  
  return await db.queryHistory.add({
    sql: trimmedSql,
    executedAt: new Date(),
  });
}

export async function getQueryHistory(limit: number = 50): Promise<QueryHistory[]> {
  return await db.queryHistory
    .orderBy('executedAt')
    .reverse()
    .limit(limit)
    .toArray();
}

export async function searchQueryHistory(searchTerm: string, limit: number = 50): Promise<QueryHistory[]> {
  const lowerSearchTerm = searchTerm.toLowerCase();
  return await db.queryHistory
    .orderBy('executedAt')
    .reverse()
    .filter(query => query.sql.toLowerCase().includes(lowerSearchTerm))
    .limit(limit)
    .toArray();
}

/** Returns the removed entries for `restoreQueryHistory`. */
export async function clearQueryHistory(): Promise<QueryHistory[]> {
  return db.transaction('rw', db.queryHistory, async () => {
    const entries = await db.queryHistory.toArray();
    await db.queryHistory.clear();
    return entries;
  });
}

export async function restoreQueryHistory(entries: readonly QueryHistory[]): Promise<void> {
  await db.queryHistory.bulkPut(entries);
}

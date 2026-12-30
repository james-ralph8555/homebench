/**
 * Backs up everything someone made here in one file: the database, with the saved
 * queries, the dashboard and the query tabs in a schema of their own. Any DuckDB
 * opens it, and importing it here restores all of them.
 */

import type { Table as ArrowTable } from 'apache-arrow';
import { addCharts } from './dashboardStore';
import { executeScript } from './durableOperations';
import { readAllTabs, type QueryTab } from './editorStore';
import { downloadDatabase } from './opfsUtils';
import { db, getAllQueries, saveQuery, type SavedChart, type SavedQuery } from './queryStore';
import { quoteLiteral } from './sqlText';

/** Holds what is not data. The app lists the tables of the main schema only. */
export const BACKUP_SCHEMA = 'homebench_backup';

type BackedUpQuery = Pick<SavedQuery, 'id' | 'name' | 'sql' | 'description'>;
type BackedUpChart = Pick<SavedChart, 'source' | 'config' | 'width'>;
export type BackedUpTab = Pick<QueryTab, 'label' | 'content' | 'savedQueryId'>;

export interface Workspace {
  queries: BackedUpQuery[];
  charts: BackedUpChart[];
  tabs: BackedUpTab[];
}

/** What was added from a backup. Tabs belong to a window, which has to add them itself. */
export interface RestoredWorkspace {
  queries: number;
  charts: number;
  tabs: BackedUpTab[];
}

/** Save a copy of everything as a file. Works in every tab. */
export async function downloadBackup(): Promise<void> {
  const [queries, charts, tabs] = await Promise.all([getAllQueries(), db.savedCharts.orderBy('position').toArray(), readAllTabs()]);
  const workspace: Workspace = {
    queries: queries.map(({ id, name, sql, description }) => ({ id, name, sql, description })),
    charts: charts.map(({ source, config, width }) => ({ source, config, width })),
    tabs: tabs.filter(({ content }) => content.trim()).map(({ label, content, savedQueryId }) => ({ label, content, savedQueryId })),
  };
  // It stays in the database: removing it would change the file while the browser copies it
  await executeScript([
    `CREATE SCHEMA IF NOT EXISTS ${BACKUP_SCHEMA}`,
    `CREATE OR REPLACE TABLE ${BACKUP_SCHEMA}.workspace AS SELECT ${quoteLiteral(JSON.stringify(workspace))} AS content`,
  ]);
  await downloadDatabase(`homebench-backup-${new Date().toISOString().slice(0, 10)}.duckdb`);
}

/** What a backup holds besides tables, given its rows from the backup schema. */
export function parseWorkspace(table: ArrowTable): Workspace | null {
  try {
    const { queries, charts, tabs } = JSON.parse(String(table.getChild('content')?.get(0))) as Partial<Workspace>;
    return { queries: queries ?? [], charts: charts ?? [], tabs: tabs ?? [] };
  } catch {
    return null;
  }
}

/**
 * Add the queries and charts of a backup that are not here yet.
 * @param tableNames - New names of tables whose old ones were taken
 */
export async function restoreWorkspace(workspace: Workspace, tableNames: ReadonlyMap<string, string>): Promise<RestoredWorkspace> {
  const existing = await getAllQueries();
  const newIds = new Map<number, number>();
  let queries = 0;
  // Oldest first, so that they end up in the same order
  for (const { id, name, sql, description } of [...workspace.queries].reverse()) {
    const same = existing.find((query) => query.name === name && query.sql === sql);
    const newId = same?.id ?? await saveQuery({ name, sql, description });
    if (!same) queries++;
    if (id !== undefined) newIds.set(id, newId);
  }

  const identity = ({ source, config }: BackedUpChart) => JSON.stringify([source, config]);
  const known = new Set((await db.savedCharts.toArray()).map(identity));
  const charts = workspace.charts
    .map(({ source, config, width }): BackedUpChart => ({
      source: source.kind === 'table' ? { kind: 'table', name: tableNames.get(source.name) ?? source.name } : source,
      config,
      width,
    }))
    .filter((chart) => !known.has(identity(chart)));
  if (charts.length > 0) await addCharts(charts);

  const tabs = workspace.tabs.map(({ label, content, savedQueryId }) => ({
    label,
    content,
    savedQueryId: savedQueryId === undefined ? undefined : newIds.get(savedQueryId),
  }));
  return { queries, charts: charts.length, tabs };
}

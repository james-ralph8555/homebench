/** Deletes data for good, and gives its space back to the device. */

import type { Table as ArrowTable } from 'apache-arrow';
import { DuckDBManager } from './duckdbManager';
import { executeReadQuery, executeScript } from './durableOperations';
import { logger } from './logger';
import { wipeOpfsData } from './opfsUtils';
import { db } from './queryStore';
import type { CatalogTable } from './schemaCatalog';
import { quoteIdent } from './sqlText';

/**
 * A checkpoint makes the space of deleted tables free for new ones. Only the
 * checkpoint after the next change takes it off the file, so this is a change
 * that leaves nothing behind.
 */
const SHRINK_FILE = ['CHECKPOINT', 'BEGIN', 'CREATE SCHEMA homebench_shrink', 'DROP SCHEMA homebench_shrink', 'COMMIT'];

async function deleteWith(statements: readonly string[]): Promise<void> {
  await executeScript(statements);
  await executeScript(SHRINK_FILE).catch((error) => logger.warn('Could not shrink the database file:', error));
}

export async function dropTable({ name, kind }: Pick<CatalogTable, 'name' | 'kind'>): Promise<void> {
  await deleteWith([`DROP ${kind.toUpperCase()} ${quoteIdent(name)}`]);
}

interface SchemaObject {
  schema: string;
  name: string;
}

const readRows = async <T>(sql: string) => ((await executeReadQuery(sql)) as ArrowTable).toArray().map((row) => row.toJSON() as T);

/** Delete the tables and views of all schemas, or none of them. */
export async function dropAllTables(): Promise<void> {
  const [views, tables, references] = await Promise.all([
    readRows<SchemaObject>('SELECT schema_name AS schema, view_name AS name FROM duckdb_views() WHERE database_name = current_database() AND NOT internal'),
    readRows<SchemaObject>('SELECT schema_name AS schema, table_name AS name FROM duckdb_tables() WHERE database_name = current_database() AND NOT internal'),
    readRows<SchemaObject & { target: string }>(`SELECT schema_name AS schema, table_name AS name, referenced_table AS target FROM duckdb_constraints()
      WHERE database_name = current_database() AND constraint_type = 'FOREIGN KEY'`),
  ]);
  if (views.length + tables.length === 0) return;
  const drop = (kind: string) => ({ schema, name }: SchemaObject) => `DROP ${kind} ${quoteIdent(schema)}.${quoteIdent(name)}`;
  await deleteWith(['BEGIN', ...views.map(drop('VIEW')), ...referencingFirst(tables, references).map(drop('TABLE')), 'COMMIT']);
}

/** DuckDB refuses to drop a table while another one has a foreign key to it. */
function referencingFirst(tables: readonly SchemaObject[], references: readonly (SchemaObject & { target: string })[]): SchemaObject[] {
  const ordered: SchemaObject[] = [];
  let remaining = tables;
  while (remaining.length > 0) {
    const isReferenced = ({ schema, name }: SchemaObject) => references.some((reference) =>
      reference.schema === schema && reference.target === name && reference.name !== name
      && remaining.some((other) => other.schema === schema && other.name === reference.name));
    const free = remaining.filter((table) => !isReferenced(table));
    // References cannot form a circle, because a table can only refer to existing ones
    ordered.push(...free);
    remaining = remaining.filter((table) => !free.includes(table));
  }
  return ordered;
}

const RESET_CHANNEL = 'homebench:reset';

/** Delete all tables, queries, charts and settings, and start afresh in every window. */
export async function deleteEverything(): Promise<void> {
  const manager = DuckDBManager.getInstance();
  // Only the window that has the database open can delete its file
  const isElsewhere = await manager.getDatabaseState().then((state) => state.db === null, () => false);
  if (isElsewhere) await manager.requestLeadership();
  await Promise.all(db.tables.map((table) => table.clear()));
  localStorage.clear();
  sessionStorage.clear();
  await wipeOpfsData();
  const channel = new BroadcastChannel(RESET_CHANNEL);
  channel.postMessage(null);
  channel.close();
  window.location.reload();
}

/** Call back when another window has deleted everything. Returns a function that ends this. */
export function watchForReset(onReset: () => void): () => void {
  const channel = new BroadcastChannel(RESET_CHANNEL);
  channel.onmessage = onReset;
  return () => channel.close();
}

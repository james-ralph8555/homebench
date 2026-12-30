/** Changes the names, types and columns of a table. */

import type { Table as ArrowTable } from 'apache-arrow';
import { convertColumn } from './columnConversion';
import { renameInCharts, type TableRename } from './dashboardStore';
import { executeReadQuery, executeScript } from './durableOperations';
import type { CatalogTable } from './schemaCatalog';
import { quoteIdent } from './sqlText';

export interface ColumnEdit {
  /** Its current name and type */
  name: string;
  type: string;
  newName: string;
  newType: string;
  isRemoved: boolean;
}

export interface TableEdit {
  newName: string;
  columns: ColumnEdit[];
}

/** The statements for an edit, in one transaction. Types are given as SQL for the converted column. */
export function editTableSql(
  { name, kind }: Pick<CatalogTable, 'name' | 'kind'>,
  { newName, columns }: TableEdit,
  conversions: ReadonlyMap<string, string>
): string[] {
  const alter = `ALTER ${kind.toUpperCase()} ${quoteIdent(name)}`;
  const statements = columns.filter(({ isRemoved }) => isRemoved).map((column) => `${alter} DROP COLUMN ${quoteIdent(column.name)}`);
  const kept = columns.filter(({ isRemoved }) => !isRemoved);
  for (const column of kept) {
    const sql = conversions.get(column.name);
    if (sql) statements.push(`${alter} ALTER COLUMN ${quoteIdent(column.name)} SET DATA TYPE ${column.newType} USING ${sql}`);
  }

  // Two columns can swap names, so names that are in use are made free first
  const renamed = kept.filter((column) => column.newName !== column.name);
  const isInUse = (newName: string) => renamed.some((column) => column.name.toLowerCase() === newName.toLowerCase());
  const temporaryName = (column: ColumnEdit) => `${column.newName}__renaming`;
  const viaTemporary = renamed.filter((column) => isInUse(column.newName));
  for (const column of viaTemporary) statements.push(`${alter} RENAME COLUMN ${quoteIdent(column.name)} TO ${quoteIdent(temporaryName(column))}`);
  for (const column of renamed) {
    const currentName = viaTemporary.includes(column) ? temporaryName(column) : column.name;
    statements.push(`${alter} RENAME COLUMN ${quoteIdent(currentName)} TO ${quoteIdent(column.newName)}`);
  }
  if (newName !== name) statements.push(`${alter} RENAME TO ${quoteIdent(newName)}`);
  return statements.length > 0 ? ['BEGIN', ...statements, 'COMMIT'] : [];
}

/** Apply an edit to a table, and to the charts that show it. Returns what has a new name now. */
export async function editTable(table: CatalogTable, edit: TableEdit): Promise<TableRename> {
  const conversions = new Map<string, string>();
  for (const column of edit.columns) {
    if (!column.isRemoved && column.newType !== column.type) {
      conversions.set(column.name, (await convertColumn(quoteIdent(table.name), column, column.newType)).sql);
    }
  }
  const statements = editTableSql(table, edit, conversions);
  if (statements.length > 0) await executeScript(statements);
  const rename = { table: table.name, newTable: edit.newName, columns: new Map(edit.columns.map(({ name, newName }) => [name, newName])) };
  await renameInCharts(rename);
  return rename;
}

/** Names of the views whose definition mentions a table. They break when it is renamed. */
export async function findDependentViews(tableName: string): Promise<string[]> {
  const views = (await executeReadQuery('SELECT view_name AS name, sql FROM duckdb_views() WHERE NOT internal')) as ArrowTable;
  const escaped = tableName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const mention = new RegExp(`(?<![\\p{L}\\p{N}_])${escaped}(?![\\p{L}\\p{N}_])`, 'iu');
  return views.toArray().map(({ name, sql }) => ({ name: String(name), sql: String(sql) }))
    .filter(({ name, sql }) => name !== tableName && mention.test(sql.replace(/^CREATE VIEW \S+ AS/i, '')))
    .map(({ name }) => name);
}

/**
 * Saves the result of a query as a file. DuckDB writes it in the tab that has the
 * database, which hands it to the tab that asked for it.
 */

import { DuckDBManager } from './duckdbManager';
import { logger } from './logger';
import { saveBlob } from './saveFile';
import { asSubquery, isSubquery } from './sqlText';

export type ExportFormat = 'CSV' | 'PARQUET' | 'JSON';

const FORMATS: Record<ExportFormat, { copyOptions: string; mimeType: string }> = {
  CSV: { copyOptions: 'FORMAT CSV, HEADER', mimeType: 'text/csv' },
  PARQUET: { copyOptions: 'FORMAT PARQUET', mimeType: 'application/vnd.apache.parquet' },
  JSON: { copyOptions: 'FORMAT JSON, ARRAY true', mimeType: 'application/json' },
};

/** Save all rows of a query. Works in every tab. */
export async function exportQueryAsFile(query: string, fileName: string, format: ExportFormat): Promise<void> {
  const sql = query.trim().replace(/;+$/, '');
  if (!isSubquery(sql)) {
    throw new Error('Cannot export results of CREATE/INSERT/UPDATE/DELETE statements. Use SELECT queries to export data.');
  }

  const { copyOptions, mimeType } = FORMATS[format];
  const manager = DuckDBManager.getInstance();
  const temporaryName = `export_${crypto.randomUUID()}.${format.toLowerCase()}`;
  try {
    // Selecting from the query tells repeated column names apart, which JSON needs,
    // and lets COPY accept statements like SUMMARIZE
    await manager.executeQuery(`COPY (SELECT * FROM ${asSubquery(sql)}) TO '${temporaryName}' (${copyOptions})`);
    saveBlob(new Blob([await manager.readFile(temporaryName)], { type: mimeType }), fileName);
  } finally {
    await manager.dropFile(temporaryName).catch((error) => logger.warn(`Could not release ${temporaryName}:`, error));
  }
}

/** A file name after the first table of the query and the current time. */
export function suggestFileName(query: string, format: ExportFormat): string {
  const tableMatch = query.match(/FROM\s+["`']?([^"`'\s]+)["`']?/i);
  const tableName = tableMatch ? tableMatch[1] : 'query_result';
  const timestamp = new Date().toISOString().slice(0, 19).replace(/:/g, '-');
  return `${tableName}_${timestamp}.${format.toLowerCase()}`;
}

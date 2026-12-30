/**
 * Saves the result of a query as a file. DuckDB writes it in the tab that has the
 * database, which hands it to the tab that asked for it.
 */

import { DuckDBManager } from './duckdbManager';
import { trimArchive } from './excelFile';
import { logger } from './logger';
import { saveBlob } from './saveFile';
import { asSubquery, isSubquery } from './sqlText';
import { toErrorMessage } from './utils';

export type ExportFormat = 'CSV' | 'XLSX' | 'PARQUET' | 'JSON';

const FORMATS: Record<ExportFormat, { copyOptions: string; mimeType: string }> = {
  CSV: { copyOptions: 'FORMAT CSV, HEADER', mimeType: 'text/csv' },
  XLSX: { copyOptions: 'FORMAT XLSX, HEADER true', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
  PARQUET: { copyOptions: 'FORMAT PARQUET', mimeType: 'application/vnd.apache.parquet' },
  JSON: { copyOptions: 'FORMAT JSON, ARRAY true', mimeType: 'application/json' },
};

export const EXPORT_FORMATS: { format: ExportFormat; label: string; description: string }[] = [
  { format: 'CSV', label: 'CSV', description: 'Opens almost anywhere' },
  { format: 'XLSX', label: 'Excel', description: 'Keeps numbers and dates as such' },
  { format: 'PARQUET', label: 'Parquet', description: 'Small, with exact types' },
  { format: 'JSON', label: 'JSON', description: 'A list of objects' },
];

/** Save all rows of a query. Works in every tab. */
export async function exportQueryAsFile(query: string, fileName: string, format: ExportFormat): Promise<void> {
  const sql = query.trim().replace(/;+$/, '');
  if (!isSubquery(sql)) {
    throw new Error('Cannot export results of CREATE/INSERT/UPDATE/DELETE statements. Use SELECT queries to export data.');
  }

  const { copyOptions, mimeType } = FORMATS[format];
  const manager = DuckDBManager.getInstance();
  const temporaryName = `export_${crypto.randomUUID()}.${format.toLowerCase()}`;
  if (format === 'XLSX') {
    await manager.executeQuery('LOAD excel').catch((error) => {
      throw new Error(`DuckDB could not load its Excel extension, which it downloads the first time.\n\n${toErrorMessage(error)}`);
    });
  }
  try {
    // Selecting from the query tells repeated column names apart, which JSON needs,
    // and lets COPY accept statements like SUMMARIZE
    await manager.executeQuery(`COPY (SELECT * FROM ${asSubquery(sql)}) TO '${temporaryName}' (${copyOptions})`);
    const file = await manager.readFile(temporaryName);
    saveBlob(new Blob([format === 'XLSX' ? await trimArchive(file) : file], { type: mimeType }), fileName);
  } catch (error) {
    if (!toErrorMessage(error).includes('Sheet row limit')) throw error;
    throw new Error('An Excel sheet has room for 1,048,576 rows, and this result has more. Export it as CSV or Parquet instead.');
  } finally {
    await manager.dropFile(temporaryName).catch((error) => logger.warn(`Could not release ${temporaryName}:`, error));
  }
}

/** A file name after the first table of the query and the current time. */
export function suggestFileName(query: string, format: ExportFormat): string {
  const table = /\bFROM\s+(?:"((?:[^"]|"")+)"|([\p{L}_][\p{L}\p{N}_]*))/iu.exec(query);
  // Characters that file systems reserve
  const name = (table?.[1]?.replace(/""/g, '"') ?? table?.[2] ?? 'query_result').replace(/[\\/:*?"<>|]/g, '_');
  const timestamp = new Date().toISOString().slice(0, 19).replace(/:/g, '-');
  return `${name}_${timestamp}.${format.toLowerCase()}`;
}

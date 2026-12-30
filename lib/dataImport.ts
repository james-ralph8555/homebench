/**
 * Turns files, URLs, pasted text and DuckDB databases into tables.
 */

import type { Table as ArrowTable } from 'apache-arrow';
import { dataFormat, readFunction, selectWithTypes } from './dataFormats';
import { DuckDBManager } from './duckdbManager';
import { executeDurableWrite, executeReadQuery } from './durableOperations';
import { logger } from './logger';
import type { TypeOverride } from './schemaDetection';
import { quoteIdent, quoteLiteral } from './sqlText';
import { toErrorMessage } from './utils';

export interface ImportedTable {
  name: string;
  rowCount?: number;
  /** An earlier import of the same source was replaced */
  replaced: boolean;
  warnings: string[];
}

/** Column types chosen in the schema preview */
export interface CustomTypes {
  columnNames: string[];
  overrides: TypeOverride[];
}

interface ExistingTable {
  name: string;
  comment: string | null;
}

/**
 * Marks a table as imported from `source`. It is the table's comment, so it
 * stays with the table when that is renamed and is gone once SQL creates the
 * table anew.
 */
export const importComment = (source: string) => `Imported from ${source}`;

const MAX_FILE_BYTES = 4 * 1024 * 1024 * 1024; // WebAssembly address space

/** `sales data (1).csv.gz` → `sales_data_1` */
export function tableNameFor(fileName: string): string {
  const stem = fileName.replace(/\.gz$/i, '').replace(/\.[^.]*$/, '');
  return stem.replace(/[^\p{L}\p{N}_]+/gu, '_').replace(/^_+|_+$/g, '') || 'data';
}

/**
 * Pick the table to import into. Importing the same source again replaces its
 * table; any other table that has the name is kept and a number is added.
 */
export function chooseTable(
  preferredName: string,
  source: string,
  existing: readonly ExistingTable[]
): { name: string; replaced: boolean } {
  for (let attempt = 1; ; attempt++) {
    const name = attempt === 1 ? preferredName : `${preferredName}_${attempt}`;
    // DuckDB names are case-insensitive
    const taken = existing.find((table) => table.name.toLowerCase() === name.toLowerCase());
    if (!taken) return { name, replaced: false };
    if (taken.comment === importComment(source)) return { name: taken.name, replaced: true };
  }
}

async function listExistingTables(): Promise<ExistingTable[]> {
  const result = (await executeReadQuery(`
    SELECT table_name AS name, comment FROM duckdb_tables()
    WHERE database_name = current_database() AND schema_name = 'main' AND NOT temporary
    UNION ALL
    SELECT view_name, comment FROM duckdb_views()
    WHERE database_name = current_database() AND schema_name = 'main' AND NOT temporary
  `)) as ArrowTable;
  return result.toArray().map((row) => row.toJSON() as unknown as ExistingTable);
}

/** Create a table from the rows of `query` and mark it as imported from `source`. */
async function createImportedTable(preferredName: string, source: string, query: string): Promise<ImportedTable> {
  for (let attempt = 1; ; attempt++) {
    const { name, replaced } = chooseTable(preferredName, source, await listExistingTables());
    const result = await executeDurableWrite(`CREATE ${replaced ? 'OR REPLACE ' : ''}TABLE ${quoteIdent(name)} AS ${query}`, [], {
      description: `Importing into table "${name}"`,
      retryAttempts: 3 // File operations may need more retries
    });
    if (result.success) {
      const marked = await executeDurableWrite(`COMMENT ON TABLE ${quoteIdent(name)} IS ${quoteLiteral(importComment(source))}`);
      if (!marked.success) logger.warn(`Could not record where "${name}" came from:`, marked.error);
      return { name, rowCount: result.rowsAffected, replaced, warnings: [] };
    }
    const message = toErrorMessage(result.error);
    // Another tab can take the name first; then choose again
    const isNameTaken = !replaced && /already exists/i.test(message);
    if (!isNameTaken || attempt === 5) throw new Error(explainImportError(message));
  }
}

/** Why a file cannot be imported, as far as that can be told without reading it. */
export function findFileProblem(file: File): string | null {
  if (!dataFormat(file.name)) return 'This file type is not supported. Use CSV, TSV, Parquet, JSON, Excel (.xlsx) or DuckDB files.';
  if (file.size === 0) return 'The file is empty.';
  if (file.size > MAX_FILE_BYTES) return 'The file is larger than 4 GB, the most a browser tab can address.';
  return null;
}

/**
 * Let DuckDB read a file for as long as `work` runs, under the name passed to it.
 *
 * DuckDB-WASM reads every registered file whose name starts with the requested
 * one, so `a.csv` would bring in the rows of `a.csv.gz`. The unique prefix rules
 * that out.
 */
export async function withDataFile<T>(file: File, work: (registeredName: string) => Promise<T>): Promise<T> {
  const problem = findFileProblem(file);
  if (problem) throw new Error(problem);

  const manager = DuckDBManager.getInstance();
  const prefix = `${crypto.randomUUID()}-`;
  // The replaced characters would turn the name into a pattern
  const registeredName = prefix + file.name.replace(/[*?[\]]/g, '_');
  await manager.registerFile(registeredName, file);
  try {
    return await work(registeredName);
  } catch (error) {
    throw new Error(toErrorMessage(error).split(prefix).join(''));
  } finally {
    await manager.dropFile(registeredName).catch((error) => logger.warn(`Could not release ${file.name}:`, error));
  }
}

/**
 * Import a file.
 * @param source - Identifies where the data came from; importing the same source again replaces its table
 */
export async function importFile(file: File, source = file.name, types?: CustomTypes): Promise<ImportedTable[]> {
  return withDataFile(file, async (registeredName) => {
    if (dataFormat(file.name) === 'duckdb') return importDatabase(registeredName, source);

    const overrides = types?.overrides ?? [];
    const query = types && overrides.length > 0
      ? selectWithTypes(registeredName, types.columnNames, overrides)
      : `SELECT * FROM ${readFunction(registeredName)}`;
    const table = await createImportedTable(tableNameFor(file.name), source, query);
    return [{ ...table, warnings: await findLostValues(registeredName, overrides) }];
  });
}

/** Warnings about values that were present in the file but do not fit the type chosen for their column. */
async function findLostValues(registeredName: string, overrides: readonly TypeOverride[]): Promise<string[]> {
  const warnings: string[] = [];
  for (const { columnName, newType } of overrides) {
    const column = quoteIdent(columnName);
    const result = (await executeReadQuery(
      `SELECT count(*)::DOUBLE AS lost FROM ${readFunction(registeredName)} WHERE ${column} IS NOT NULL AND TRY_CAST(${column} AS ${newType}) IS NULL`
    )) as ArrowTable;
    const lost: number = result.getChild('lost')!.get(0);
    if (lost > 0) warnings.push(`${lost.toLocaleString()} ${lost === 1 ? 'value' : 'values'} of "${columnName}" could not be read as ${newType} and became NULL`);
  }
  return warnings;
}

function explainImportError(message: string): string {
  if (message.includes('TransactionContext') || message.includes('File is not opened in write mode')) {
    return `The database stopped accepting writes, which can happen after an interrupted import. Reload the page and try again; if it persists, use Settings → Wipe OPFS Data.\n\n${message}`;
  }
  if (message.includes('maximum_object_size')) {
    return `A JSON object in this file is larger than 100 MB. Converting the file to Parquet or newline-delimited JSON avoids the limit.\n\n${message}`;
  }
  return message;
}

/** Copy the tables and views of a registered DuckDB database file. */
async function importDatabase(registeredName: string, source: string): Promise<ImportedTable[]> {
  const manager = DuckDBManager.getInstance();
  // Another tab may be importing a database at the same time
  const alias = `import_${crypto.randomUUID().replace(/-/g, '')}`;
  const listObjects = async (kind: 'table' | 'view') => {
    const result: ArrowTable = await manager.executeQuery(`
      SELECT schema_name AS schema, ${kind}_name AS name, sql
      FROM duckdb_${kind}s()
      WHERE database_name = ${quoteLiteral(alias)} AND NOT internal
      ORDER BY ${kind}_oid
    `);
    return result.toArray().map((row) => row.toJSON() as { schema: string; name: string; sql: string });
  };

  await manager.executeQuery(`ATTACH ${quoteLiteral(registeredName)} AS ${alias} (READ_ONLY)`);
  try {
    const imported: ImportedTable[] = [];
    // Whether something here has the name of something in the imported database
    let hasNameClash = false;
    for (const { schema, name } of await listObjects('table')) {
      const preferredName = schema === 'main' ? name : `${schema}_${name}`;
      const table = await createImportedTable(preferredName, `${source} (${schema}.${name})`, `FROM ${alias}.${quoteIdent(schema)}.${quoteIdent(name)}`);
      hasNameClash ||= table.name.toLowerCase() !== preferredName.toLowerCase();
      imported.push(table);
    }

    const skippedViews: string[] = [];
    for (const { schema, name, sql } of await listObjects('view')) {
      const viewSource = `${source} (${schema}.${name})`;
      const target = chooseTable(name, viewSource, await listExistingTables());
      hasNameClash ||= target.name.toLowerCase() !== name.toLowerCase();
      // Views are copied by their definition, which names what they read. After a
      // clash that could be an unrelated table or view.
      const isCopied = schema === 'main' && !hasNameClash
        && (await executeDurableWrite(target.replaced ? sql.replace(/^CREATE VIEW/i, 'CREATE OR REPLACE VIEW') : sql)).success;
      if (isCopied) await executeDurableWrite(`COMMENT ON VIEW ${quoteIdent(name)} IS ${quoteLiteral(importComment(viewSource))}`);
      else skippedViews.push(name);
    }

    if (imported.length === 0) throw new Error('This database contains no tables.');
    if (skippedViews.length > 0) imported[0].warnings.push(`Views not copied: ${skippedViews.join(', ')}`);
    return imported;
  } finally {
    await manager.executeQuery(`DETACH DATABASE ${alias}`);
  }
}

/** Import CSV or tab-separated text, such as cells copied from a spreadsheet. */
export async function importText(text: string): Promise<ImportedTable[]> {
  // Every paste is a source of its own, so it never replaces an earlier one
  return importFile(new File([text], 'pasted_data.csv'), `clipboard ${crypto.randomUUID()}`);
}

/**
 * Download a data file straight from its host. Cookies and the referrer are
 * left out, so the host learns nothing beyond the request itself.
 */
export async function downloadFile(
  address: string,
  onProgress: (loadedBytes: number, totalBytes: number | null) => void
): Promise<File> {
  const url = toDirectUrl(address);
  let response: Response;
  try {
    response = await fetch(url, { credentials: 'omit', referrerPolicy: 'no-referrer' });
  } catch {
    throw new Error(`Could not read from ${url.host}. Check the address; if it is right, that server does not allow other websites to read its files (CORS). Download the file yourself and drop it here.`);
  }
  if (!response.ok) throw new Error(`${url.host} answered ${response.status} ${response.statusText}`.trim());

  const total = Number(response.headers.get('content-length')) || null;
  const chunks: BlobPart[] = [];
  let loaded = 0;
  let reportedAt = 0;
  const reader = response.body!.getReader();
  for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
    chunks.push(chunk.value);
    loaded += chunk.value.byteLength;
    // Chunks arrive far faster than progress is worth showing
    if (performance.now() - reportedAt > 100) {
      reportedAt = performance.now();
      onProgress(loaded, total);
    }
  }
  const blob = new Blob(chunks);
  const contentType = response.headers.get('content-type') ?? '';
  return new File([blob], remoteFileName(url, contentType, await blob.slice(0, 256).text()));
}

/**
 * An address as the source of an import. Its query can hold access tokens and
 * the source is saved with the database, so only a fingerprint of it is kept.
 */
export function addressSource(address: string): string {
  const queryStart = address.indexOf('?');
  if (queryStart === -1) return address;
  let hash = 0x811c9dc5; // FNV-1a
  for (const byte of new TextEncoder().encode(address.slice(queryStart))) hash = Math.imul(hash ^ byte, 0x01000193);
  return `${address.slice(0, queryStart)}?…${(hash >>> 0).toString(16)}`;
}

/** Parse an address, pointing GitHub file pages at the file itself. */
export function toDirectUrl(address: string): URL {
  let url: URL | null = null;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(address) ? address : `https://${address}`);
  } catch {
    // Reported below
  }
  // Chrome encodes characters that are not allowed in a host name instead of rejecting them
  if (!url || url.hostname.includes('%')) throw new Error('That is not a valid address.');
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('Only http and https addresses can be imported.');
  const githubFile = url.hostname === 'github.com' && /^\/([^/]+\/[^/]+)\/(?:blob|raw)\/(.+)$/.exec(url.pathname);
  return githubFile ? new URL(`https://raw.githubusercontent.com/${githubFile[1]}/${githubFile[2]}`) : url;
}

/** A file name with an extension DuckDB can go by, derived from the content if the address has none. */
export function remoteFileName(url: URL, contentType: string, start: string): string {
  const lastSegment = decodeURIComponent(url.pathname.split('/').filter(Boolean).pop() ?? '') || url.hostname;
  const hasDataExtension = dataFormat(lastSegment) !== null;
  // Login and error pages can come under the address of a data file
  const isWebPage = /^\s*<(?:!doctype|html)/i.test(start)
    || (contentType.includes('text/html') && (!hasDataExtension || /^\s*</.test(start)));
  if (isWebPage) throw new Error('That address returns a web page, not a data file.');
  if (hasDataExtension) return lastSegment;
  if (start.startsWith('PAR1')) return `${lastSegment}.parquet`;
  if (contentType.includes('spreadsheetml')) return `${lastSegment}.xlsx`;
  return /^\s*[[{]/.test(start) ? `${lastSegment}.json` : `${lastSegment}.csv`;
}

/** Create a small, always identical sales table to try the workbench with. */
export async function importSampleData(): Promise<ImportedTable[]> {
  return [await createImportedTable('sample_sales', 'HomeBench sample data', `
    WITH orders AS (
      SELECT
        range AS i,
        -- 104 whole weeks, so that no weekly total is cut short
        DATE '2024-01-01' + (range * 728 // 5000)::INTEGER AS order_date,
        1 + (hash(range) % 5)::INTEGER AS product_id,
        1 + (hash(range + 100000) % 7)::INTEGER AS region_id,
        hash(range + 200000) % 1000 / 1000.0 AS luck
      FROM range(5000)
    )
    SELECT
      10001 + i AS order_id,
      order_date,
      -- Seven slots for four regions make some regions busier than others
      ['North', 'North', 'North', 'West', 'West', 'South', 'East'][region_id] AS region,
      ['Coffee', 'Tea', 'Pastry', 'Sandwich', 'Juice'][product_id] AS product,
      -- Demand grows over time and peaks every winter
      greatest(1, round((4 + i / 1000.0) * (1 + 0.5 * cos(2 * pi() * dayofyear(order_date) / 365)) * (0.4 + 1.2 * luck)))::INTEGER AS units,
      [3.50, 2.80, 4.20, 7.90, 4.60][product_id]::DECIMAL(6, 2) AS unit_price,
      (units * unit_price)::DECIMAL(10, 2) AS revenue,
      luck > 0.6 AS is_online
    FROM orders
  `)];
}

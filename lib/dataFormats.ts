/** File formats DuckDB can import and the table function that reads each. */

import { quoteIdent, quoteLiteral } from './sqlText';

export type DataFormat = 'csv' | 'parquet' | 'json' | 'xlsx' | 'duckdb';

const FORMAT_BY_EXTENSION: Record<string, DataFormat | undefined> = {
  csv: 'csv',
  tsv: 'csv',
  txt: 'csv',
  parquet: 'parquet',
  json: 'json',
  jsonl: 'json',
  ndjson: 'json',
  xlsx: 'xlsx',
  duckdb: 'duckdb',
  db: 'duckdb',
};

/** `accept` value for file inputs. */
export const ACCEPTED_FILES = [...Object.keys(FORMAT_BY_EXTENSION), 'gz'].map((extension) => `.${extension}`).join(',');

/** Format by file name, looking through a gzip suffix (`data.csv.gz`). */
export function dataFormat(fileName: string): DataFormat | null {
  const extension = /\.([^.]+)$/.exec(fileName.toLowerCase().replace(/\.gz$/, ''))?.[1];
  return (extension && FORMAT_BY_EXTENSION[extension]) || null;
}

/** SQL table function that reads a registered file. */
export function readFunction(fileName: string): string {
  const file = quoteLiteral(fileName);
  switch (dataFormat(fileName)) {
    case 'csv':
      return `read_csv_auto(${file})`;
    case 'parquet':
      return `read_parquet(${file})`;
    case 'json':
      return `read_json_auto(${file}, maximum_object_size = 104857600)`;
    case 'xlsx':
      return `read_xlsx(${file}, header=true)`;
    default:
      throw new Error(`Unsupported file type: ${fileName}`);
  }
}

/**
 * SELECT that reads a file with some columns converted. TRY_CAST turns values
 * that do not fit the new type into NULL instead of failing the import.
 */
export function selectWithTypes(
  fileName: string,
  columnNames: readonly string[],
  typeOverrides: readonly { columnName: string; newType: string }[]
): string {
  const overrides = new Map(typeOverrides.map(({ columnName, newType }) => [columnName, newType]));
  const selectClauses = columnNames.map((columnName) => {
    const column = quoteIdent(columnName);
    const newType = overrides.get(columnName);
    return newType ? `TRY_CAST(${column} AS ${newType}) AS ${column}` : column;
  });
  return `SELECT ${selectClauses.join(', ')} FROM ${readFunction(fileName)}`;
}

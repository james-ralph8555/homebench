/** File formats that can be imported. */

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

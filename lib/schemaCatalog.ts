/**
 * The tables and views of the workbench database with their columns, and the
 * engine's function list for the editor.
 */

import type { Table as ArrowTable } from 'apache-arrow';
import { executeReadQuery } from './durableOperations';
import { quoteIdent, quoteLiteral } from './sqlText';

export interface CatalogColumn {
  name: string;
  type: string;
}

export interface CatalogTable {
  name: string;
  kind: 'table' | 'view';
  columns: CatalogColumn[];
  /** Null for views, which can be expensive to count. */
  rowCount: number | null;
  /** From COMMENT ON; imported tables say where they came from. */
  comment: string | null;
}

export interface SqlFunction {
  name: string;
  kind: string;
  parameters: string;
  description: string | null;
}

async function readRows<T>(sql: string): Promise<T[]> {
  const table = (await executeReadQuery(sql)) as ArrowTable;
  return table.toArray().map((row) => row.toJSON() as T);
}

export async function loadCatalog(): Promise<CatalogTable[]> {
  const rows = await readRows<Pick<CatalogTable, 'name' | 'kind' | 'comment'> & { column_name: string | null; data_type: string }>(`
    SELECT t.name, t.kind, t.comment, c.column_name, c.data_type
    FROM (
      SELECT table_name AS name, 'table' AS kind, comment FROM duckdb_tables()
      WHERE database_name = current_database() AND schema_name = 'main' AND NOT internal AND NOT temporary
      UNION ALL
      SELECT view_name, 'view', comment FROM duckdb_views()
      WHERE database_name = current_database() AND schema_name = 'main' AND NOT internal AND NOT temporary
    ) t
    LEFT JOIN duckdb_columns() c
      ON c.database_name = current_database() AND c.schema_name = 'main' AND c.table_name = t.name
    ORDER BY t.name, c.column_index
  `);

  const tables = new Map<string, CatalogTable>();
  for (const { name, kind, comment, column_name, data_type } of rows) {
    const table: CatalogTable = tables.get(name) ?? { name, kind, comment, columns: [], rowCount: null };
    if (column_name !== null) table.columns.push({ name: column_name, type: data_type });
    tables.set(name, table);
  }

  const countable = [...tables.values()].filter((table) => table.kind === 'table');
  if (countable.length > 0) {
    const counts = await readRows<{ name: string; n: number }>(
      countable
        .map(({ name }) => `SELECT ${quoteLiteral(name)} AS name, count(*)::DOUBLE AS n FROM main.${quoteIdent(name)}`)
        .join(' UNION ALL ')
    );
    for (const { name, n } of counts) tables.get(name)!.rowCount = n;
  }
  return [...tables.values()];
}

/** Functions the running DuckDB build offers, for editor completion. */
export async function loadFunctions(): Promise<SqlFunction[]> {
  return readRows<SqlFunction>(`
    SELECT
      function_name AS name,
      any_value(function_type) AS kind,
      coalesce(any_value(array_to_string(parameters, ', ')), '') AS parameters,
      any_value(description) AS description
    FROM duckdb_functions()
    WHERE function_type IN ('scalar', 'aggregate', 'macro', 'table', 'table_macro')
      AND regexp_matches(function_name, '^[a-z][a-z0-9_]*$')
    GROUP BY function_name
    ORDER BY function_name
  `);
}

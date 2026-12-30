/** Puts tables with the same columns into one, such as those of a file per month. */

import type { Table as ArrowTable } from 'apache-arrow';
import { columnKind } from './chartQuery';
import { importComment } from './dataImport';
import { executeReadQuery, executeScript } from './durableOperations';
import type { CatalogTable } from './schemaCatalog';
import { quoteIdent, quoteLiteral } from './sqlText';

/** Says for each row of a combined table which file it is from */
export const SOURCE_COLUMN = 'source_file';
const COMBINED_COMMENT = 'Combined from several files';
const IMPORT_COMMENT = importComment('');

export interface Combination {
  /** The tables whose rows are put together; they are gone afterwards */
  parts: CatalogTable[];
  /** An existing table to add them to */
  target: CatalogTable | null;
  /** Suggested name for a new table */
  name: string;
  /** Columns without any values, whose types say nothing */
  empty: EmptyColumns;
}

/** Names of columns by table */
type EmptyColumns = ReadonlyMap<string, ReadonlySet<string>>;

const originOf = ({ name, comment }: CatalogTable) => (comment?.startsWith(IMPORT_COMMENT) ? comment.slice(IMPORT_COMMENT.length) : name);

const columnsOf = (table: CatalogTable) => table.columns.filter(({ name }) => name !== SOURCE_COLUMN);

/** Whether the columns of one table are those of the other, of which it may lack a few. Leaves their types aside. */
function haveSameColumns(a: CatalogTable, b: CatalogTable): boolean {
  const [fewer, more] = [columnsOf(a), columnsOf(b)].sort((x, y) => x.length - y.length);
  const names = new Set(more.map(({ name }) => name.toLowerCase()));
  return fewer.length >= 2 && fewer.length >= more.length / 2 && fewer.every(({ name }) => names.has(name.toLowerCase()));
}

/** The columns both tables have, but with different kinds of values */
function findMismatches(a: CatalogTable, b: CatalogTable): string[] {
  const kinds = new Map(columnsOf(b).map(({ name, type }) => [name.toLowerCase(), columnKind(type)]));
  return columnsOf(a).filter(({ name, type }) => (kinds.get(name.toLowerCase()) ?? columnKind(type)) !== columnKind(type)).map(({ name }) => name.toLowerCase());
}

/** Which of these text columns have no values. Importing turns an empty column into text. */
async function findEmptyColumns(tables: readonly CatalogTable[], names: ReadonlySet<string>): Promise<EmptyColumns> {
  const candidates = tables.flatMap((table) => table.columns
    .filter(({ name, type }) => type === 'VARCHAR' && names.has(name.toLowerCase()))
    .map(({ name }) => ({ table: table.name, name })));
  const empty = new Map<string, Set<string>>();
  if (candidates.length === 0) return empty;
  const counts = (await executeReadQuery(
    `SELECT ${candidates.map(({ table, name }, i) => `(SELECT count(${quoteIdent(name)}) FROM ${quoteIdent(table)})::DOUBLE AS count_${i}`).join(', ')}`
  )) as ArrowTable;
  candidates.forEach(({ table, name }, i) => {
    if (counts.getChild(`count_${i}`)?.get(0) === 0) empty.set(table, (empty.get(table) ?? new Set()).add(name.toLowerCase()));
  });
  return empty;
}

/** `orders_2025` for `orders_2025_01` and `orders_2025_02` */
export function commonName(names: readonly string[]): string {
  const [first, ...others] = names.map((name) => name.split('_'));
  let shared = 0;
  while (shared < first.length && others.every((words) => words[shared]?.toLowerCase() === first[shared].toLowerCase())) shared++;
  return first.slice(0, shared).join('_') || 'combined';
}

const isCombined = ({ comment }: CatalogTable) => comment === COMBINED_COMMENT;

/**
 * Tables among those imported just now that belong together, or that belong to one from before.
 * A combined table is always one to add to, also right after it was made.
 */
export async function findCombination(importedNames: readonly string[], tables: readonly CatalogTable[]): Promise<Combination | null> {
  const regular = tables.filter(({ kind }) => kind === 'table');
  const isNew = (table: CatalogTable) => importedNames.includes(table.name) && !isCombined(table);
  const imported = regular.filter(isNew).sort((a, b) => b.columns.length - a.columns.length);
  const earlier = regular.filter((table) => !isNew(table) && (isCombined(table) || table.comment?.startsWith(IMPORT_COMMENT)))
    .sort((a, b) => Number(isCombined(b)) - Number(isCombined(a)));

  for (const widest of imported) {
    const alike = [...imported, ...earlier].filter((table) => haveSameColumns(table, widest));
    if (alike.length < 2) continue;
    const mismatches = new Set(alike.flatMap((a) => alike.flatMap((b) => findMismatches(a, b))));
    const empty = await findEmptyColumns(alike, mismatches);
    const fits = (a: CatalogTable, b: CatalogTable) =>
      findMismatches(a, b).every((name) => empty.get(a.name)?.has(name) || empty.get(b.name)?.has(name));

    const target = earlier.find((table) => alike.includes(table) && fits(table, widest)) ?? null;
    // In the order of the catalog, which is that of their names
    const parts = tables.filter((table) => imported.includes(table) && alike.includes(table) && fits(table, widest) && (!target || fits(table, target)));
    if (parts.length + (target ? 1 : 0) > 1) return { parts, target, name: target?.name ?? commonName(parts.map(({ name }) => name)), empty };
  }
  return null;
}

/** The statements that combine tables under `name`, in one transaction. Rows of a file that was added before are replaced. */
export function combineSql({ parts, target, empty }: Combination, name: string): string[] {
  const select = (table: CatalogTable) => {
    const hasSource = table.columns.some((column) => column.name === SOURCE_COLUMN);
    // Without a type of their own, empty columns take that of the other tables
    const untyped = table.columns.filter((column) => empty.get(table.name)?.has(column.name.toLowerCase())).map((column) => `NULL AS ${quoteIdent(column.name)}`);
    const all = `*${untyped.length > 0 ? ` REPLACE (${untyped.join(', ')})` : ''}`;
    return `SELECT ${all}${hasSource ? '' : `, ${quoteLiteral(originOf(table))} AS ${SOURCE_COLUMN}`} FROM ${quoteIdent(table.name)}`;
  };
  const added = parts.map(originOf).map(quoteLiteral).join(', ');
  const kept = target ? [`SELECT * FROM (${select(target)}) WHERE ${SOURCE_COLUMN} IS NULL OR ${SOURCE_COLUMN} NOT IN (${added})`] : [];
  // Creating the table anew lets DuckDB find types that hold the values of all parts
  return [
    'BEGIN',
    `CREATE ${target ? 'OR REPLACE ' : ''}TABLE ${quoteIdent(name)} AS
SELECT * EXCLUDE (${SOURCE_COLUMN}), ${SOURCE_COLUMN} FROM (
${[...kept, ...parts.map(select)].join('\nUNION ALL BY NAME\n')}
)`,
    `COMMENT ON TABLE ${quoteIdent(name)} IS ${quoteLiteral(COMBINED_COMMENT)}`,
    ...parts.map((table) => `DROP TABLE ${quoteIdent(table.name)}`),
    'COMMIT',
  ];
}

export async function combineTables(combination: Combination, name: string): Promise<void> {
  await executeScript(combineSql(combination, name));
}

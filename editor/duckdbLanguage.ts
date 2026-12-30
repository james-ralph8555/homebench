import { ifNotIn, type Completion, type CompletionSource } from '@codemirror/autocomplete';
import { keywordCompletionSource, PostgreSQL, schemaCompletionSource, SQLDialect } from '@codemirror/lang-sql';
import type { Extension } from '@codemirror/state';
import type { CatalogTable, SqlFunction } from '@/lib/schemaCatalog';
import { formatIdent, quoteIdent, statementAt } from '@/lib/sqlText';

/** PostgreSQL lexing with DuckDB's keywords and types. */
const DuckDBDialect = SQLDialect.define({
  ...PostgreSQL.spec,
  caseInsensitiveIdentifiers: true,
  keywords:
    'add all alter always analyze and anti any as asc asof at attach begin between both by call cascade case cast check ' +
    'checkpoint collate column columns comment commit conflict constraint copy create cross cube current current_date ' +
    'current_time current_timestamp database default delete desc describe detach distinct do drop else end escape except ' +
    'exclude exists explain export false fetch filter first following for foreign format from full function generated glob ' +
    'group grouping having if ignore ilike import in index inner insert install intersect into is isnull join key lambda ' +
    'last lateral left like limit load macro materialized merge natural next no not nothing notnull null nulls of offset on ' +
    'only or order ordinality outer over partition percent pivot positional pragma preceding primary qualify range recursive ' +
    'references rename repeatable replace reset respect restrict returning right rollback rollup row rows sample schema ' +
    'select semi sequence set sets show similar some summarize table tablesample temp temporary then ties to transaction ' +
    'true truncate try_cast type unbounded union unique unnest unpivot update use using vacuum values view when where ' +
    'window with within without',
  types:
    'array bigint bit blob bool boolean char date datetime decimal double enum float float4 float8 hugeint int int2 int4 ' +
    'int8 integer interval json list map numeric real smallint string struct text time timestamp timestamp_ms timestamp_ns ' +
    'timestamp_s timestamptz tinyint ubigint uhugeint uinteger usmallint utinyint uuid varchar',
});

const NOT_CODE = ['QuotedIdentifier', 'String', 'LineComment', 'BlockComment', '.'];
const EXPECTS_TABLE = /\b(?:from|join|into|update|table|describe|summarize|pivot|unpivot)\s+$/i;

function nameCompletion(label: string, options: Partial<Completion>): Completion {
  return { label, apply: formatIdent(label), ...options };
}

function functionCompletion({ name, kind, parameters, description }: SqlFunction): Completion {
  return {
    label: name,
    type: 'function',
    detail: `(${parameters})`,
    info: description ?? undefined,
    // Rank below columns and tables with an equally good match
    boost: kind === 'aggregate' ? -1 : -2,
    apply: (view, _completion, from, to) => {
      const hasParenthesis = view.state.sliceDoc(to, to + 1) === '(';
      const insert = hasParenthesis ? name : `${name}()`;
      // Leave the cursor between the parentheses
      view.dispatch({ changes: { from, to, insert }, selection: { anchor: from + name.length + 1 }, userEvent: 'input.complete' });
    },
  };
}

/** Columns of `tables`, one entry per name even when several tables share it. */
function columnCompletions(tables: readonly CatalogTable[]): Completion[] {
  const byName = new Map<string, { type: string; tables: string[] }>();
  for (const table of tables) {
    for (const column of table.columns) {
      const entry = byName.get(column.name);
      if (entry) entry.tables.push(table.name);
      else byName.set(column.name, { type: column.type, tables: [table.name] });
    }
  }
  return [...byName].map(([name, column]) =>
    nameCompletion(name, { type: 'property', detail: `${column.type} · ${column.tables.join(', ')}`, boost: 2 })
  );
}

/**
 * Unqualified columns and functions. Columns come from the tables the current
 * statement mentions, or from every table while it mentions none (people type
 * the select list before FROM).
 */
function expressionSource(tables: readonly CatalogTable[], functions: readonly SqlFunction[]): CompletionSource {
  const isTableFunction = ({ kind }: SqlFunction) => kind === 'table' || kind === 'table_macro';
  const tableFunctions = functions.filter(isTableFunction).map(functionCompletion);
  const scalarFunctions = functions.filter((fn) => !isTableFunction(fn)).map(functionCompletion);

  return (context) => {
    const word = context.matchBefore(/[\p{L}_][\p{L}\p{N}_]*/u);
    if (!word && !context.explicit) return null;
    const from = word?.from ?? context.pos;
    const validFor = /^[\p{L}\p{N}_]*$/u;
    if (EXPECTS_TABLE.test(context.state.sliceDoc(Math.max(0, from - 40), from))) {
      return { from, options: tableFunctions, validFor };
    }

    const statement = statementAt(context.state.doc.toString(), context.pos)?.text.toLowerCase() ?? '';
    const names = new Set(statement.match(/"(?:[^"]|"")+"|[\p{L}_][\p{L}\p{N}_$]*/gu));
    const mentioned = tables.filter(({ name }) => names.has(name.toLowerCase()) || names.has(quoteIdent(name).toLowerCase()));
    const columns = columnCompletions(mentioned.length > 0 ? mentioned : tables);
    return { from, options: [...columns, ...scalarFunctions], validFor };
  };
}

/** SQL highlighting and completion for the given schema. */
export function duckdbLanguage(tables: readonly CatalogTable[], functions: readonly SqlFunction[]): Extension {
  const schema = Object.fromEntries(tables.map((table) => [table.name, {
    self: nameCompletion(table.name, { type: 'type', detail: table.kind, boost: 1 }),
    children: table.columns.map((column) => nameCompletion(column.name, { type: 'property', detail: column.type })),
  }]));
  const complete = (autocomplete: CompletionSource) => DuckDBDialect.language.data.of({ autocomplete });
  return [
    DuckDBDialect.extension,
    complete(schemaCompletionSource({ dialect: DuckDBDialect, schema: { main: schema }, defaultSchema: 'main' })),
    complete(keywordCompletionSource(DuckDBDialect, true)),
    complete(ifNotIn(NOT_CODE, expressionSource(tables, functions))),
  ];
}

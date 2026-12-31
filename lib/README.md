# Engine & Storage

Core browser engine, persistence, and utilities for HomeBench. These modules integrate DuckDB‑WASM, OPFS persistence, and IndexedDB metadata. For multi‑tab coordination, transport, and query streaming, see `lib/multitab/README.md`.

## Canonical Tracker

Modernization status is tracked in `docs/IMPLEMENTATION_PLAN.md`. Update the matching feature row (`Hxx`/`Lxx`) and commit SHA whenever implementation work lands.

## Module Map

- `duckdbManager.ts`: Boots multi‑tab, initializes DuckDB‑WASM (worker + bundle selection), opens OPFS DB, exposes unified query/streaming APIs, lifecycle helpers, and status.
- `duckdbConfig.ts`: Version, builds and paths of the engine, and which one a browser gets. `duckdbExtensions.json` lists the extensions the app brings along, also for `scripts/copy-duckdb.js`.
- `duckdb.worker.ts`: DuckDB's worker script with a repaired write‑ahead log. DuckDB‑WASM never deletes the log in OPFS, so old changes would be applied again when the database is opened. Covered by `duckdbWorker.test.ts`, which runs the real script on an in‑memory file system.
- `durableOperations.ts`: Multi‑tab aware read, script and write helpers with UI callbacks; performs pre‑write connection health checks, attempts automatic recovery for write‑mode corruption, `CHECKPOINT`s after writes, retries transient lock errors, and emits recovery notices.
- `scriptRunner.ts`: Runs the statements of a script on one connection, streaming reads up to `RESULT_ROW_LIMIT` and stopping when aborted.
- `sqlText.ts`: Splits scripts into statements, tells reads from writes, quotes names and values, and finds the position of a DuckDB error in the SQL.
- `arrowValues.ts`: Reads Arrow values the way DuckDB prints them, and writes them as CSV/TSV. `toIpc` serializes results for other tabs; Arrow's own `tableToIPC` cuts off intervals.
- `schemaCatalog.ts`: Tables, views, columns, row counts and functions of the open database.
- `dataChanges.ts`: Tells other tabs that the data changed. `durableOperations.ts` announces every write, and `hooks/useSchemaCatalog.ts` reloads the catalog, which makes charts read their data again.
- `opfsUtils.ts`: OPFS helpers (file size, download DB, wipe/list OPFS) and constants (`DB_FILE_NAME`, `DB_VFS_PATH`).
- `backup.ts`: Downloads the database with saved queries, charts and query tabs in the schema `homebench_backup`, and restores them when such a file is imported.
- `persistentStorage.ts`: Asks the browser to keep the data when the disk is full.
- `deleteData.ts`: Drops tables and gives their space back, or deletes everything in all windows.
- `otherServers.ts`: The setting that blocks all servers but the own one. A script at the start of the page adds a content security policy, and starts workers from blobs, because browsers apply the policy of a page to no others. Tested with a real second server in `test/browser/other-servers.spec.ts`.
- `windows.ts`: Reloads all windows together.
- `exportUtils.ts`: Saves the full result of a query as CSV, Excel, Parquet or JSON via `COPY (...) TO`, from any tab.
- `saveFile.ts`: Hands a file to the browser's downloads.
- `chartQuery.ts`: What each chart type needs, suggestions for a set of columns, and the SQL behind a chart. No imports from the engine, so it is easy to test.
- `chartData.ts`: Profiles the columns of a chart source and loads saved charts. Shares results until the data changes.
- `plotlyTransform.ts`: Turns the result of a chart query into a Plotly figure.
- `plotly.ts`: Loads Plotly on first use, and tells whether the browser can draw with WebGL.
- `chartExportUtils.ts`: Export charts as PNG/SVG/HTML, the charted data as CSV/JSON, and a dashboard as one HTML page.
- `dashboardStore.ts`: The charts of the dashboard, their order and the filters (Dexie/IndexedDB).
- `dashboardFilters.ts`: What the filters of the dashboard mean: the SQL that narrows down a source, the rows behind a mark of a chart, and their wording.
- `dataImport.ts`: Imports files, URLs, pasted text, sample data and DuckDB databases; picks table names.
- `importPlan.ts`: Decides how to read a file: the `SELECT` that returns its rows with the types its values have, beyond what DuckDB detects.
- `dataFormats.ts`: File formats by extension and the DuckDB function that reads each.
- `excelFile.ts`: Finds the sheets of a workbook, where their tables start, and which columns hold dates.
- `numberFormats.ts`: Recognizes text columns with numbers written for people, and the SQL that reads them.
- `columnConversion.ts`: Converts a column to another type, reading numbers and dates the way they are written, and counts what does not fit.
- `columnTypes.ts`: The column types to choose from.
- `combineTables.ts`: Finds imported tables with the same columns, and puts them into one.
- `editTable.ts`: Renames and converts tables and columns in one transaction, and takes the charts of the table along.
- `columnOverview.ts`: What the columns of a result contain, counted by DuckDB over all rows.
- `queryStore.ts`: The IndexedDB database (Dexie) with saved queries, history, preferences and saved charts.
- `editorStore.ts`: The query tabs of each browser window. A window holds a Web Lock on its id; the next one to start takes over the tabs of windows that are gone.
- `search.ts`: Ranks names by the words someone types.
- `toast.ts`, `confirm.ts`: Raise notifications and questions, which `components/Toaster.tsx` and `components/ConfirmDialog.tsx` render.
- `multiTabQuery.ts`: Convenience wrappers for read/stream; legacy write helper is deprecated.
- `multitab/*`: Leader election and transport. See `multitab/README.md`.
- `utils.ts`: `cn()` Tailwind class combiner, error messages, and wording of durations, sizes and row counts.

## Quickstart

- Read query (Arrow result):
  - `import { executeReadQuery } from '@/lib/durableOperations'`
  - `const table = await executeReadQuery('SELECT * FROM my_table LIMIT 100')`

- Script with one result per statement:
  - `import { executeScript } from '@/lib/durableOperations'`
  - `await executeScript(splitStatements(sql).map(({ text }) => text), { signal, onResult })`
  - Rejects with the first failing statement's error, or `QueryCancelledError` once `signal` aborts. Changes made before that are saved.

- Streaming read (Arrow or JSON):
  - `import { executeStreamingReadQuery } from '@/lib/durableOperations'`
  - Provide `onArrowChunk(buf)` or `onJsonChunk(rows)`; optional `chunkRows`.

- Durable write with UI feedback and retries:
  - `import { executeDurableWrite, registerWriteCallbacks } from '@/lib/durableOperations'`
  - Register callbacks once: `registerWriteCallbacks({ onSavingChange, onRecoveryNotification, onCommitSuccess })`
  - `await executeDurableWrite('CREATE TABLE t AS SELECT ...')`

- Import a file:
  - `import { importFile } from '@/lib/dataImport'`
  - `const [{ name, rowCount, notes, warnings }] = await importFile(file)`. A workbook or database gives several tables. `notes` say what was read differently from how it was written, `warnings` what was lost.
  - Options say how to read the file (`read`), which columns to keep under which names and types (`columns`), and the name of the table.
  - To read a file without importing it, use `withDataFile(file, async (registeredName) => ...)`. DuckDB‑WASM matches registered names by prefix, so reading `a.csv` would also bring in a registered `a.csv.gz`. `withDataFile` gives each file a unique name and releases it afterwards.

- Supported file types for imports: `csv`, `tsv`, `txt`, `parquet`, `json`, `jsonl`, `ndjson`, `xlsx`, `duckdb`, `db`, and gzipped text files such as `csv.gz` (`dataFormats.ts`).

- OPFS utilities:
  - `getDatabaseFileSize()`; `listOpfsFiles()`; `downloadDatabase()`, which only has the tables (prefer `downloadBackup()` from `backup.ts`); `wipeOpfsData()`

Tip: Prefer the `durableOperations` API from UI components. `DuckDBManager` handles multi‑tab boot and role detection automatically.

## Excel Import/Export

- Import: DuckDB's `read_xlsx` reads the cells, one table per sheet. It takes the width of a sheet from its first row and the type of a column from its first value, so ordinary workbooks lose columns or fail. `excelFile.ts` therefore reads the structure of the workbook itself and passes on the range. All cells are read as text and converted when every value of the column fits.
- Sheets named like `P&L` get a plain name in a copy of the file, because `read_xlsx` does not find names with characters that XML escapes.
- Export: `COPY ... TO (FORMAT xlsx)`. DuckDB puts a stray byte in front of the file, which strict readers take for damage; `exportUtils.ts` removes it.

## Reading Numbers

DuckDB can be told about separators, but then reads `12.5` as 125 if dots are said to group thousands. `importPlan.ts` leaves such columns as text at first, and `numberFormats.ts` converts one only after checking every value: all have to fit one notation. Columns that could be meant either way follow the other columns of the file.

## Storage and Indexes

- OPFS holds the persistent DuckDB database file (`opfs://homebench.db`).
- IndexedDB stores saved queries, query tabs, history and the dashboard's charts and filters (Dexie). Backups have all of them but the history and the filters.
- DuckDB frees the space of a dropped table at the next checkpoint, but only the checkpoint after another change makes the file smaller. `deleteData.ts` makes such a change.

## Upgrading DuckDB

- npm's `latest` tag of `@duckdb/duckdb-wasm` points to a development build, so take a stable version. Builds from 1.33.1-dev34 to dev57, the `latest` of December 2026, keep the saved database in memory without saying so: everything looks fine until the next reload ([#2192](https://github.com/duckdb/duckdb-wasm/issues/2192)). Later ones damage files of more than 1 MB when they are moved ([#2248](https://github.com/duckdb/duckdb-wasm/issues/2248)).
- A stable version for DuckDB 2.0 is requested in [#2334](https://github.com/duckdb/duckdb-wasm/issues/2334). Its builds have other names, which `duckdbConfig.ts` and `scripts/copy-duckdb.js` have to follow.
- `node scripts/copy-duckdb.js --trust` copies the new engine, downloads the matching extensions, and lists their checksums in `scripts/duckdb-extensions.sha256`. Builds fail if one differs, so that the same commit always gives the same site.
- `npm test` runs on the new engine, among others `duckdbWorker.test.ts` for the log that this app repairs. `npm run test:browser` opens a backup made with DuckDB 1.3.2, and one of its own after a reload.
- Newer versions of DuckDB read the files of older ones, but not always the other way round. It matters because windows opened before a deploy still run the old version, and take over the database when the new ones are closed. From 1.3.2 to 1.4.3 both directions work, also for databases that 1.4.3 created.

## Times and Time Zones

`loadTimeZones` in `duckdbManager.ts` sets the time zone to UTC when the database is opened. By itself, DuckDB‑WASM guesses a zone from the current offset of the browser, such as `Etc/GMT+5`, which is an hour off for half of the year. Charts, results and `now()` therefore all use UTC.

## Key Data Flows

Upload path

```mermaid
sequenceDiagram
  participant U as User
  participant UI as useDataImport
  participant I as dataImport
  participant DB as DuckDB-WASM
  U->>UI: Select/Drop/Paste file or enter URL
  opt URL
    UI->>I: downloadFile(address)
  end
  UI->>I: importFile(file, source, options)
  I->>DB: registerFileHandle(unique name, file, BROWSER_FILEREADER)
  I->>DB: planImport: which types do the values have?
  I->>DB: names and comments of the existing tables
  I->>DB: CREATE [OR REPLACE] TABLE name AS SELECT ... FROM read_*('unique name')
  DB-->>I: row count
  I->>DB: COMMENT ON TABLE name IS 'Imported from source'
  I->>DB: dropFile(unique name)
  I-->>UI: imported tables
```

Query path (via DurableOps)

```mermaid
sequenceDiagram
  participant UI as useQueryRunner
  participant Ops as DurableOps
  participant DB as DuckDB-WASM
  UI->>Ops: executeScript(statements, { signal, onResult })
  loop each statement, on one connection
    Ops->>DB: send(sql)
    DB-->>Ops: Arrow batches, up to the row limit
    Ops-->>UI: onResult(table, duration, truncated)
  end
  opt the script writes
    Ops->>DB: CHECKPOINT
  end
```

Persistence path (auto-save with UI feedback)

```mermaid
sequenceDiagram
  participant UI as SQLEditor/FileUploader
  participant Ops as DurableOps
  participant DB as DuckDB-WASM
  participant OPFS as OPFS homebench.db
  participant Runtime as Runtime

  UI->>Ops: executeDurableWrite(sql, [], {description})
  Note over UI: Shows saving indicator
  Ops->>Ops: validate connection health
  alt write-mode corrupted
    Ops->>Ops: attempt connection recovery
  end
  Ops->>DB: query(sql)
  Ops->>DB: CHECKPOINT
  DB-->>OPFS: persist changes (with native WAL)
  Ops-->>UI: success/error + hide saving indicator
  Note over UI: Shows success toast or retry on failure

  Runtime->>DB: flushFiles() periodically, on hide/unload
  DB-->>OPFS: persist changes
  Note over Runtime,OPFS: Background durability

  UI->>UI: app mount
  UI->>Ops: checkDatabaseRecovery()
  Ops->>DB: inspect main tables for recovery
  alt tables exist
    Ops-->>UI: "Session restored with N tables" toast
    UI-->>UI: refresh schema
  end
  Note over Ops,DB: DuckDB handles crash recovery via native WAL
```

## Multi‑Tab

See `lib/multitab/README.md` for roles (leader/client), transport, streaming, and failover behavior. Note: transport hardening and protocol rework are tracked in `docs/IMPLEMENTATION_PLAN.md` (`H03`).

## Implementation Status

- Privacy‑by‑design: Implemented. All work is in‑browser; no server calls in app code.
- DuckDB‑WASM: Implemented. Web Worker bundle selected at runtime and instantiated.
- Rich data support: Implemented for CSV/Parquet/JSON/XLSX via `read_*` helpers (including `read_xlsx`), and for DuckDB databases via `ATTACH`.
- Export formats: Implemented for CSV/Excel/Parquet/JSON using `COPY (...) TO` and browser download.
- Schema Explorer: Implemented. Reloads after every change in any tab, and when the tab becomes visible again.
- Results virtualization: Implemented (AG Grid).
- Performance monitoring: Duration per statement; `MemoryUsageBar` UI.
- Session persistence: Implemented. Full DB saved/loaded via OPFS, with a backup of everything as one file.
- Zero‑copy ingestion: Not implemented. Uploads are copied into DuckDB tables via `CREATE OR REPLACE TABLE ... AS SELECT * FROM read_*('file')`.
- Automatic session save: Implemented. Writes trigger CHECKPOINT + flush; periodic/background flush on hide/unload.
- Write durability & reliability: Implemented. Writes perform health checks, avoid explicit transactions (to sidestep write‑mode issues), `CHECKPOINT` after changes, and use retry/backoff with automatic recovery; real-time UI feedback; crash recovery via DuckDB's native WAL.
- Recovery notifications: Implemented. Users are notified when the database had to be opened without its log, and when the saved database could not be opened, so that the tab works in memory.

## Performance Features

- Streaming: Reads stop after `RESULT_ROW_LIMIT` rows instead of materializing the whole result.
- Chart queries: Grouping, ranking and sampling happen in DuckDB, so a chart fetches only what it draws.
- Memory management: Real‑time memory monitoring.
- Virtualization: Row/column virtualization for large result sets.
- Metrics: Query execution time and memory usage tracking.

## API Reference (Selected)

- `durableOperations`
  - `registerWriteCallbacks({ onSavingChange, onRecoveryNotification, onCommitSuccess })`: Wire UI spinners/toasts and receive a timestamp after successful commits.
  - `executeReadQuery(sql, params?)`: Runs read via multi‑tab path, returns Arrow Table.
  - `executeScript(statements, { signal?, onResult? })`: Runs statements in order on one connection; health check and checkpoint if any of them writes.
  - `executeTemporaryScript(statements, { signal, onResult })`: For scripts that read, and at most create temporary tables to work with.
  - `executeStreamingReadQuery(sql, params?, { format='arrow', chunkRows?, onArrowChunk?, onJsonChunk? })`: Streams results.
  - `executeDurableWrite(sql, params?, { description?, retryAttempts? })`: Health check + recovery + checkpoint + retries.
  - `checkDatabaseRecovery()`: Notifies if an OPFS session was restored.
  - `checkConnectionHealth()`: Returns `{ canRead, canWrite, error? }`.

- `duckdbManager`
  - `DuckDBManager.getInstance()`: Singleton orchestrator.
  - `getDatabaseState() | getDatabase()`: Direct DB only when leader.
  - `executeQuery(sql, args?, mode?)`: Unified read/write; clients proxy to leader.
  - `executeStreamingQuery({ sql, args?, fmt?, chunkRows?, onArrowChunk?, onJsonChunk? })`.
  - `registerFile(name, file)` / `readFile(name)` / `dropFile(name)`: Make a file readable to queries, get one that a query wrote, and release either. Prefer `withDataFile` for reading.
  - `getMultiTabStatus()`: Role, connections, liveness, and stats.
  - `requestLeadership()`: Take Control from the tab that owns the database; resolves once this tab's database is open.
  - `reset()`: Cleanup multi‑tab and close DB (used by OPFS wipe).

- `backup` / `opfsUtils`
  - `downloadBackup()`, `downloadDatabase()`, `getDatabaseFileSize()`, `listOpfsFiles()`: Work in every tab.
  - `restoreWorkspace(workspace, tableNames)`: Adds the queries and charts of a backup that are missing. `importFile` calls it.

- `deleteData`
  - `dropTable(table)`, `dropAllTables()`: Work in every tab.
  - `deleteEverything()`: Takes the database over if necessary, deletes all data and settings, and reloads all windows.

- `editTable` / `columnConversion`
  - `editTable(table, { newName, columns })`: Applies all changes or none.
  - `convertColumn(from, column, newType)`: `{ sql, lost, example, rounded }`. `describeLoss` puts it into words.

- `exportUtils`
  - `exportQueryAsFile(sql, fileName, 'CSV'|'XLSX'|'PARQUET'|'JSON')`: Statements that only read, including `SUMMARIZE` and `DESCRIBE`.
  - `suggestFileName(query, format)`.

- `chartData` / `chartQuery` / `plotlyTransform` / `chartExportUtils`
  - `profileSource(source, tables)`: Row count and columns of `{ kind: 'table', name }` or `{ kind: 'query', sql }`. `tables` come from the catalog.
  - `loadChart(source, config, tables, maxPoints, filters?)`: The rows of a saved chart that pass the filters, and which filters do not apply to it. Rejects with a readable reason when its table or a column is gone.
  - `suggestCharts(columns)`, `suggestDashboard(columns)`, `withChartType(config, type, columns)`, `findMissingField(config, columns)`.
  - `buildChartQuery(source, config, columns, maxPoints)`: SQL that returns one row per mark.
  - `buildFigure({ table, config, columns, theme, useWebGL })`: `{ data, layout, notes, number?, choicesAt? }`. `cardFigure(figure)` fits it into a card, and `markChosen(figure, choices)` fades the rest. `choicesAt(trace, point)` tells which rows a mark stands for.
  - `exportChart(chart, 'png'|'svg'|'html'|'csv'|'json')`, `exportDashboard(cards, theme, filters?)`.

- `dashboardFilters`
  - A filter is `{ column, condition, chartId? }`. The condition is a list of values, or a range of numbers, dates or time buckets, or the last days or months. `chartId` is the chart it was chosen in.
  - `filterSource(source, columns, filters)`: The source with only the rows that pass. Matches columns by name, or for dates by being the only one.
  - `resolveLatest(filters, sources)`: Turns “last 30 days” into dates, counted back from the newest date in any of the sources.
  - `chooseMark(filters, chartId, choices, isAdding)`, `setFilter(filters, target, condition)`: The filters after a click in a chart or a change in the filter bar.

- `dashboardStore`
  - `watchCharts(onChange, onError)`: The charts in order, now and after every change in any tab.
  - `addCharts(charts)`, `updateChart(id, changes)`, `moveChart(id, targetId)`, `removeChart(id)`, `restoreChart(chart)`.
  - `readFilters()`, `changeFilters(change)`: The filters. Changes made at the same time in several windows all count.
  - `renameInCharts(rename)`, `followRename(chart, rename)`: Let the saved charts and filters, or a chart that is not saved, follow a table or columns with new names.

## Notes & Caveats

- All data and coordination remain entirely in‑browser; nothing is uploaded. The network is used only on request: `downloadFile` fetches an address the user entered, and DuckDB loads the extensions for JSON, Parquet and Excel from the app's own site when a query needs them. SQL can reach other servers as well, for example by reading a URL or with `INSTALL`, unless `otherServers.ts` blocks them.
- Leader election uses Web Locks; control/data plane currently use `BroadcastChannel` with a simulated `MessagePort` (see multitab docs). Arrow IPC is preferred; JSON fallback is automatic on serialization failure. Write queries are serialized on the leader.

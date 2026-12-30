# Engine & Storage

Core browser engine, persistence, and utilities for HomeBench. These modules integrate DuckDB‑WASM, OPFS persistence, and IndexedDB metadata. For multi‑tab coordination, transport, and query streaming, see `lib/multitab/README.md`.

## Canonical Tracker

Modernization status is tracked in `docs/IMPLEMENTATION_PLAN.md`. Update the matching feature row (`Hxx`/`Lxx`) and commit SHA whenever implementation work lands.

## Module Map

- `duckdbManager.ts`: Boots multi‑tab, initializes DuckDB‑WASM (worker + bundle selection), opens OPFS DB, exposes unified query/streaming APIs, lifecycle helpers, and status.
- `duckdb.worker.ts`: DuckDB's worker script with a repaired write‑ahead log. DuckDB‑WASM never deletes the log in OPFS, so old changes would be applied again when the database is opened. Covered by `duckdbWorker.test.ts`, which runs the real script on an in‑memory file system.
- `durableOperations.ts`: Multi‑tab aware read, script and write helpers with UI callbacks; performs pre‑write connection health checks, attempts automatic recovery for write‑mode corruption, `CHECKPOINT`s after writes, retries transient lock errors, and emits recovery notices.
- `scriptRunner.ts`: Runs the statements of a script on one connection, streaming reads up to `RESULT_ROW_LIMIT` and stopping when aborted.
- `sqlText.ts`: Splits scripts into statements, tells reads from writes, quotes names and values, and finds the position of a DuckDB error in the SQL.
- `arrowValues.ts`: Reads Arrow values the way DuckDB prints them, and writes them as CSV/TSV. `toIpc` serializes results for other tabs; Arrow's own `tableToIPC` cuts off intervals.
- `schemaCatalog.ts`: Tables, views, columns, row counts and functions of the open database.
- `dataChanges.ts`: Tells other tabs that the data changed. `durableOperations.ts` announces every write, and `hooks/useSchemaCatalog.ts` reloads the catalog, which makes charts read their data again.
- `explain.ts`: Runs EXPLAIN/EXPLAIN ANALYZE and extracts the plan text.
- `opfsUtils.ts`: OPFS helpers (file size, download DB, wipe/list OPFS) and constants (`DB_FILE_NAME`, `DB_VFS_PATH`).
- `persistence.ts`: Session save/load/exists/delete helpers (checkpoint + flush semantics).
- `exportUtils.ts`: Saves the full result of a query as CSV, Parquet or JSON via `COPY (...) TO`, from any tab.
- `saveFile.ts`: Hands a file to the browser's downloads.
- `chartQuery.ts`: What each chart type needs, suggestions for a set of columns, and the SQL behind a chart. No imports from the engine, so it is easy to test.
- `chartData.ts`: Profiles the columns of a chart source and loads saved charts. Shares results until the data changes.
- `plotlyTransform.ts`: Turns the result of a chart query into a Plotly figure.
- `plotly.ts`: Loads Plotly on first use.
- `chartExportUtils.ts`: Export charts as PNG/SVG/HTML, the charted data as CSV/JSON, and a dashboard as one HTML page.
- `dashboardStore.ts`: The charts of the dashboard and their order (Dexie/IndexedDB).
- `dataImport.ts`: Imports files, URLs, pasted text, sample data and DuckDB databases; picks table names.
- `dataFormats.ts`: File formats by extension and the DuckDB function that reads each.
- `schemaDetection.ts`: Column types and sample rows of a file before it is imported.
- `queryStore.ts`: The IndexedDB database (Dexie) with saved queries, history, preferences and saved charts.
- `performanceUtils.ts`: Page sizes for the results grid, memory formatting, and query heuristics.
- `toast.ts`: Raises notifications, which `components/Toaster.tsx` renders.
- `multiTabQuery.ts`: Convenience wrappers for read/stream; legacy write helper is deprecated.
- `multitab/*`: Leader election and transport. See `multitab/README.md`.
- `utils.ts`: `cn()` Tailwind class combiner, error messages, and wording of durations and row counts.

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
  - `const [{ name, rowCount }] = await importFile(file)`
  - To read a file without importing it, use `withDataFile(file, async (registeredName) => ...)`. DuckDB‑WASM matches registered names by prefix, so reading `a.csv` would also bring in a registered `a.csv.gz`. `withDataFile` gives each file a unique name and releases it afterwards.

- Supported file types for imports: `csv`, `tsv`, `txt`, `parquet`, `json`, `jsonl`, `ndjson`, `xlsx`, `duckdb`, `db`, and gzipped text files such as `csv.gz` (`dataFormats.ts`).

- OPFS utilities:
  - `downloadSavedSessionAsDuckDB()`; `getDatabaseFileSize()`; `listOpfsFiles()`; `wipeOpfsData()`

Tip: Prefer the `durableOperations` API from UI components. `DuckDBManager` handles multi‑tab boot and role detection automatically.

## Excel Import/Export

- Import: Uses DuckDB's native `read_xlsx('<file>', header=true)` for `.xlsx` files, also in the review of column types.
- Export: Excel export is planned for future implementation. Currently supports CSV/Parquet/JSON formats.

## Storage and Indexes

- OPFS holds the persistent DuckDB database file (`opfs://homebench.db`).
- IndexedDB stores saved queries, query tabs, history and the dashboard's charts (Dexie).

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
  UI->>I: importFile(file, source)
  I->>DB: registerFileHandle(unique name, file, BROWSER_FILEREADER)
  I->>DB: names and comments of the existing tables
  I->>DB: CREATE [OR REPLACE] TABLE name AS SELECT * FROM read_*('unique name')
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
- Export formats: Implemented for CSV/Parquet/JSON using `COPY (...) TO` and browser download.
- Schema Explorer: Implemented. Reloads after every change in any tab, and when the tab becomes visible again.
- Results virtualization/pagination: Implemented (AG Grid heuristics).
- Performance monitoring: Duration per statement; `MemoryUsageBar` UI.
- Session persistence: Implemented. Full DB saved/loaded via OPFS.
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
  - `executeScript(statements, { signal, onResult })`: Runs statements in order on one connection; health check and checkpoint if any of them writes.
  - `executeStreamingReadQuery(sql, params?, { format='arrow', chunkRows?, onArrowChunk?, onJsonChunk? })`: Streams results.
  - `executeDurableWrite(sql, params?, { description?, retryAttempts? })`: Health check + recovery + checkpoint + retries.
  - `checkDatabaseRecovery()`: Notifies if an OPFS session was restored.
  - `checkConnectionHealth()`: Returns `{ canRead, canWrite, error? }`.
  - `performConnectionDiagnostics()`: Returns connection health details and environment diagnostics.

- `explain`
  - `getExplain(sql, analyze, signal)`: Returns `{ text, root? }` where `text` is plan text and `root` is a parsed plan tree when JSON explain is available. With `analyze`, the statement is executed once, like a script.

- `duckdbManager`
  - `DuckDBManager.getInstance()`: Singleton orchestrator.
  - `getDatabaseState() | getDatabase()`: Direct DB only when leader.
  - `executeQuery(sql, args?, mode?)`: Unified read/write; clients proxy to leader.
  - `executeStreamingQuery({ sql, args?, fmt?, chunkRows?, onArrowChunk?, onJsonChunk? })`.
  - `registerFile(name, file)` / `readFile(name)` / `dropFile(name)`: Make a file readable to queries, get one that a query wrote, and release either. Prefer `withDataFile` for reading.
  - `getMultiTabStatus()`: Role, connections, liveness, and stats.
  - `requestLeadership()`: Take Control from the tab that owns the database; resolves once this tab's database is open.
  - `reset()`: Cleanup multi‑tab and close DB (used by OPFS wipe).

- `opfsUtils`
  - `downloadSavedSessionAsDuckDB()`, `getDatabaseFileSize()`, `listOpfsFiles()`: Work in every tab.
  - `wipeOpfsData()`.

- `exportUtils`
  - `exportQueryAsFile(sql, fileName, 'CSV'|'PARQUET'|'JSON')`: Statements that only read, including `SUMMARIZE` and `DESCRIBE`.
  - `suggestFileName(query, format)`.

- `chartData` / `chartQuery` / `plotlyTransform` / `chartExportUtils`
  - `profileSource(source, tables)`: Row count and columns of `{ kind: 'table', name }` or `{ kind: 'query', sql }`. `tables` come from the catalog.
  - `loadChart(source, config, tables, maxPoints)`: The rows of a saved chart. Rejects with a readable reason when its table or a column is gone.
  - `suggestCharts(columns)`, `suggestDashboard(columns)`, `withChartType(config, type, columns)`, `findMissingField(config, columns)`.
  - `buildChartQuery(source, config, columns, maxPoints)`: SQL that returns one row per mark.
  - `buildFigure({ table, config, columns, theme, useWebGL })`: `{ data, layout, notes, number? }`. `cardFigure(figure)` fits it into a card.
  - `exportChart(chart, 'png'|'svg'|'html'|'csv'|'json')`, `exportDashboard(cards, theme)`.

- `dashboardStore`
  - `watchCharts(onChange, onError)`: The charts in order, now and after every change in any tab.
  - `addCharts(charts)`, `updateChart(id, changes)`, `moveChart(id, targetId)`, `removeChart(id)`, `restoreChart(chart)`.

## Notes & Caveats

- All data and coordination remain entirely in‑browser; nothing is uploaded. The network is used only on request: `downloadFile` fetches an address the user entered, and DuckDB loads its Excel extension for the first `.xlsx` file.
- Leader election uses Web Locks; control/data plane currently use `BroadcastChannel` with a simulated `MessagePort` (see multitab docs). Arrow IPC is preferred; JSON fallback is automatic on serialization failure. Write queries are serialized on the leader.

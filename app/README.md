# App Architecture (v0.0.1 — pre‑alpha)

> Warning: This is an early pre‑alpha build. Expect breaking changes, instability, and potential data loss. Do not rely on this version for critical work.

HomeBench is a client-only Next.js application (App Router) that runs DuckDB entirely in the browser (WebAssembly + Web Worker). All data and state remain on-device.

- Frontend: Next.js (App Router) + TypeScript + TailwindCSS
- Database: DuckDB‑WASM in a Web Worker (bundle selected at runtime)
- Persistence: OPFS stores the DuckDB database; IndexedDB stores saved queries, query tabs, history and the dashboard with its filters
- Deployment: Static export + CDN; no server required

## Canonical Tracker

Implementation progress is tracked in `docs/IMPLEMENTATION_PLAN.md`.

- Compatibility, runtime hardening and features: `H00` onwards
- Lower-priority cleanup and polish: `L01`-`L07`

## System Diagram

```mermaid
flowchart LR
  A[UI Components\nNext.js + React] -->|queries| O(Operations\nlib/durableOperations)
  O --> M(DuckDBManager)
  M -->|leader| B(DuckDB-WASM\nWeb Worker)
  M -->|client\nproxy| L[Leader Tab]
  L --> B
  B -->|"results (Arrow/JSON)"| O
  O --> A
  A -->|"auto-save/restore"| C[OPFS\nhomebench.db]
  A -->|"saved queries + charts"| D[IndexedDB\nDexie]
  A -->|"file handles"| F[(Browser File APIs)]
  F -->|"register/read*"| B

  classDef store fill:#f6f8fa,stroke:#c9d1d9,color:#24292f
  class C,D store
```

## Non-Functional Requirements

- Privacy-by-design: All processing happens in-browser; no server calls.
- Serverless: Ships as static assets; no backend to deploy or operate.
- Persistence: Session state saved to OPFS; queries saved to IndexedDB.
- Multi‑tab safety: Single‑leader tab owns DuckDB; clients proxy queries via the multi‑tab transport.
- Performance: Virtualized grids, streamed results, and memory usage monitoring.
- Visualization: Charts of tables and query results, aggregated inside DuckDB.

## Browser Support

- Chrome/Edge 86+
- Firefox 111+
- Safari 15.2+

The main flows are tested in current versions of Chromium, Firefox and WebKit with every push. Safari downloads the engine (5 MB) again with every visit, because WebKit does not cache files of its size.

Requires WebAssembly and modern JavaScript features. The modernization roadmap targets Chromium-first behavior with explicit compatibility modes (`full`, `degraded`, `unsupported`) so unsupported capabilities fail predictably with actionable guidance.

## Limitations

- Memory: Constrained by browser WebAssembly limits (~4GB typical upper bound).
- JSON size: DuckDB’s default `maximum_object_size` is 16MB; ingestion raises this to 100MB for `read_json_auto`, but very large objects can still fail.
- Remote data: Requires appropriate CORS headers.
- DB connections: Direct server DB connections are not supported in-browser.
- Threading: Single‑threaded, because DuckDB's build with threads can neither use OPFS nor load extensions.

## WebAssembly + Next.js Config

- Static export: `next.config.js` uses `output: 'export'` and `trailingSlash: true` for CDN‑friendly hosting.
- Optimizations: Package import and chunking optimizations are enabled for UI libs and DuckDB‑WASM.
- WASM loading: DuckDB‑WASM runs in a Web Worker; `selectBundle()` in `lib/duckdbConfig.ts` picks the build that fits the browser. No custom `asyncWebAssembly` flag is required in the current setup.
- Assets: `scripts/copy-duckdb.js` puts the engine and its extensions into `public/duckdb/<version>/` before every build. DuckDB would otherwise load extensions, which it needs for JSON, Parquet, Excel and time zones, from `extensions.duckdb.org`.

## Entry Points

- `app/layout.tsx`: Root layout, fonts, and providers. Adds bottom padding to accommodate the fixed Instrument Panel.
- `app/page.tsx`: Home route hosting the workbench (`<TabbedWorkbench />`).
- `contexts/DuckDBContext.tsx`: Integrates with `DuckDBManager`; only the leader holds a `db` instance. Clients see `db = null` and use manager/ops to query. Exposes multi‑tab status, saving state, and write access.

## Query Orchestration

All querying flows through `lib/durableOperations` and `DuckDBManager`:

```mermaid
sequenceDiagram
  participant UI as SQLEditor/Components
  participant Ops as durableOperations
  participant M as DuckDBManager
  participant MT as Multi-Tab Transport
  participant LD as Leader DuckDB

  UI->>Ops: executeReadQuery / executeScript / executeDurableWrite
  Ops->>M: executeQuery / executeScript / executeStreamingQuery
  alt Leader tab
    M->>LD: connect + query
    LD-->>M: Arrow/JSON
  else Client tab
    M->>MT: send SqlRequest (stream)
    MT->>LD: route to leader
    LD-->>MT: Arrow chunks / JSON batches
    MT-->>M: stream responses
  end
  M-->>Ops: results (per statement for scripts)
  Ops-->>UI: render grid or chart
```

## Multi‑Tab Coordination

- Roles: Single leader tab (owns DuckDB + OPFS); client tabs proxy queries.
- Election: Web Locks API (`homebench:duckdb`) via `lib/multitab/boot.ts`; clients queue for the lock and take over as soon as the leader tab closes or reloads.
- Transport: Queries stream over a simulated `MessagePort` on `BroadcastChannel`.
- Streaming: Arrow IPC chunks (default 2MB) or JSON pages (`defaultChunkRows` = 20k). See `lib/multitab/types.ts`.
- Failover: The promoted tab opens the OPFS database and serves queries; queries in flight to the old leader error with `LeaderCrashError`. "Run queries here" in the status bar hands the database over from a live leader.
- API surface: `DuckDBManager.executeQuery/executeStreamingQuery` and `lib/durableOperations` hide leader/client differences.

See `lib/multitab/README.md` for details.

## Persistence & Recovery

- Database file: OPFS path `opfs://homebench.db` (created by `lib/duckdbManager.initializeDatabase`).
- Durability: Writes validate connection health, attempt automatic recovery for write‑mode corruption when detected, execute the write, and `CHECKPOINT` afterward. Retries/backoff handle transient locks; periodic flush (`flushFiles`) on interval and visibility changes.
- Write‑ahead log: Changes that were not checkpointed yet are applied when the database is opened. If the log contradicts the database file, only the log is deleted and a notice is shown. `lib/duckdb.worker.ts` empties the log after every checkpoint, which DuckDB‑WASM does not do itself.
- UI feedback: `lib/durableOperations.registerWriteCallbacks` drives a global “saving” indicator and commit success timestamps. Recovery messages are logged to the console.
- Recovery: On startup, `checkDatabaseRecovery()` infers restored sessions and notifies the user (e.g., “Session restored with N tables”).
- Eviction: Browsers may delete the data of a site when the disk is full. The app asks them not to as soon as there are tables (`lib/persistentStorage.ts`); the settings show the answer.
- Backup: `lib/backup.ts` adds saved queries, charts and query tabs to the database before downloading it. Importing the file restores them.
- Planned hardening: staged non-destructive recovery with explicit user-confirmed wipe fallback is tracked in `docs/IMPLEMENTATION_PLAN.md` (`H04`).

## Data Import

- Sources: Files, URLs, pasted text, sample data and DuckDB databases, all through `lib/dataImport.ts`. `hooks/useDataImport.ts` queues them, so one source is imported at a time.
- File registration: The leader tab registers file handles with DuckDB (BROWSER_FILEREADER); client tabs hand their `File` to it. A file is registered only while it is read, under a unique name, because DuckDB‑WASM matches registered names by prefix.
- Remote files: Downloaded by the browser with `fetch`, without credentials or referrer, then imported like local ones.
- Ingestion: `CREATE TABLE ... AS SELECT ... FROM read_*('<name>')` with format‑specific readers. `lib/importPlan.ts` chooses the types, and `lib/excelFile.ts` the tables of a workbook. Databases are attached read‑only and their tables and views copied.
- Schema control: An import can be adjusted before or after it ran, as long as the page has the file: how it is read, and the name, type and selection of columns. Values that do not fit a chosen type become NULL, with a warning.
- Several files: Tables with the same columns can be combined. The comment of the result and its column `source_file` allow to replace the rows of a file or to add one later (`lib/combineTables.ts`).
- Limits and guards: 4GB browser WASM memory constraints; JSON reads use `maximum_object_size = 104857600` (100MB) to handle larger objects.
- Provenance: Imported tables carry their source as a comment (`COMMENT ON TABLE`), so importing the same source again replaces its table and nothing else. The query of a URL can contain secrets and is only kept as a fingerprint.
- Queries are stored via Dexie (`lib/queryStore.ts`).

## Visualization

Charts are drawn with Plotly.js from a table or a query. DuckDB does the grouping, so a chart covers every row no matter how large the source is.

```mermaid
flowchart LR
  S["Source\n(table or query)"] -->|profileSource| C[Columns + ranges]
  C -->|suggestCharts| G[ChartConfig]
  G -->|buildChartQuery| Q[SQL]
  Q -->|DuckDB| T[One row per mark]
  T -->|buildFigure| P[Plotly]
```

- **`lib/chartQuery.ts`**: What each chart type needs, suggestions, and the SQL for a configuration.
- **`lib/chartData.ts`**: Column kinds, distinct counts and date ranges of a source, and the rows of saved charts. Results are reused until the catalog's `tables` are a new object, which they are after every change.
- **`lib/plotlyTransform.ts`**: Turns the result into a Plotly figure, with notes about anything left out.
- **`lib/dashboardFilters.ts`**: Narrows down the source of a chart to the rows that pass the filters of the dashboard. Everything after it works as if the source had no other rows, so time steps, limits and samples fit what is left.
- **`components/Visualization.tsx`**: Runs the above and applies settings as they change. Appearance settings do not run a query.
- **`components/Dashboard.tsx`**: Shows the charts saved in `lib/dashboardStore.ts`. A saved chart is its source and `ChartConfig`, never its data, so it always shows the current one. A chart that was clicked is not filtered by what was chosen in it, but marks it.

## Related Docs

- Components: `components/README.md`
- Engine & Storage: `lib/README.md`
- Multi‑tab System: `lib/multitab/README.md`

# HomeBench · v0.0.1 (pre‑alpha)

<table>
  <tr>
    <td width="140" valign="middle">
      <img src="public/logo-original.png" alt="HomeBench logo" width="128" />
    </td>
    <td valign="middle">
      <p>
        A privacy-by-design, analytical SQL workbench that runs entirely in the browser using DuckDB-WASM. No user data (files or queries) is ever transmitted to servers - all processing happens client-side. Import local files, run SQL queries on millions of rows, and leverage multi-tab concurrency with persistent sessions stored in your browser's file system.
      </p>
    </td>
  </tr>
  </table>

> Pre‑alpha notice: Expect breaking changes, instability, and potential data loss. OPFS persistence may fail on some browsers; do not rely on this version for critical data.

## [Try It Online](https://homebench.casa)

## Usage

1. Import data: Drop files anywhere on the page, choose them, paste cells from a spreadsheet, or enter a URL. No data at hand? Load the sample data.
2. Write SQL: Autocomplete knows your tables, columns and DuckDB's functions. Click a name in the schema to insert it.
3. Run it: Queries run locally in your browser (DuckDB‑WASM) and can be stopped at any time
4. View results: Explore in a fast, virtualized grid, or copy the rows into a spreadsheet
5. Visualize: Choose `Chart` above a result, or in a table's menu
6. Export/share: Download results (CSV, Parquet, JSON) and charts (PNG, SVG, interactive HTML)
7. Persist session: Your database is saved to OPFS automatically

New to DuckDB SQL? Start here: https://duckdb.org/docs/stable/sql/introduction

### Importing
- Formats: CSV, TSV, Parquet, JSON (also newline-delimited), Excel (.xlsx) and DuckDB database files. CSV and JSON may be gzipped.
- Every file becomes a table named after it. Importing the same file again replaces its table; a different table with that name is kept and the new one gets a number (`sales_2`).
- A table's comment says where it came from, which is how it is recognized. Point at the table in the schema to read it. Renaming the table keeps the comment, creating the table anew with SQL removes it.
- From a URL, your browser downloads the file directly from that server, without cookies or a referrer. The server has to allow this (CORS). Links to files on GitHub work as they are.
- To change column types before importing, turn on `Review column types before importing files`.

### Keyboard shortcuts

On macOS, use Cmd instead of Ctrl.

| Shortcut | Action |
| --- | --- |
| Ctrl+Enter | Run the selected SQL, or everything |
| Ctrl+Shift+Enter | Run the statement at the cursor |
| Ctrl+S | Save the query |
| Shift+Alt+F | Format the SQL |
| F2, Delete | Rename or close the focused query tab |

A script can contain several statements. They run in order on one connection, so temporary tables and transactions work, and each statement keeps its own result.

### Charts
- Charts aggregate all rows of a table or query inside DuckDB. Charting or exporting a result therefore runs its query again.
- When there are still more points to draw than the chart row limit (Settings), as in a large scatter plot, a random sample is shown. Of many categories or series, the largest are shown. A note below the chart tells when that happens.
- NaN and infinite values are skipped.
- `SQL behind this chart` shows the query, which can be opened in the editor.
- Dates are grouped to fit the chart; time zones are shown in UTC.

### Explain / Profile
- The menu next to `Run` has `Explain statement`, which shows the execution plan (`EXPLAIN`), and `Run and profile statement`, which executes the statement and shows timings (`EXPLAIN ANALYZE`).

## Core Features (Implemented)

- **Privacy by design**: All data stays on your device; nothing is sent to a server
- **High-performance analytics**: Run SQL over millions of rows at interactive speeds using DuckDB-WASM
- **Multiple data formats**: Import and join CSV, TSV, Parquet, JSON, Excel (.xlsx) and DuckDB databases, from files, URLs or the clipboard
- **Script editor**: Query tabs, live autocomplete, formatting, error positions marked in the SQL, and results per statement
- **Persistent sessions**: Full database snapshots saved to Origin Private File System (OPFS)
- **Multi-tab support**: Single-writer lock mechanism enables concurrent multi-tab usage
- **Virtualized results grid**: AG Grid with row/column virtualization. The grid shows about the first 100,000 rows of a result; charts and exports use all of them
- **Interactive schema explorer**: Search tables and columns, preview, summarize, chart or delete them
- **Data export**: Export query results in CSV, Parquet, and JSON formats
- **Visualization**: Bar, line, area, scatter, pie, histogram, box and heatmap charts of tables and query results, with suggestions based on the columns
- **Refined UI**: shadcn/ui-based interface with inline schema preview, polished menus, and consolidated panels
- **Zero setup**: Static site generation for serverless hosting - just open and start querying

## Roadmap

- **Excel export**: Export query results to Excel/XLSX format
- External data connectors: caching of remote files, sources that need credentials
- Advanced import controls: CSV options, date/time hints, partitioned ingest, cancel
- Streaming results by default in UI (Arrow/JSON with back-pressure)
- Smart resource management: idle pre-warm of OPFS/WASM
- Shareable workspaces: export zip with OPFS files + metadata
- Notebook-style cells and snippets; saved query library
- User-defined functions (JS/WASM) for lightweight transforms
- Dashboard builder and advanced charting
- Success metrics for core flows (import → query → export)

## Quick Start

### Prerequisites
- Node.js 18+ 
- npm or yarn

### Installation

```bash
git clone https://github.com/yourusername/homebench.git
cd homebench
npm install
```

### Development

```bash
npm run dev
```

Open [http://localhost:3000](http://localhost:3000) in your browser.

### Production Build

```bash
npm run build
npm start
```

## Technical Documentation

### Architecture Overview
- **App architecture**: Next.js with TypeScript, TailwindCSS, and shadcn/ui primitives
- **Database engine**: DuckDB-WASM for in-browser SQL analytics
- **Storage layer**: Origin Private File System (OPFS) for database persistence
- **UI framework**: React with server-side generation for static deployment

### Key Implementation Areas

#### Core System Components
- `DuckDBProvider` (`contexts/DuckDBContext.tsx`): Singleton DuckDB-WASM instance with OPFS persistence
- `TabbedWorkbench` (`components/TabbedWorkbench.tsx`): Main UI orchestrating all features
- `FileUploader` (`components/FileUploader.tsx`): Import page for files, URLs, pasted text and sample data
- `SchemaPreviewInline` (`components/SchemaPreviewInline.tsx`): Optional review of column types before an import, with a live converted sample
- `SQLEditor` (`components/SQLEditor.tsx`): CodeMirror-based SQL editor
- `ResultsPanel` (`components/ResultsPanel.tsx`): Results of each statement of a script, with copy, chart and export
- `Visualization` (`components/Visualization.tsx`): Chart of a table or query, configured live
- `SchemaExplorer` (`components/SchemaExplorer.tsx`): Searchable database schema with actions per table

#### Initialization Lifecycle
- Context state: `DuckDBProvider` exposes `initializationStage: 'not_started' | 'loading' | 'ready' | 'error'` and a computed `isReady`.
- UI gating: Components use `isReady` to guard DB operations and adjust affordances:
  - `FileUploader`: Disables dropzone/input while DB loads; shows status message.
  - `SchemaExplorer`: Shows a small loading/error placeholder until ready.
  - `TabbedWorkbench`: Shows a lightweight status indicator (loading/error) without blocking the UI.
- Backward compatibility: Existing `isLoading` and `error` remain; prefer `initializationStage`/`isReady` in new code.

#### Engine & Storage Libraries
- `/lib/scriptRunner.ts`, `/lib/sqlText.ts`: Script execution and the SQL text handling behind it
- `/lib/dataImport.ts`: Imports from files, URLs, text and DuckDB databases
- `/lib/chartQuery.ts`, `/lib/plotlyTransform.ts`: Chart SQL and the figures made from its result
- `/lib/arrowValues.ts`: Reads Arrow values the way DuckDB prints them
- `/lib/opfsUtils.ts`: Origin Private File System operations
- `/lib/persistence.ts`: Session save/load functionality  
- `/lib/exportUtils.ts`: Data export in multiple formats
- `/lib/queryStore.ts`: Saved queries management with IndexedDB (Dexie)

#### Multi-tab Architecture
- `lib/multitab/`: Leader election, heartbeats, and serialized writes
- Single-writer lock mechanism with concurrent reads
- Cross-tab communication and state synchronization

### Configuration & Setup
- **Next.js config** (`next.config.js`): WebAssembly support, WASM file routing
- **Webpack configuration**: DuckDB-WASM integration, worker file exclusions
- **Tailwind + shadcn/ui**: `tailwind.config.js`, `app/globals.css`, `components.json`

### Browser Limitations & Compatibility
- 4GB WebAssembly memory limit
- Single-threaded execution (experimental threading available)
- CORS required for remote data access
- No TCP/socket connections (PostgreSQL scanner unavailable)
- JSON files >16MB may exceed DuckDB's `maximum_object_size` limit

For detailed technical specifications, see the individual component and library documentation.

## Troubleshooting

- Your saved data could not be opened: The browser did not let this tab open the saved database, so the tab works with an empty, temporary one. Nothing is lost. Close other HomeBench tabs and reload the page.
- Database write capability corrupted: If you see an error like “Database write capability corrupted…”, first refresh the page and retry. If it persists, open Settings → Data Management and use “Wipe OPFS Data”, then reload the app and re‑import your files. This clears the local database files stored in your browser.

## Development

### Project Structure

```
homebench/
├── app/                # Next.js App Router (see app/README.md)
├── components/         # React components (see components/README.md)
├── contexts/           # React context providers
├── editor/             # CodeMirror language support and theme
├── hooks/              # State behind the workbench (queries, imports, schema)
├── lib/                # Engine + persistence (see lib/README.md)
├── .docs_for_ai/       # AI assistant documentation
└── README.md           # Project overview
```

## Additional Technical Resources

- **AI Assistant Documentation**: `.docs_for_ai/` contains reference docs for DuckDB, DataFusion, and Apache Arrow
- **Component Documentation**: Individual README files in `app/`, `components/`, and `lib/` directories  
- **Implementation Status**: Detailed architecture and non-functional behavior specifications
- **Testing Strategy**: Vitest configuration with jsdom environment and browser API polyfills

## Available Scripts

```bash
npm run dev          # Start development server
npm run build        # Build for production
npm run start        # Start production server
npm run lint         # Run ESLint
npm run typecheck    # Run TypeScript compiler check
npm test             # Run unit tests (Vitest)
npm run test:watch   # Watch mode for tests
```

## Testing

This repo uses Vitest with a `jsdom` environment to unit test browser-facing utilities in `lib/` with minimal mocking.

- Tests live next to the sources in `__tests__/` folders.
- `test/setup.ts` loads `fake-indexeddb/auto` and adds small polyfills (e.g., `URL.createObjectURL`).
- `test/duckdb.ts` runs the DuckDB build the app ships inside the test process. Use it, with `// @vitest-environment node`, for code that writes SQL or reads results.
- Coverage reports are generated with the `v8` provider into `coverage/`.

## Browser Support & Limitations

See `app/README.md` for supported browsers and current limitations.

## Acknowledgments

- [DuckDB](https.duckdb.org/) team for the amazing analytical database
- [DuckDB-WASM](https://github.com/duckdb/duckdb-wasm) for browser support
- Next.js team for the excellent React framework

## Learn More

- DuckDB Documentation: https://duckdb.org/docs/
- Next.js Documentation: https://nextjs.org/docs

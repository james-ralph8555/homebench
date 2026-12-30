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

## [Try It Online](https://homebench.james-ralph.com)

## Usage

1. Import data: Drop files anywhere on the page, choose them, paste cells from a spreadsheet, or enter a URL. No data at hand? Load the sample data.
2. Write SQL: Autocomplete knows your tables, columns and DuckDB's functions. Click a name in the schema to insert it.
3. Run it: Queries run locally in your browser (DuckDB‑WASM) and can be stopped at any time
4. View results: Explore in a fast, virtualized grid, or copy the rows into a spreadsheet
5. Visualize: Choose `Chart` above a result, or in a table's menu
6. Build a dashboard: Keep charts with `Add to dashboard`, or let HomeBench suggest a full set for a table
7. Export/share: Download results (CSV, Parquet, JSON), charts (PNG, SVG, interactive HTML) and whole dashboards (interactive HTML)
8. Persist session: Your database is saved to OPFS automatically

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

### Dashboard
- `Add charts for …` fills the dashboard with headline numbers and charts that fit the table. Charts that are already there are not added twice.
- Cards show the current data. They read it again after every change, also one made in another tab, so the dashboard can stay open next to the editor.
- Drag a card by its title to move it. Its menu has more: edit, resize, remove, or open its SQL in the editor.
- When a table or column is gone, its charts say so. `Edit chart` points them to another one.
- `Export` saves all charts as one interactive web page, with the data they show. That page loads Plotly from its CDN when it is opened.
- The dashboard is kept in this browser, like saved queries, and is the same in all tabs. `Refresh` is for charts of data outside the database, such as a query that reads a URL.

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
- **Visualization**: Bar, line, area, scatter, pie, histogram, box, heatmap and single-number charts of tables and query results, with suggestions based on the columns
- **Dashboard**: Saved charts on one page, always drawn from the current data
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
- Success metrics for core flows (import → query → export)

## Canonical Implementation Tracker

All modernization and compatibility work is tracked in:

- `docs/IMPLEMENTATION_PLAN.md`

This file is the execution source of truth, including per-feature status, branch naming, and commit SHA tracking.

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

### CloudFront + S3 Deployment (CDK)

HomeBench now includes an AWS CDK app at `infra/` for static hosting on S3 + CloudFront.

```bash
# 1) Build static assets (writes to out/)
npm run build

# 2) Deploy site stack
cd infra
npm install
npm run deploy:site
```

Notes:
- The domain (`homebench.james-ralph.com`) and the shared `*.james-ralph.com` ACM certificate ARN live in `infra/cdk.json` context. The certificate is owned by the portfolio repo's `NextjsPortfoliositeCertificateStack`.
- The stack refuses to synthesize without `domainName` and `certificateArn`, so a deploy cannot silently strip the custom domain.
- Override artifact path with `-c distPath=/absolute/path/to/out` if needed.
- `/duckdb/*/*.wasm` and `/duckdb/*/*.js` are uploaded compressed with Brotli and cached for a year. CloudFront does not compress files above 10 MB itself, and browsers may not cache the 33 MB engine uncompressed. Compressing takes one or two minutes the first time and is skipped until the DuckDB version changes.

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
- `Dashboard` (`components/Dashboard.tsx`): Saved charts, arranged by the user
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
- `/lib/dashboardStore.ts`: Saved charts and their order in IndexedDB (Dexie)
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
- Single-threaded execution wherever the browser can save the database (threads cannot share its file)
- CORS required for remote data access
- No TCP/socket connections (PostgreSQL scanner unavailable)
- JSON object-size limits apply (`maximum_object_size`); very large JSON objects may fail to load

For detailed technical specifications, see the individual component and library documentation.

## Troubleshooting

- “Running in Degraded Mode”: The browser did not let this tab open the saved database, so the tab works with an empty, temporary one. Nothing is lost. Close other HomeBench tabs, then choose “Reopen Saved Data” in the banner.
- Database write capability corrupted: Refresh the page and retry. If it persists, download the saved session under Settings, then use “Wipe OPFS Data” as a last resort and re-import your files.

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
├── infra/              # AWS hosting (CDK)
├── docs/               # Implementation tracker
└── README.md           # Project overview
```

## Additional Technical Resources

- **Component Documentation**: Individual README files in `app/`, `components/`, and `lib/` directories  
- **Implementation Status**: Detailed architecture and non-functional behavior specifications
- **Testing Strategy**: Vitest configuration with jsdom environment and browser API polyfills
- **Modernization Tracker**: `docs/IMPLEMENTATION_PLAN.md` (feature-by-feature progress + commit status)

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

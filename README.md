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
4. View results: Explore in a fast, virtualized grid. Open a row to see long and nested values, or switch to `Columns` to see what each column contains. Copy the rows into a spreadsheet, or keep a result with `Save as table`.
5. Visualize: Choose `Chart` above a result, or in a table's menu
6. Build a dashboard: Keep charts with `Add to dashboard`, or let HomeBench suggest a full set for a table
7. Export/share: Download results and tables (CSV, Excel, Parquet, JSON), charts (PNG, SVG, interactive HTML) and whole dashboards (interactive HTML)
8. Keep it safe: Everything is saved in your browser automatically. Nobody else has a copy, so download a backup now and then (see [Your data](#your-data)).

New to DuckDB SQL? Start here: https://duckdb.org/docs/stable/sql/introduction

### Importing
- Formats: CSV, TSV, Parquet, JSON (also newline-delimited), Excel (.xlsx) and DuckDB database files. CSV and JSON may be gzipped.
- Every file becomes a table named after it. Importing the same file again replaces its table; a different table with that name is kept and the new one gets a number (`sales_2`).
- A table's comment says where it came from, which is how it is recognized. Point at the table in the schema to read it. Renaming the table keeps the comment, creating the table anew with SQL removes it.
- Every sheet of an Excel workbook becomes a table. Titles above the data, empty first cells and stray notes are recognized. Hidden and empty sheets are left out.
- Text columns with nothing but numbers written for people, such as `1.168,38`, `$1,234.50` or `(5.00)`, are read as numbers. Values such as `n/a` or `-` become empty. The list of imports says so whenever that happens.
- `Adjust` next to an import changes how it was read: the separator, the number format, lines to skip, and the name, type and selection of columns. The sample follows as you type, and values that do not fit a type are struck through. To do this before anything is imported, turn on `Look at files before importing them`.
- Files with the same columns, such as one per month, can be combined into one table. A column `source_file` says where each row came from. Importing one of the files again replaces its rows, and a new file can be added.
- From a URL, your browser downloads the file directly from that server, without cookies or a referrer. The server has to allow this (CORS). Links to files on GitHub work as they are.

### Tables
- The menu of a table in the schema has everything that can be done with it: query, chart, export, edit and delete.
- `Edit names and types` renames the table and its columns, converts or removes columns, and says beforehand which values do not fit a new type. Dates are read as they are written, for example `12/31/2025` or `31.12.2025`. Charts on the dashboard follow the new names; SQL in saved queries and views does not.

### Keyboard shortcuts

On macOS, use Cmd instead of Ctrl.

| Shortcut | Action |
| --- | --- |
| Ctrl+Enter | Run the selected SQL, or everything |
| Ctrl+Shift+Enter | Run the statement at the cursor |
| Ctrl+K | Find tables, columns, queries and actions |
| Ctrl+S | Save the query, or update the saved one |
| Shift+Alt+F | Format the SQL |
| F2, Delete | Rename or close the focused query tab |

A script can contain several statements. They run in order on one connection, so temporary tables and transactions work, and each statement keeps its own result.

Every query tab keeps its own results and can run while you work in another one. Every browser window has its own tabs, and the tabs of closed windows come back with the next one.

### Charts
- Charts aggregate all rows of a table or query inside DuckDB. Charting or exporting a result therefore runs its query again.
- When there are still more points to draw than `Most points in a chart` in the settings allows, as in a large scatter plot, a random sample is shown. Of many categories or series, the largest are shown. A note below the chart tells when that happens.
- NaN and infinite values are skipped.
- `SQL behind this chart` shows the query, which can be opened in the editor.
- Dates are grouped to fit the chart; time zones are shown in UTC.

### Dashboard
- `Add charts for …` fills the dashboard with headline numbers and charts that fit the table. Charts that are already there are not added twice.
- Cards show the current data. They read it again after every change, also one made in another tab, so the dashboard can stay open next to the editor.
- `Filter` limits all charts at once: to the last days or months of the data, a year, or any range of dates or numbers, or to values you pick.
- Click a bar, slice, box, cell or point, and all other charts show only the rows behind it. Ctrl+click adds another one, and clicking it again brings the rest back.
- Filters find their column by its name. A filter for dates also applies to charts whose data has a single date with another name. Charts that cannot be filtered say so.
- Drag a card by its title to move it. Its menu has more: edit, resize, remove, or open its SQL in the editor.
- When a table or column is gone, its charts say so. `Edit chart` points them to another one.
- `Export` saves all charts as one interactive web page, with the data they show. That page loads Plotly from its CDN when it is opened.
- The dashboard is kept in this browser, like saved queries, and is the same in all tabs. `Refresh` is for charts of data outside the database, such as a query that reads a URL.

### Explain / Profile
- The menu next to `Run` has `Explain statement`, which shows the execution plan (`EXPLAIN`), and `Run and profile statement`, which executes the statement and shows timings (`EXPLAIN ANALYZE`). The plan appears in place of the results.

### Your data
- Tables, saved queries, charts and query tabs are stored in this browser, on this device. Clearing the browser data deletes them.
- HomeBench asks the browser to keep the data even when the disk is full. Settings shows whether it agreed.
- `Settings` → `Backup` downloads one DuckDB database with everything: all tables and views, saved queries, the dashboard and query tabs. Import that file like any other to get them back, here or in another browser. Any DuckDB can open it as well.
- `Settings` → `Block other servers` makes the browser refuse every request to a server other than the one of HomeBench, in all windows. The page and all queries are covered, also those of an imported database. Importing from a URL, queries that read one, and DuckDB extensions that HomeBench does not include then fail. Links still open, and an exported web page with charts still loads its chart library from Plotly when someone opens it.
- Deleting a table gives its space back to the device. `Settings` → `Delete` removes all tables, or everything at once.

## Core Features (Implemented)

- **Privacy by design**: All data stays on your device; nothing is sent to a server
- **High-performance analytics**: Run SQL over millions of rows at interactive speeds using DuckDB-WASM
- **Multiple data formats**: Import and join CSV, TSV, Parquet, JSON, Excel (.xlsx) and DuckDB databases, from files, URLs or the clipboard
- **Imports that can be corrected**: Workbooks with several sheets and titles, numbers in local notation, one file per month in one table, and settings that can be changed afterwards
- **Script editor**: Query tabs with results of their own, live autocomplete, formatting, error positions marked in the SQL, and results per statement
- **Search**: Ctrl+K finds tables, columns, open tabs, saved and recent queries, and actions
- **Persistent sessions**: Full database snapshots saved to Origin Private File System (OPFS)
- **Multi-tab support**: Single-writer lock mechanism enables concurrent multi-tab usage
- **Virtualized results grid**: AG Grid with row/column virtualization. The grid shows about the first 100,000 rows of a result; the column overview, charts and exports use all of them
- **Interactive schema explorer**: Search tables and columns, and query, chart, export, edit or delete them
- **Data export**: Export query results and tables as CSV, Excel, Parquet and JSON
- **Backup**: One file with all tables, saved queries, charts and query tabs, which restores them when it is imported
- **Visualization**: Bar, line, area, scatter, pie, histogram, box, heatmap and single-number charts of tables and query results, with suggestions based on the columns
- **Dashboard**: Saved charts on one page, always drawn from the current data, with filters for all of them
- **Refined UI**: shadcn/ui-based interface that works with the keyboard and on phones
- **Zero setup**: Static site generation for serverless hosting - just open and start querying

## Roadmap

- External data connectors: caching of remote files, sources that need credentials
- Advanced import controls: partitioned ingest, cancel
- Streaming results by default in UI (Arrow/JSON with back-pressure)
- Smart resource management: idle pre-warm of OPFS/WASM
- Notebook-style cells and snippets
- User-defined functions (JS/WASM) for lightweight transforms
- Success metrics for core flows (import → query → export)

## Canonical Implementation Tracker

All modernization and compatibility work is tracked in:

- `docs/IMPLEMENTATION_PLAN.md`

This file is the execution source of truth, including per-feature status, branch naming, and commit SHA tracking.

## Quick Start

### Prerequisites
- Node.js 22 or newer
- npm

### Installation

```bash
git clone https://github.com/james-ralph8555/homebench.git
cd homebench
npm install
```

### Development

```bash
npm run dev
```

Open [http://localhost:3000](http://localhost:3000) in your browser.

Before the first build, `scripts/copy-duckdb.js` downloads the DuckDB extensions listed in `lib/duckdbExtensions.json`. They become part of the app, which then needs no server but its own.

### Production Build

```bash
npm run build
npm start
```

### Is This the Code on GitHub?

You can check that [the live site](https://homebench.james-ralph.com) runs exactly the code you see here. `Settings` names its version at the bottom, which is the commit it was built from. Build the same one, and compare all files:

```bash
git clone https://github.com/james-ralph8555/homebench.git
cd homebench
git checkout <version from Settings>
npm ci
npm run build
npm run verify:site
```

The same commit gives the same files on every computer. For that, the fonts are part of this repository, and the build fails if DuckDB's server has other extensions than the ones listed in `scripts/duckdb-extensions.sha256`.

GitHub also signs every file it puts online. With its [command line tool](https://cli.github.com), you can check a file you got from the site without building anything. The answer names the commit and the workflow it comes from:

```bash
gh auth login   # Once
curl -s --compressed https://homebench.james-ralph.com -o page.html
gh attestation verify page.html --repo james-ralph8555/homebench
```

This tells you what the site gives you now. Like any website, it could give you something else tomorrow, or something else to other people. If you have to be sure, use your own build with `npm start`.

### Deployment

GitHub puts the site online: `Actions` → [`Deploy`](https://github.com/james-ralph8555/homebench/actions/workflows/deploy.yml) → `Run workflow`. It runs all checks on the current commit of `main`, signs the files they were run on, uploads them, and compares the site with them. To go back to an earlier version, revert the commits and deploy again.

The bucket and CloudFront are an AWS CDK app in `infra/`, which only has to be deployed when it changes:

```bash
cd infra
npm install
npm run deploy
```

Notes:
- The workflow has no key for AWS. A role in `infra/` lets it in when it runs on `main`, and can only list and upload the files of the site, and refresh the cache of CloudFront.
- If GitHub is down, `scripts/deploy-site.sh <bucket> <distribution>` does the upload with your own access to AWS. `npm run deploy` prints both names.
- The domain (`homebench.james-ralph.com`) and the shared `*.james-ralph.com` ACM certificate ARN live in `infra/cdk.json` context. The certificate is owned by the portfolio repo's `NextjsPortfoliositeCertificateStack`.
- The stack refuses to synthesize without `domainName` and `certificateArn`, so a deploy cannot silently strip the custom domain.
- `/duckdb/*` is uploaded compressed with Brotli and cached for a year. CloudFront does not compress files above 10 MB itself, and browsers may not cache the 33 MB engine uncompressed.
- `/_next/static/*` is cached for a year as well. Its files are named after their content, so a new version has new ones.
- The page is uploaded last, and the files of earlier versions stay on the server. A window that was opened before a deploy may still need them.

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
- `ImportReviewPanel` (`components/ImportReviewPanel.tsx`): How a file is read, with a live sample, before or after it is imported
- `QueryWorkspace` (`components/QueryWorkspace.tsx`): The query page with sidebar, editor and results
- `SQLEditor` (`components/SQLEditor.tsx`): CodeMirror-based SQL editor
- `ResultsPanel` (`components/ResultsPanel.tsx`): Results of each statement of a script, with copy, chart and export
- `Visualization` (`components/Visualization.tsx`): Chart of a table or query, configured live
- `Dashboard` (`components/Dashboard.tsx`): Saved charts, arranged by the user
- `SchemaExplorer` (`components/SchemaExplorer.tsx`): Searchable database schema with actions per table
- `SearchDialog` (`components/SearchDialog.tsx`): Finds tables, columns, queries and actions

#### Initialization Lifecycle
- Context state: `DuckDBProvider` exposes `initializationStage: 'not_started' | 'loading' | 'ready' | 'error'` and a computed `isReady`.
- UI gating: Components use `isReady` to guard DB operations and adjust affordances:
  - `FileUploader`: Disables dropzone/input while DB loads; shows status message.
  - `SchemaExplorer`: Shows a small loading/error placeholder until ready.
  - `TabbedWorkbench`: Shows a lightweight status indicator (loading/error) without blocking the UI.
- Backward compatibility: Existing `isLoading` and `error` remain; prefer `initializationStage`/`isReady` in new code.

#### Engine & Storage Libraries
- `/lib/scriptRunner.ts`, `/lib/sqlText.ts`: Script execution and the SQL text handling behind it
- `/lib/dataImport.ts`, `/lib/importPlan.ts`: Imports from files, URLs, text and DuckDB databases, and how each file is read
- `/lib/backup.ts`: One file with the database and everything around it
- `/lib/chartQuery.ts`, `/lib/plotlyTransform.ts`: Chart SQL and the figures made from its result
- `/lib/dashboardStore.ts`: Saved charts and their order in IndexedDB (Dexie)
- `/lib/arrowValues.ts`: Reads Arrow values the way DuckDB prints them
- `/lib/opfsUtils.ts`: Origin Private File System operations
- `/lib/editorStore.ts`: Query tabs per browser window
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
- Single-threaded execution: DuckDB's build with threads can neither save the database nor load extensions
- CORS required for remote data access
- No TCP/socket connections (PostgreSQL scanner unavailable)
- JSON object-size limits apply (`maximum_object_size`); very large JSON objects may fail to load

For detailed technical specifications, see the individual component and library documentation.

## Troubleshooting

- “Your saved data could not be opened”: The browser did not let this window open the saved database, so it works with an empty, temporary one. Nothing is lost. Close other HomeBench windows, then choose “Reopen Saved Data” in the banner.
- Database write capability corrupted: Refresh the page and retry. If it persists, download a backup under Settings, then use `Delete` → `Everything` as a last resort and import the backup.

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
npm run test:browser # Run browser tests (Playwright) on the production build
npm run verify:site  # Compare the live site with the production build
```

## Testing

This repo uses Vitest with a `jsdom` environment to unit test browser-facing utilities in `lib/` with minimal mocking.

- Tests live next to the sources in `__tests__/` folders.
- `test/setup.ts` loads `fake-indexeddb/auto` and adds small polyfills (e.g., `URL.createObjectURL`).
- `test/duckdb.ts` runs the DuckDB build the app ships inside the test process. Use it, with `// @vitest-environment node`, for code that writes SQL or reads results.
- Coverage reports are generated with the `v8` provider into `coverage/`.

### Browser tests

`test/browser/` uses the finished app like a person would, in Chromium, Firefox and WebKit (the engine of Safari). A test also fails when the console shows an error or a warning, or when anything is requested from another server.

```bash
npm run build
npx playwright install chromium firefox webkit   # Once
npm run test:browser                             # Or only one: -- --project=firefox
```

Playwright's image has all three browsers with everything they need, on any system with Docker. Its version has to be that of `@playwright/test`:

```bash
docker run --rm --init --ipc=host -v "$PWD:/work" -w /work -u "$(id -u):$(id -g)" -e HOME=/tmp \
  mcr.microsoft.com/playwright:v1.66.1-noble npm run test:browser
```

GitHub runs all checks for every push to `main` and every pull request (`.github/workflows/checks.yml`). When a browser test fails, the run offers a report with a recording of it.

## Browser Support & Limitations

See `app/README.md` for supported browsers and current limitations.

## Acknowledgments

- [DuckDB](https.duckdb.org/) team for the amazing analytical database
- [DuckDB-WASM](https://github.com/duckdb/duckdb-wasm) for browser support
- Next.js team for the excellent React framework

## Learn More

- DuckDB Documentation: https://duckdb.org/docs/
- Next.js Documentation: https://nextjs.org/docs

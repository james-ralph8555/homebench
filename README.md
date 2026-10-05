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

1. Upload data: CSV, Parquet, JSON, or Excel (.xlsx) from your computer
2. Write SQL: Use the built-in editor with hints
3. Run query: Execute locally in your browser (DuckDB‑WASM)
4. View results: Explore in a fast, virtualized grid
5. Visualize: Create charts from your query results
6. Export/share: Download results (CSV, Parquet, JSON)
7. Persist session: Your database is saved to OPFS automatically

New to DuckDB SQL? Start here: https://duckdb.org/docs/stable/sql/introduction

### Explain / Analyze
- Use the `Explain` button to run `EXPLAIN <your query>` and inspect the textual execution plan.
- Use the `Analyze` button to run `EXPLAIN ANALYZE <your query>` and see profiled timings. The app also attempts to parse DuckDB's JSON explain output when available.
  - Visual flame graphs are not included; profiling is presented as textual plans (with optional JSON parsing when available).

## Core Features (Implemented)

- **Privacy by design**: All data stays on your device; nothing is sent to a server
- **High-performance analytics**: Run SQL over millions of rows at interactive speeds using DuckDB-WASM
- **Multiple data formats**: Import and join CSV, Parquet, JSON, and Excel (.xlsx)
- **Persistent sessions**: Full database snapshots saved to Origin Private File System (OPFS)
- **Multi-tab support**: Single-writer lock mechanism enables concurrent multi-tab usage
- **Virtualized results grid**: AG Grid with row/column virtualization for smooth performance on large datasets
- **Real-time performance monitoring**: Query duration and memory usage tracking
- **Interactive schema explorer**: Database schema browser with caching for quick navigation
- **Data export**: Export query results in CSV, Parquet, and JSON formats
- **Visualization**: Generate charts from query results using Plotly.js
- **Refined UI**: shadcn/ui-based interface with inline schema preview, polished menus, and consolidated panels
- **Zero setup**: Static site generation for serverless hosting - just open and start querying

## Roadmap

- **Excel export**: Export query results to Excel/XLSX format
- External data connectors: HTTP(S) CSV/Parquet with optional caching
- Advanced import controls: CSV options, date/time hints, multi-file/partitioned ingest, progress + cancel
- Streaming results by default in UI (Arrow/JSON with back-pressure)
- Smart resource management: idle pre-warm of OPFS/WASM
- Shareable workspaces: export zip with OPFS files + metadata
- Notebook-style cells and snippets; saved query library
- User-defined functions (JS/WASM) for lightweight transforms
- Dashboard builder and advanced charting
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
- `/duckdb/*/*.wasm` and `/duckdb/*/*.js` are deployed with immutable caching (`max-age=31536000`) and `Vary: Accept-Encoding` to preserve the old Amplify header behavior.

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
- `FileUploader` (`components/FileUploader.tsx`): File ingestion with shadcn/ui components
- `SchemaPreviewInline` (`components/SchemaPreviewInline.tsx`): Inline schema detection and type override workflow with live converted sample preview (uses `lib/durableOperations.executeReadQuery` with `TRY_CAST`).
- `SQLEditor` (`components/SQLEditor.tsx`): CodeMirror-based SQL editor with debounced input
- `ResultsGrid` (`components/ResultsGrid.tsx`): AG Grid virtualized results display
- `SchemaExplorer` (`components/SchemaExplorer.tsx`): Database schema browser with caching

#### Initialization Lifecycle
- Context state: `DuckDBProvider` exposes `initializationStage: 'not_started' | 'loading' | 'ready' | 'error'` and a computed `isReady`.
- UI gating: Components use `isReady` to guard DB operations and adjust affordances:
  - `FileUploader`: Disables dropzone/input while DB loads; shows status message.
  - `SchemaExplorer`: Shows a small loading/error placeholder until ready.
  - `TabbedWorkbench`: Shows a lightweight status indicator (loading/error) without blocking the UI.
- Backward compatibility: Existing `isLoading` and `error` remain; prefer `initializationStage`/`isReady` in new code.

#### Engine & Storage Libraries
- `/lib/performanceUtils.ts`: Query optimization and performance analysis
- `/lib/opfsUtils.ts`: Origin Private File System operations
- `/lib/persistence.ts`: Session save/load functionality  
- `/lib/exportUtils.ts`: Data export in multiple formats
- `/lib/queryStore.ts`: Saved queries management with IndexedDB (Dexie)
- `/lib/tableMetadataStore.ts`: Table metadata tracking with IndexedDB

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
- JSON object-size limits apply (`maximum_object_size`); very large JSON objects may fail to load

For detailed technical specifications, see the individual component and library documentation.

## Troubleshooting

- Database write capability corrupted: If you see an error like “Database write capability corrupted…”, first refresh the page and retry. If it persists, use Settings → Storage actions in this order: export session snapshot (if possible), run diagnostics, then wipe OPFS data only as a last resort. The staged recovery hardening work is tracked in `docs/IMPLEMENTATION_PLAN.md` (`H04`).

## Known Issues

- Tab bar horizontal overflow on desktop: On large/desktop viewports, the SQL tab strip can expand beyond the right edge instead of showing an internal horizontal scrollbar. This pushes tabs off-screen. Mobile and medium widths behave correctly.
  - Status: Open.
  - Scope: Affects `components/TabbedSQLEditor.tsx` and the tab bar container.
  - Workarounds: Reduce the browser width slightly; use trackpad or Shift+MouseWheel to scroll horizontally over the tab strip; temporarily close unused tabs.
  - Dev notes: The issue appears tied to flex container min-width and overflow interplay at larger breakpoints. The intended structure is a scroll container (`overflow-x-auto`, `min-w-0`, `flex-1`) that contains a `TabsList` sized to content (`w-max`, `whitespace-nowrap`). Ancestor containers may require `min-w-0` to allow shrinking. See `TabbedSQLEditor` around the tab bar for class names and future fixes.

## Development

### Project Structure

```
homebench/
├── app/                # Next.js App Router (see app/README.md)
├── components/         # React components (see components/README.md)
├── contexts/           # React context providers
├── lib/                # Engine + persistence (see lib/README.md)
├── .docs_for_ai/       # AI assistant documentation
└── README.md           # Project overview
```

## Additional Technical Resources

- **AI Assistant Documentation**: `.docs_for_ai/` contains reference docs for DuckDB, DataFusion, and Apache Arrow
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

- Tests are colocated with sources (e.g., `lib/*.test.ts`).
- `test/setup.ts` loads `fake-indexeddb/auto` and adds small polyfills (e.g., `URL.createObjectURL`).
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

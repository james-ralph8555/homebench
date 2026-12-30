# Components Overview

This folder contains the UI for the in-browser SQL workbench. Components are React (TypeScript) and organized by responsibility. Complex views compose smaller UI primitives under `components/ui`.

## Canonical Tracker

UI modernization and compatibility tasks are tracked in `docs/IMPLEMENTATION_PLAN.md`. Use that file for feature status and commit SHA updates.

## Component Map

```mermaid
graph TD
  subgraph App
    RootLayout --> DuckDBProvider
    DuckDBProvider -->|db| TabbedWorkbench
    TabbedWorkbench --> FileUploader
    FileUploader --> SchemaPreviewInline
    TabbedWorkbench --> FileDropOverlay
    TabbedWorkbench --> DataPreview
    TabbedWorkbench --> TabbedSQLEditor
    TabbedSQLEditor --> SQLEditor
    TabbedWorkbench --> EditorStatus
    TabbedWorkbench --> ResultsPanel
    ResultsPanel --> ResultsGrid
    ResultsPanel --> ExportButton
    TabbedWorkbench --> ExplainPanel
    TabbedWorkbench --> Visualization
    TabbedWorkbench --> CollapsibleSidebar
    CollapsibleSidebar --> SchemaExplorer
    CollapsibleSidebar --> SavedQueries
    CollapsibleSidebar --> RecentQueries
    TabbedWorkbench -.-> SaveQueryDialog
    TabbedWorkbench -.-> SettingsModal
    TabbedWorkbench --> Toaster
    TabbedWorkbench --> InstrumentPanel
    InstrumentPanel --> MemoryUsageBar
    Visualization --> PlotlyChart
    Visualization --> ChartTypeSelector
    Visualization --> ChartConfigSidebar
    Visualization --> ChartExportButton
    TabbedWorkbench --> Dashboard
    Dashboard --> DashboardCard
    DashboardCard --> PlotlyChart
  end

  DuckDBProvider -->|instantiate + open OPFS DB| DuckDBWorker[(WASM Worker)]
  SavedQueries --> DexieDB[(IndexedDB: saved queries)]
  SaveQueryDialog --> DexieDB
  RecentQueries --> DexieDB
  Visualization -->|add or update chart| DexieDB
  Dashboard --> DexieDB
```

## Key Components

- `TabbedWorkbench`: Main UI orchestrator for import → query → results → chart; lazy-loads heavy children. Owns the state behind them: `useDataImport`, `useQueryRunner` and `useSchemaCatalog` from `hooks/`. The query page stays mounted while hidden, so undo history and results survive.
- `SQLEditor`: CodeMirror-based SQL editor with schema-aware autocomplete.
- `ResultsPanel`: The results of one run. Lets the user pick a statement, copies rows, exports and charts them, and shows the error of a failed statement.
- `ResultsGrid`: AG Grid with virtualization; imports its own theme CSS. Shows one result for its lifetime, so give it a new `key` for another one.
- `ExplainPanel`: Runs EXPLAIN/EXPLAIN ANALYZE once for the statement it was opened with and renders the plan text. Closing it stops a statement that is still running.
- `Visualization`: Charts a table or a query. Profiles the source, suggests charts, runs the chart's SQL and draws its result. Settings apply immediately.
- `Dashboard`: The saved charts, which can be arranged, resized, edited, removed and exported as one page. Suggests a set of charts for a table.
- `DashboardCard`: One saved chart. Loads its data, and says what is missing when its table or columns are gone.
- `PlotlyChart`: Draws a figure from `lib/plotlyTransform.ts` and follows the size of its container. Draws again only for a new `figure` object, so memoize it.
- `ChartConfigSidebar`: Data source, columns and appearance of the chart. The fields come from `chartFields()` in `lib/chartQuery.ts`.
- `FileUploader`: The import page: files, URLs, pasted text, sample data, and the list of imports.
- `FileDropOverlay`: Accepts files dropped anywhere on the page.
- `DataPreview`: The first rows of a table with its column types.
- `SchemaPreviewInline`: Optional review of a file's column types before importing it. Shows a live sample with `TRY_CAST` applied to modified columns.
- `SchemaExplorer`: Searchable tables and columns; clicking a name inserts it at the cursor, and each table has a menu to query, summarize, chart or delete it.
- `SavedQueries`, `RecentQueries`: Saved queries and history (Dexie/IndexedDB). Opening one never overwrites a query tab.
- `SaveQueryDialog`: Names and saves the current SQL.
- `EditorStatus`: Running time of a query, or whether the editor's text is saved.
- `Toaster`: Renders notifications raised with `toast()` from `lib/toast.ts`.
- `SettingsModal`: Theme, OPFS visibility, downloads, and data management.
- `InstrumentPanel`: Fixed bottom status bar showing OPFS/DB status, lock ownership/controls (multi‑tab), saving state, last commit time, theme toggle, and a memory tooltip (via `MemoryUsageBar`).
- `MemoryUsageBar`: Displays memory usage and environment details; used within `InstrumentPanel`.
- `ExportButton`: Exports the full result of a query to CSV, Parquet or JSON.
- `CollapsibleSidebar`: Reusable collapsible wrapper for side panels.
- `TabbedSQLEditor`: Manages multiple SQL editor tabs, allowing users to switch between and manage different queries. Saves tabs to IndexedDB 300ms after the last edit, writes pending edits immediately when the page is hidden or unloaded (with a synchronous `localStorage` backup in case a reload cuts the IndexedDB write off), and reports pending saves through `onSavingChange`.
- `ChartExportButton`: Saves the chart as PNG, SVG or a web page, and its data as CSV or JSON.
- `ChartTypeSelector`: Switches the chart type, keeping the chosen columns that still fit.


## UI Primitives

Reusable, focused building blocks located in `components/ui/`:

- `Button`, `Dialog`, `DropdownMenu`, `Tabs`
- `Collapsible`, `ScrollArea`, `Separator`
- `Label`, `Switch`

## CSS & Loading

- Critical CSS: `app/critical.css` includes above‑the‑fold styles and is imported before `app/globals.css` in `app/layout.tsx` for faster first paint.
- Fonts: Loaded via `next/font` in `app/layout.tsx` (Inter, JetBrains Mono) and exposed as CSS vars (`--font-inter`, `--font-jetbrains-mono`). Use Tailwind `font-sans`/`font-mono`.
- Tokens: Use Tailwind tokens mapped to CSS variables (`bg-background`, `text-foreground`, `border`, `muted`, `accent`, etc.). Avoid hardcoded colors.
- Library CSS: Import library styles only where needed. Example: `ResultsGrid.tsx` imports AG Grid CSS/themes locally so they load on demand.
- Skeletons: Use lightweight `animate-pulse` placeholders for lazy content; avoid heavy spinners.
- No new global CSS frameworks. Keep global styles in `app/` only.

## Performance Notes

- Dynamic imports: Use `next/dynamic` to lazy‑load heavy components (CodeMirror, AG Grid, upload/preview) with small skeleton fallbacks.
- Client boundaries: Add `"use client"` only where interactivity is required; many primitives are server‑compatible.
- Memoize: Use `useMemo`/`useCallback` for expensive transforms (e.g., Arrow → rows, column defs) and to stabilize props.
- Grid sizing: Prefer virtualization and conservative defaults for very large result sets.
- Results: Reads are streamed and stop after 100k rows (`RESULT_ROW_LIMIT` in `lib/scriptRunner.ts`). The grid keeps only row numbers and reads cells from the Arrow columns when they come into view.
- Plotly is several megabytes. Load it only through `loadPlotly()` in `lib/plotly.ts`, so there is a single copy that is fetched with the first chart.
- Dashboard cards draw with SVG and at most 2,000 points (`MAX_CARD_POINTS`). Browsers limit the number of WebGL canvases, and Plotly needs several per chart.

## Conventions

- Naming: PascalCase filenames; prefer named exports (`export const Component`).
- Imports: Use `@/components` and `@/lib` aliases; UI primitives from `@/components/ui/...`.
- Icons: Use `components/icons.tsx` rather than ad‑hoc SVGs.
- Tailwind: Keep class lists readable; use `cn` from `@/lib/utils` to compose when needed.

## Query Access

- Prefer `lib/durableOperations` (`executeReadQuery`, `executeScript`, `executeDurableWrite`) so client tabs proxy to the leader via `DuckDBManager`.
- Tables, columns and functions come from `useSchemaCatalog`. Call its `refresh()` after anything that changes the schema.
- Show values with `formatCell` from `lib/arrowValues.ts`. Arrow hands out raw storage: decimals without their scale and dates as milliseconds.
- Read files with `withDataFile` from `lib/dataImport.ts`. Registering a file under its own name is not safe, because DuckDB‑WASM matches registered names by prefix.

## UX Notes

- `TabbedWorkbench` hides the table Data Preview while column types are being reviewed to avoid split attention and layout shifts.

## SQLEditor

Location: `components/SQLEditor.tsx` (client component)

- Parents control it through `SQLEditorHandle`: the text to run (everything, the selection or the statement at the cursor), inserting names, formatting and focus.
- `TabbedSQLEditor` keeps the query tabs. To show a query, set its `queryToOpen`: it waits for the saved tabs and overwrites none of them.
- Autocomplete: `editor/duckdbLanguage.ts` offers keywords, the running build's functions, tables and columns. Columns are suggested before the `FROM` clause is written.
- Change handling: Passes every CodeMirror change straight to `onChange`. Do not add a second, delayed `onChange` call: it lands after newer keystrokes and rewinds the editor.
- Shortcuts call `onRun` and `onSave`; `TabbedWorkbench` repeats them for the rest of the query page.
- Errors: `errorMarker` underlines the position DuckDB reported (`locateError` in `lib/sqlText.ts`).
- Theme and fonts: `@codemirror/theme-one-dark` in dark mode, with 14px mono (`--font-jetbrains-mono`); surfaces are transparent (`editor/brandTheme.ts`).
- Basic features: Line numbers, fold gutter, bracket matching, close brackets, and autocompletion enabled; drop cursor disabled; selection match highlight disabled for performance.

Notes

- Query execution: The editor itself does not run queries. `useQueryRunner` runs them through `executeScript` in `lib/durableOperations`.

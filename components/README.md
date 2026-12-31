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
    FileUploader --> ImportReviewPanel
    TabbedWorkbench --> FileDropOverlay
    TabbedWorkbench --> DataPreview
    TabbedWorkbench --> QueryWorkspace
    QueryWorkspace --> SchemaExplorer
    QueryWorkspace --> SavedQueries
    QueryWorkspace --> RecentQueries
    QueryWorkspace --> TabbedSQLEditor
    TabbedSQLEditor --> SQLEditor
    QueryWorkspace --> EditorStatus
    QueryWorkspace --> ResultsPanel
    ResultsPanel --> ResultsGrid
    ResultsPanel --> RowDetails
    ResultsPanel --> ColumnOverview
    ResultsPanel --> ExportButton
    TabbedWorkbench --> Visualization
    TabbedWorkbench -.-> SearchDialog
    TabbedWorkbench -.-> SaveQueryDialog
    TabbedWorkbench -.-> SaveTableDialog
    TabbedWorkbench -.-> EditTableDialog
    TabbedWorkbench -.-> SettingsModal
    TabbedWorkbench --> ConfirmDialog
    TabbedWorkbench --> Toaster
    TabbedWorkbench --> InstrumentPanel
    InstrumentPanel --> MemoryUsageBar
    Visualization --> PlotlyChart
    Visualization --> ChartTypeSelector
    Visualization --> ChartConfigSidebar
    Visualization --> ChartExportButton
    TabbedWorkbench --> Dashboard
    Dashboard --> DashboardFilters
    Dashboard --> DashboardCard
    DashboardCard --> PlotlyChart
  end

  DuckDBProvider -->|instantiate + open OPFS DB| DuckDBWorker[(WASM Worker)]
  SavedQueries --> DexieDB[(IndexedDB: queries, tabs, charts)]
  SaveQueryDialog --> DexieDB
  RecentQueries --> DexieDB
  Visualization -->|add or update chart| DexieDB
  Dashboard --> DexieDB
```

## Key Components

- `TabbedWorkbench`: Main UI orchestrator for import → query → results → chart; lazy-loads heavy children. Owns the state behind them: `useDataImport`, `useQueryRunner`, `useQueryTabs` and `useSchemaCatalog` from `hooks/`. The query page stays mounted while hidden, so undo history and results survive.
- `QueryWorkspace`: The query page. On large screens it fills the window, so that only the lists and results scroll.
- `SearchDialog`: Ctrl+K. Finds tables, columns, open tabs, saved and recent queries, and the actions it is given. Ranking is in `lib/search.ts`.
- `SQLEditor`: CodeMirror-based SQL editor with schema-aware autocomplete.
- `ResultsPanel`: The results of one run. Lets the user pick a statement and look at its rows or columns, copies, saves, exports and charts them, and shows a plan as text and the error of a failed statement.
- `ResultsGrid`: AG Grid with virtualization; imports its own theme CSS. Shows one result for its lifetime, so give it a new `key` for another one.
- `RowDetails`: All values of one row next to the grid, with long text and nested values in full.
- `ColumnOverview`: What each column of a result contains: missing and different values, range, and distribution. DuckDB counts all rows (`lib/columnOverview.ts`), one column after the other.
- `SaveTableDialog`: Keeps a result as a table or view.
- `EditTableDialog`: Changes the names, types and columns of a table through `lib/editTable.ts`, and says beforehand what a conversion loses.
- `Visualization`: Charts a table or a query. Profiles the source, suggests charts, runs the chart's SQL and draws its result. Settings apply immediately.
- `Dashboard`: The saved charts, which can be arranged, resized, edited, removed and exported as one page. Suggests a set of charts for a table.
- `DashboardFilters`: The filters above the charts, and the editors for dates, values and numbers. What they mean is in `lib/dashboardFilters.ts`.
- `DashboardCard`: One saved chart. Loads its data as far as it passes the filters, and says what is missing when its table or columns are gone.
- `PlotlyChart`: Draws a figure from `lib/plotlyTransform.ts` and follows the size of its container. Draws again only for a new `figure` object, so memoize it. `onChoose` gets the rows behind a mark that is clicked.
- `ChartConfigSidebar`: Data source, columns and appearance of the chart. The fields come from `chartFields()` in `lib/chartQuery.ts`.
- `FileUploader`: The import page: files, URLs, pasted text, sample data, the list of imports, and the offer to combine files with the same columns.
- `FileDropOverlay`: Accepts files dropped anywhere on the page.
- `DataPreview`: The first rows of a table with its column types.
- `ImportReviewPanel`: How a file is read, before it is imported or to import it again: separator, header, number format, and the name, type and selection of columns. Shows a live sample next to the original values.
- `SchemaExplorer`: Searchable tables and columns; clicking a name inserts it at the cursor, and each table has a menu with all that can be done with it (`TableActions`).
- `SavedQueries`, `RecentQueries`: Saved queries and history (Dexie/IndexedDB). Opening one never overwrites a query tab.
- `SaveQueryDialog`: Names and saves the current SQL. A query that is saved already is updated without it.
- `EditorStatus`: Running time of a query, and problems with the database. The status bar says whether everything is saved.
- `ConfirmDialog`: Asks the questions raised with `confirmAction()` from `lib/confirm.ts`. Use it for what cannot be undone, and a toast with `Undo` for the rest.
- `Toaster`: Renders notifications raised with `toast()` from `lib/toast.ts`.
- `ErrorBoundary`: Keeps a failing part of the page from taking the rest along.
- `SettingsModal`: Theme, chart settings, blocking other servers, state of the storage, backup, deleting data, and the version.
- `InstrumentPanel`: The status bar of large screens: where the data is stored, whether it is saved, memory use, and taking the database over from another window.
- `MemoryUsageBar`: Displays memory usage and environment details; used within `InstrumentPanel`.
- `ExportButton`: Exports the full result of a query to CSV, Excel, Parquet or JSON.
- `SidebarSection`: A part of the sidebar that can be folded.
- `TabbedSQLEditor`: The query tabs and their editors, whose height can be dragged. `hooks/useQueryTabs.ts` holds the tabs and saves them 300ms after the last edit, or at once when the page is hidden (`lib/editorStore.ts`).
- `ChartExportButton`: Saves the chart as PNG, SVG or a web page, and its data as CSV or JSON.
- `ChartTypeSelector`: Switches the chart type, keeping the chosen columns that still fit.


## UI Primitives

Reusable, focused building blocks located in `components/ui/`:

- `Button`, `Command`, `Dialog`, `DropdownMenu`, `Popover`, `Tabs`
- `Collapsible`, `ScrollArea`, `Separator`, `Table`
- `Input`, `Label`, `Select`, `Switch`

`Dialog` gives the focus back to what had it before, also when it was opened from code or a menu.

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

- `TabbedWorkbench` hides the table Data Preview while a file is being reviewed to avoid split attention and layout shifts.
- Say what happens in the user's words. "OPFS", "lock" and "leader" belong into the technical details of the settings.

## SQLEditor

Location: `components/SQLEditor.tsx` (client component)

- Parents control it through `SQLEditorHandle`: the text to run (everything, the selection or the statement at the cursor), inserting names, formatting and focus.
- `useQueryTabs` keeps the query tabs. To show a query, call its `open`: it overwrites nothing, also while the saved tabs are still loading.
- Autocomplete: `editor/duckdbLanguage.ts` offers keywords, the running build's functions, tables and columns. Columns are suggested before the `FROM` clause is written.
- Change handling: Passes every CodeMirror change straight to `onChange`. Do not add a second, delayed `onChange` call: it lands after newer keystrokes and rewinds the editor.
- Shortcuts call `onRun` and `onSave`; `TabbedWorkbench` repeats them for the rest of the query page.
- Errors: `errorMarker` underlines the position DuckDB reported (`locateError` in `lib/sqlText.ts`).
- Theme and fonts: `@codemirror/theme-one-dark` in dark mode, with 14px mono (`--font-jetbrains-mono`); surfaces are transparent (`editor/brandTheme.ts`).
- Basic features: Line numbers, fold gutter, bracket matching, close brackets, and autocompletion enabled; drop cursor disabled; selection match highlight disabled for performance.

Notes

- Query execution: The editor itself does not run queries. `useQueryRunner` runs them through `executeScript` in `lib/durableOperations`.

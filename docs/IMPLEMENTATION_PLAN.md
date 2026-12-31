# HomeBench Modernization Implementation Plan

## Program Metadata

| Field | Value |
| --- | --- |
| Program | HomeBench modernization |
| Mode | Chromium-first, client-only, multi-tab retained |
| Status | Active |
| Last Updated | 2026-12-31 (H11 and H24 to H27 confirmed on the live site, H28 added) |
| Owner | Implementation agent |
| Canonical Tracking | This file is the source of truth for rollout status and commit mapping |

## Status Legend

- `planned`: scoped and ready for implementation.
- `in_progress`: currently being implemented.
- `blocked`: cannot proceed due to dependency or external constraint.
- `merged`: implemented, validated, and merged.

## Branch Policy

All work is done directly on `main`. Do not create feature branches.

## Commit Tracking Protocol

1. Implement exactly one feature row per commit unless the row explicitly allows split commits.
2. Commit message convention: `type(<feature-id>): <summary>`.
4. Run the row-specific CLI validation command(s) from the `Validation` column.
5. Stop and ask the user how they want browser verification run in Charm Crush editor.
6. Provide browser test steps for that feature (route, setup, actions, expected result).
7. Wait for user confirmation on browser verification outcome.
8. After user confirmation, commit and update that row's `Status` and `Commit SHA` (short SHA, e.g., `a1b2c3d`).
9. If a feature is partially complete, keep `Status` as `in_progress` and record interim SHAs in `Notes`.
10. If blocked, set `Status` to `blocked` with an actionable blocker statement in `Notes`.

## Charm Crush Browser Verification Gate

Use this mandatory handoff prompt for every feature before marking it `merged`:

`Feature <ID> is ready for browser verification in Crush. Choose: (1) you run steps and report, (2) I run and report, (3) adjust steps first.`

Do not skip this gate for implementation features. Existing rows marked `merged` before this policy can remain as-is.

## High-Priority Feature Tracker

| Feature ID | Workstream | Priority | Status | Planned Commit Message | Commit SHA | Depends On | Validation | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| H00 | **CRITICAL BUG**: Recovery state machine falsely claims success when running in degraded in-memory mode | Critical | merged | `fix(H00): recovery state machine must distinguish in-memory fallback from true OPFS recovery` | 59fa26b | None | `npm run typecheck && npm run lint && npm test` | Fixed false-success bug. Blocks attemptRecovery() in fallback mode. |
| H01 | Runtime capability contract and compatibility modes (`full`/`degraded`/`unsupported`) | High | merged | `feat(H01): add runtime capability detection and compatibility mode contract` | b532735 | None | `npm run typecheck && npm run lint` | Surface capability mode in context and settings UI. |
| H02 | DuckDB runtime config single source of truth (version + asset paths + preload alignment) | High | merged | `feat(H02): unify duckdb runtime config and asset path wiring` | 98592c7, a96852b | H01 | `npm run typecheck && npm run lint && npm run build` | Reopened: DuckDB asset version drift after lockfile update (`@duckdb/duckdb-wasm` resolved to 1.32.0 while runtime config remains 1.29.1-dev269.0). Pinned `@duckdb/duckdb-wasm` to exactly 1.29.1-dev269.0 so that the copied assets match the runtime config. Confirmed by the user on the live site. |
| H03 | Multi-tab transport re-architecture (typed protocol, real client routing, resilient failover) | High | merged | `feat(H03): typed multi-tab protocol with discriminated unions` | a059344, 96f66d3 | H01, H02 | `npm run typecheck && npm run lint && npm test` | Reopened: typed protocol definitions exist, but runtime messaging never used them. Replaced by the discriminated unions in `lib/multitab/types.ts`, which every message is checked against; `protocol.ts` is removed. Leadership is a Web Lock with explicit handover. Confirmed by the user on the live site. |
| H04 | Non-destructive durability and corruption recovery state machine | High | merged | `feat(H04): implement staged non-destructive recovery workflow` | 5d674ee, a96852b | H00, H03 | `npm run typecheck && npm run lint && npm test` | Reopened: `attempt_opfs_recovery` currently deletes `homebench.db` in addition to WAL files, violating non-destructive recovery expectations and current UI wording. Fixed: recovery reopens the database and drops only a write-ahead log that cannot be applied. The root cause, DuckDB-WASM never clearing that log, is fixed in `lib/duckdb.worker.ts`. Confirmed by the user on the live site. Later: 9681a4f offers `Reopen Saved Data` right away, which the banner asked for but only showed after diagnostics. |
| H05 | Memory budget manager and large-data guardrails for 4GB WASM constraints | High | in_progress | `feat(H05): add memory budget manager and large dataset guardrails` | 2db8eba | H01, H02 | `npm run typecheck && npm run lint && npm test` | Reopened: warning zone threshold is unreachable (`WARNING` equals `CRITICAL`) and `requiresConfirmation` results are not enforced in upload UX. |
| H06 | Experimental threading support behind strict capability gates | High | merged | `feat(H06): gate experimental threading behind verified prerequisites` | 8eb396f | H01, H02 | `npm run typecheck && npm run lint` | Require COOP/COEP and clean fallback when unavailable. Browser verified: EH bundle selected in local dev (no headers), COI threading enabled in production with headers. Since restricted to browsers without OPFS: threads cannot share the file handles of the saved database, so it could not be opened again after a reload. Removed in d13206c: this build cannot load extensions. |
| H07 | Remote data/CORS preflight UX and actionable error mapping | High | merged | `feat(H07): add remote source preflight checks and cors-focused error guidance` | 5f3add7, 96f66d3 | H01 | `npm run typecheck && npm run lint && npm test` | Reopened: preflight currently treats failed/non-OK `HEAD` as hard failure with no GET fallback, causing false negatives on servers that allow GET but not HEAD. Replaced by a direct GET in `lib/dataImport.ts` that explains CORS failures. Confirmed by the user on the live site. |
| H08 | Unified JSON ingest/object-size policy and preflight checks | High | planned | `feat(H08): centralize json ingest limits and preflight validation` | pending | H05, H07 | `npm run typecheck && npm run lint && npm test` | Replace scattered `maximum_object_size` logic with shared policy helpers. |
| H09 | SQL identifier/literal safety hardening in generated SQL paths | High | planned | `feat(H09): harden sql composition with safe identifier and literal handling` | pending | H08 | `npm run typecheck && npm run lint && npm test` | Prioritize upload/schema-generation paths and metadata queries. |
| H10 | Test harness repair and modernization (Vitest alias + stale test updates) | High | merged | `fix(H10): repair vitest alias resolution and update stale tests` | 46cb248 | H03, H04 | `npm test` | Fixed `@/` path alias in vitest.config.ts, updated stale test mocks and assertions. |
| H11 | CI pipeline enforcement for `typecheck`, `lint`, `test`, and `build` | High | merged | `ci(H11): run all checks and browser tests for every push` | c7aefdb | H10, H24 | Run green on GitHub | Also runs the browser tests, on the build of the same commit. Commits go straight to `main`, so a failing run is a warning and blocks nothing. Confirmed by the user. |
| H12 | Build reproducibility in restricted networks (font strategy and deterministic build behavior) | High | merged | `build(H12): give the same files for the same commit, and say which one it is` | 3450b24 | H02 | `npm run build` in two folders, and without network | So that anyone can check that the live site is the code on GitHub: `npm run verify:site` compares all files, and Settings names the commit. Builds differed by a random ID and by the folder of the project. Verified with Node 22 and 26 in different folders; without network once the extensions of DuckDB are there. GitHub builds twice and compares. Live since 2026-12-31: all files were the same as those of the build. Confirmed by the user on the live site. |
| H13 | Agent testing dataset and query samples for automated browser verification via MCP | High | merged | `feat(H13): add sample datasets and queries for agent-driven browser testing` | ed11415 | None | `npm run typecheck && npm run lint` | Sample CSV/JSON files and reference queries committed for agent-driven browser testing via Chrome DevTools MCP. |
| H14 | **BUG**: SQL editor Tab key inserts tab at line start instead of at cursor position or triggering autocomplete | High | merged | `fix(H14): correct tab key behavior in SQL editor to insert at cursor or trigger autocomplete` | b2a02a6, a96852b | None | `npm run typecheck && npm run lint` | Implemented and browser-smoke verified (autocomplete + cursor insertion). Confirmed by the user on the live site. |
| H15 | Engine download: compressed, once, and cached | High | merged | `perf(H15): compress the duckdb engine when deploying` | b403fb6 | H02 | `npm run typecheck && npm run lint && npm run build` and `npx cdk synth` in `infra/` | CloudFront compresses files of up to 10 MB, so the 33.5 MB engine was sent as is. Measured on the live site: 67 MB per visit, because the page and its worker each downloaded a file the browser did not cache. Compressed with Brotli it has 4.9 MB. Also removes a second compilation of the engine that made nothing faster. On the live site, a first visit now transfers 5.5 MB instead of 67.7 MB, and a repeat visit about 8 KB. Confirmed by the user on the live site. |
| H16 | Exports and database download from every tab | High | merged | `feat(H16): export results and download the database from any tab` | 092c46c | H03 | `npm run typecheck && npm run lint && npm test` | Client tabs get the exported file from the leader with a `read_file` request. The database file could always be read by every tab. Confirmed by the user on the live site. |
| H17 | Dashboard of saved charts | High | merged | `feat(H17): add a dashboard of saved charts` | 9ad76a5, 89072b7 | None | `npm run typecheck && npm run lint && npm test` | Charts were lost with a reload. They can now be kept on a dashboard that draws them from the current data. Tabs tell each other about changes, so it also follows edits made in another window. Includes suggestions for a whole table, a chart type for single numbers, and export as one web page. Adds a table to IndexedDB (version 3), which keeps saved queries. Confirmed by the user on the live site. Later: 889115e leaves out the exact value below a number that is not shortened, and 89072b7 keeps changes made while a chart is being added. |
| H18 | Query page: results per tab, tabs per window, full height | High | merged | `feat(H18): give every query tab its own results and window` | 25b1cbf, 5bb8a56 | H03 | `npm run typecheck && npm run lint && npm test` | Results appeared below whichever tab was open, and windows overwrote each other's tabs. Tabs run side by side now, and long queries are announced when they finish out of sight. Saved queries are updated in place; deleting one or clearing the history can be undone. Tabs saved by earlier versions are taken over. Confirmed by the user on the live site. Fixed since then: ENUM columns showed their values as NULL (5bb8a56). |
| H19 | Results: whole rows, columns, tables from results, Excel | High | merged | `feat(H19): show whole rows and columns, save results as tables, export to Excel` | 315d581 | H18 | `npm run typecheck && npm run lint && npm test` | Replaces the raw output of `SUMMARIZE` by counts and distributions over all rows. A failing part of the page no longer takes the rest along. Confirmed by the user on the live site. |
| H20 | Import: workbooks, local number formats, adjusting, combining | High | merged | `feat(H20): read workbooks and formatted numbers, adjust imports, combine files` | 2f6b76a, 077a3f9 | None | `npm run typecheck && npm run lint && npm test` | Only the first sheet of a workbook was imported, and ordinary workbooks (a title above the data, an empty first cell) lost columns or failed. Numbers like `1.168,38` stayed text. Verified against LibreOffice as an independent reader and writer. Confirmed by the user on the live site. |
| H21 | Editing tables: names, types, columns | High | merged | `feat(H21): edit the names and types of tables and columns` | 5d88b46, 957ab87 | H17, H20 | `npm run typecheck && npm run lint && npm test` | All changes in one transaction. The charts of the table follow. Confirmed by the user on the live site. |
| H22 | Data safety: backup of everything, protected storage, reliable deletion | High | merged | `feat(H22): back up everything, protect and delete data reliably` | f76921b, 2ae7162 | H03, H16 | `npm run typecheck && npm run lint && npm test` | The database download left out saved queries and the dashboard, and nothing asked the browser to keep the data when the disk is full. Deleted tables kept their space until some later change. f76921b fixes a window that stayed cut off from the database when it asked for it while the database moved to another window. Confirmed by the user on the live site. |
| H23 | Search with Ctrl+K, and focus after dialogs | Medium | merged | `feat(H23): find tables, columns, queries and actions with Ctrl+K` | fa7875a, 3d07e5a | H18 | `npm run typecheck && npm run lint && npm test` | Dialogs opened from code left the focus nowhere when they closed, so typing went on only after a click into the editor. Confirmed by the user on the live site. |
| H24 | Browser tests of the main flows in Chromium, Firefox and WebKit | High | merged | `test(H24): run the main flows in Chromium, Firefox and WebKit` | 2d25654 | H10 | `npm run build && npm run test:browser` | The same flows in each browser, on the production build. They also fail for messages in the console and requests to other servers. Found on the way: replacing several lines with an input method garbled the SQL in Firefox, and scatter charts stayed empty without WebGL. Confirmed by the user on the live site. |
| H25 | DuckDB 1.4.3, with its extensions from the own site | High | merged | `feat(H25): run on DuckDB 1.4.3, and need no other server` | bd1a97e | H02, H15 | `npm run typecheck && npm run lint && npm test && npm run test:browser` | JSON, Parquet, Excel and time zones were loaded from `extensions.duckdb.org`. `now() - INTERVAL 7 DAY` failed until something else had loaded time zones, and times were an hour off for half of the year. Newer builds of DuckDB-WASM lose data; `lib/README.md` says what to wait for. Confirmed by the user on the live site. Fixed since then: browsers that cannot store files ran the build with threads, which could not read JSON, Excel or Parquet (d13206c). |
| H26 | Deploys that do not break open windows | High | merged | `fix(H26): keep the files of earlier versions on the server` | 3239e31 | H15 | `npx tsc --noEmit` and `npx cdk diff` in `infra/` | A deploy deleted files that open windows had not loaded yet. The page went online before the engine, and a missing file is answered with the page, which browsers could have kept as the engine for a year. A second visit now takes 2 requests instead of 22. Checked during the deploy of 2026-12-31: a window of the old version went on working and loaded files that the new version no longer has. Confirmed by the user on the live site. |
| H27 | Dashboard filters, also by clicking on charts | High | merged | `feat(H27): filter all charts of the dashboard at once` | 5b97bed, 8d27a03 | H17 | `npm run typecheck && npm run lint && npm test && npm run test:browser` | Filters limit the source of a chart, so its time steps and limits follow. The unit tests compare every mark of every chart type with the rows its filter leaves. Confirmed by the user on the live site. |
| H28 | Pages that were left but still hold the database | Medium | merged | `fix(H28): start right away when a page that was left still holds the database` | 6d2af9b, cf82250 | H03 | `npm run typecheck && npm run lint && npm test && npm run test:browser` | Chromium keeps a page that was left in memory, with its lock on the database. Typing the address again got the lock after 20 ms, but went on waiting 5 s for an answer of that page: 1.4 s instead of 5.4 s now, measured on the live site on 2026-12-31. With a second window open, the first query there failed with `Run it again`, and now it takes over by itself. When and how the database is opened stays the same. Confirmed by the user on the live site. |
| H29 | Setting that blocks other servers | Medium | in_progress | `feat(H29): block all other servers on request` | a9428f4 | H25 | `npm run typecheck && npm run lint && npm test && npm run test:browser` | The browser enforces it with a content security policy. In all three browsers, the policy of a page has no effect on a normal worker, so queries would have got through. Workers that come from a blob follow it. The tests count what reaches a real second server. Tried on the live site next to a window of the version before, which ran the queries: it reloaded, and both windows blocked. |
| H30 | Deploys by GitHub, with signed files | Medium | merged | `ci(H30): let GitHub build, sign and deploy the site` | 9ad80b2, 8d208e4 | H11, H12 | A deploy, and `gh attestation verify` for a file of the site | The workflow runs all checks and uploads the files they were run on. Its role in AWS can only list and upload the files of the site, and only on `main`. Replaces the uploads of the CDK app. Tried on 2026-12-31: the signatures name the commit and the workflow, and a changed page is rejected. Confirmed by the user, who started a deploy with the button. |

## Lower-Priority Improvement Tracker

| Feature ID | Workstream | Priority | Status | Planned Commit Message | Commit SHA | Depends On | Validation | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| L01 | AG Grid CSS/theme consolidation and number formatting cleanup | Low | planned | `chore(L01): remove duplicate ag-grid theme imports and normalize number formatting` | pending | H10 | `npm run typecheck && npm run lint` | Keep one primary theme path and align dark/light strategy. |
| L02 | Logging consistency and console cleanup | Low | planned | `chore(L02): standardize logger usage and remove ad-hoc console calls` | pending | H10 | `npm run lint` | Keep user-facing error behavior unchanged. |
| L03 | `any`-to-typed migration in runtime-critical paths | Low | planned | `refactor(L03): reduce any usage in multitab recovery and visualization pathways` | pending | H03, H04 | `npm run typecheck && npm run lint` | Focus on interfaces and protocol payload typing first. |
| L04 | Dead code and stale documentation claim cleanup | Low | planned | `chore(L04): remove stale claims and clean dead or duplicate documentation paths` | pending | H10 | `npm run lint` | Resolve docs-vs-runtime mismatches explicitly. |
| L05 | Diagnostics UX polish (export snapshot + guided steps) | Low | planned | `feat(L05): improve diagnostics export and guided troubleshooting flow` | pending | H04 | `npm run typecheck && npm run lint && npm test` | Keep privacy-first local-only diagnostics output. |
| L06 | Query hints pipeline reconciliation (fully wire up or remove) | Low | planned | `refactor(L06): reconcile query hints pipeline with runtime behavior` | pending | H10 | `npm run typecheck && npm run lint && npm test` | Avoid claiming optimizations that are not active in UI. |
| L07 | Accessibility/interaction polish in settings, export, and error flows | Low | planned | `feat(L07): improve accessibility and interaction polish for settings and export flows` | pending | H01 | `npm run lint` + manual keyboard checks | Focus on keyboard flow, aria labeling, and error affordances. |

## Browser Test Matrix (Per Feature)

Each row below is the minimum browser verification script to provide to the user in Crush.

### High Priority

| Feature ID | Browser Test Script |
| --- | --- |
| H00 | Route: `/` -> Query Editor. Actions: (1) Create table with large INSERT to ensure WAL file exists, (2) Forcibly kill browser/tab during query execution, (3) Reopen app. Expected: Recovery UI shows accurate state (degraded/in-memory mode), does NOT claim "recovery successful" when OPFS is inaccessible, offers actual OPFS recovery options (delete corrupt WAL, reconnect) or backup export. |
| H01 | Route: `/` -> Settings. Actions: inspect runtime capability mode and unavailable-feature messaging. Expected: mode shows `full`/`degraded`/`unsupported` with clear reason text. |
| H02 | Route: `/` (hard reload). Actions: open DevTools Network and inspect DuckDB worker/WASM asset paths and versions. Expected: all runtime assets resolve from one versioned base path with no mismatched literals. |
| H03 | Route: `/` in two tabs. Actions: run read query in both tabs, run write in leader tab, observe client behavior during leader refresh. Expected: typed protocol routing works, client reconnects, no silent hangs. |
| H04 | Route: `/` + Settings -> Storage. Actions: simulate interrupted write/upload, then trigger recovery path. Expected: staged recovery guidance appears, no automatic OPFS wipe, user explicitly chooses destructive reset if needed. |
| H05 | Route: `/` -> Upload + query results. Actions: import large dataset and monitor memory panel/guardrails. Expected: clear warning/block behavior before crash-risk size; JS heap and DuckDB/WASM limits are clearly distinguished. |
| H06 | Route: `/` -> Settings/diagnostics. Actions: run in context without COOP/COEP or SAB, then with prerequisites enabled. Expected: threading stays gated when prerequisites missing and cleanly enables only when requirements pass. |
| H07 | Route: `/` -> remote data flow. Actions: test remote source with valid CORS and failing CORS. Expected: preflight guidance explains CORS requirements and gives actionable remediation text. |
| H08 | Route: `/` -> upload JSON/JSONL. Actions: test object sizes below/above policy thresholds. Expected: unified preflight handling, consistent `maximum_object_size` behavior, and user-facing explanation before failure. |
| H09 | Route: `/` -> upload/schema/query builder flows. Actions: use table/column/file names with quotes/special chars and run generated SQL paths. Expected: identifiers/literals are safely quoted/escaped and queries remain valid. |
| H10 | Route: `/` basic smoke test after test harness fixes. Actions: run core UI flows (upload, query, export) and verify no regressions while `npm test` passes. Expected: browser behavior unchanged except intended fixes. |
| H11 | Route: the `Actions` page of the repository. Actions: open the run of the latest commit. Expected: four green jobs, one with types, lint, unit tests and build, and one per browser. A failed browser test leaves a report to download. |
| H12 | Route: `/` -> Settings. Actions: (1) follow the link of the version at the bottom, (2) build that commit in a new clone and run `npm run verify:site`. Expected: GitHub shows the commit; all files are the same. |
| H13 | Route: `/` -> Upload sample file from `test/samples/`. Actions: agent loads sample CSV/JSON via file upload, runs reference query, verifies results. Expected: sample data loads correctly, query returns expected rows, results display in grid. |
| H14 | Route: `/` -> Query Editor. Actions: (1) Type `SEL` then press Tab (expect autocomplete), (2) Position cursor mid-line and press Tab (expect indent at cursor), (3) Press Tab on empty line (expect indent). Expected: Tab inserts indent at cursor position or triggers autocomplete, NOT at line start. |
| H15 | Route: `/` on the deployed site. Actions: open DevTools Network with an empty cache, load the page, then reload it. Expected: `duckdb-eh.wasm` has `content-encoding: br` and transfers about 5 MB once; the reload reads it from the disk cache. |
| H16 | Route: `/` in two tabs. Actions: in the second tab, run a query and export it as CSV, Parquet and JSON, then choose Settings -> Backup. Expected: the files contain all rows of the query, and the database file opens in DuckDB with all tables. |
| H17 | Route: `/` -> Dashboard. Actions: (1) load the sample data and choose `Add charts for sample_sales`, (2) drag, resize, remove and undo, (3) edit a chart and save the changes, (4) change rows with SQL in a second window, (5) drop the table and return, (6) reload, (7) export and open the file. Expected: four numbers and five charts; changes are kept in all tabs; the dashboard follows without a click; without the table they say what is missing; the exported page shows the same charts. |
| H18 | Route: `/` -> Query Editor. Actions: (1) run a long query, open a second tab and run another, (2) switch between them and to another page until the first one finishes, (3) open a second window and write a query there, (4) reload both, (5) close one and reload the other. Expected: every tab shows its own result; a notice says when the long query is done; no window changes the tabs of the other; the tabs of the closed window come back. |
| H19 | Route: `/` -> Query Editor. Actions: (1) run `SELECT * FROM sample_sales`, open a row and step through others, (2) switch to `Columns`, (3) `Save as table`, (4) export as Excel and open the file. Expected: values in full next to the grid; ranges and distributions of all rows; the table appears in the schema; Excel opens the file without a warning. |
| H20 | Route: `/` -> Import Data. Actions: (1) import `test/samples/budget.xlsx`, (2) choose `Adjust` for `budget_Actuals` and change a type, (3) import two CSV files with the same columns and combine them, (4) import one of them again. Expected: one table per sheet with numbers and dates; the sample follows; one table with `source_file`; its rows are replaced, not doubled. |
| H21 | Route: `/` -> Query Editor, with a chart of `sample_sales` on the dashboard. Actions: in the menu of the table choose `Edit names and types`, rename the table and the column of the chart, turn `units` into text, and save. Expected: the schema shows the new names, and the chart still works. |
| H22 | Route: `/` -> Settings. Actions: (1) download a backup, (2) `Delete` -> `Everything` with a second window open, (3) import the backup. Expected: both windows start afresh; tables, views, saved queries, charts and query tabs are back. |
| H23 | Route: `/`. Actions: press Ctrl+K on any page, type part of a table, column, query or action, and press Enter. Then save a query with Ctrl+S and go on typing. Expected: the choice opens; the cursor is back in the editor after the dialog. |
| H24 | None, these are the tests: `npm run build && npm run test:browser`. Expected: all pass. Those about pages kept in memory are skipped in Firefox and WebKit. |
| H25 | Route: `/` with data from before the upgrade. Actions: (1) check that all tables are there and change one, (2) run `SELECT now() - INTERVAL 7 DAY` in a new window, (3) import a JSON, a Parquet and an Excel file with DevTools Network open, (4) import an older backup. Expected: everything is still there after a reload; the query works at once; no request goes to another server. |
| H26 | Route: `/`, open during a deploy. Actions: after the deploy, open the pages that were not used before, such as Visualization and Dashboard. Then reload twice. Expected: all pages load without an error; the second reload takes two requests. |
| H27 | Route: `/` -> Dashboard, with the charts for the sample data. Actions: (1) click a bar, then Ctrl+click another one, (2) choose `Filter` -> `order_date` -> `Last 3 months`, (3) click a point of the line chart, (4) reload, (5) export the page, (6) `Clear all`. Expected: all charts follow, and the clicked one marks what was chosen; the filters are still there after the reload; the exported page names them. |
| H28 | Route: `/` in Chrome. Actions: (1) go to another site in the same tab, then type the address of the app again, (2) open a second window, and go to another site in the first one, (3) run a query in the second one. Expected: it is ready as fast as after a reload, with the data of before; the second window says `Stored in this browser` within a few seconds, and its first query works. |
| H29 | Route: `/`, in two windows. Actions: (1) turn on `Settings` -> `Block other servers`, (2) import a file, (3) run a query that reads a URL in both windows, with DevTools Network open, (4) turn it off and repeat the query. Expected: both windows reload and say `Other servers blocked`; the file is imported; the query fails and says why, and no request goes out; it works again at the end. |
| H30 | GitHub -> Actions -> Deploy. Actions: (1) `Run workflow` on `main`, (2) wait for it, then open the site and look at the version in Settings, (3) check a file as described in `README.md`. Expected: the run is green; the version is the latest commit of `main`; the signature is valid. |

### Lower Priority

| Feature ID | Browser Test Script |
| --- | --- |
| L01 | Route: `/` -> Query results grid. Actions: inspect AG Grid theming in light/dark and numeric formatting. Expected: single consistent theme path and normalized number display. |
| L02 | Route: `/` full usage flow. Actions: run common tasks and inspect console logging output. Expected: logger is consistent, no noisy ad-hoc console spam, user-visible behavior unchanged. |
| L03 | Route: `/` multi-tab + visualization paths. Actions: exercise reconnect/recovery and chart flows that previously used `any`-heavy payloads. Expected: behavior stable with no runtime type-shape regressions. |
| L04 | Route: `/` + docs review. Actions: follow documented behavior and verify app matches docs in UI/runtime. Expected: stale claims removed and docs align with actual behavior. |
| L05 | Route: `/` -> diagnostics/troubleshooting UI. Actions: trigger diagnostics export and follow guided recovery steps. Expected: clear local-only diagnostic output and actionable guided flow. |
| L06 | Route: `/` -> SQL editor/query hints. Actions: run complex and simple queries and inspect hint pipeline output. Expected: hints shown only when truly active/accurate, no misleading optimization claims. |
| L07 | Route: `/` -> Settings/export/error dialogs. Actions: keyboard-only navigation (Tab/Shift+Tab/Enter/Escape) and screen-reader label checks. Expected: focus order, labels, and error affordances meet accessibility expectations. |

## H00: Critical Bug Detail - Recovery State Machine False Success

### Summary

The recovery state machine (implemented as part of H04) falsely claims "Recovery Successful" when the database has actually fallen back to in-memory mode with no access to OPFS data. This misleads users into believing their data is safe when it has been lost.

### Reproduction Steps

1. Start with a working database containing tables (e.g., `employees` table)
2. Execute a large INSERT/CREATE TABLE that writes to WAL:
   ```sql
   CREATE TABLE wal_break_test AS
   SELECT range as id, random() as val
   FROM range(5000000);
   ```
3. **During execution**, forcibly close the browser tab (simulating crash/interruption)
4. Reopen the app at `http://localhost:3000`

### Observed Behavior (BROKEN)

| Step | What happens | Why it's wrong |
|------|--------------|----------------|
| 1 | WAL conflict detected on startup | Correct - WAL replay fails |
| 2 | Recovery state machine triggered | Correct |
| 3 | App falls back to in-memory database | Correct (app stays functional) |
| 4 | User sees "Database Issue Detected" banner | Correct |
| 5 | User clicks "Run Diagnostics" | Correct |
| 6 | Diagnostics check **in-memory** DB | **WRONG** - should check OPFS |
| 7 | In-memory DB works → shows "Recovery Successful" | **WRONG** - OPFS still broken |
| 8 | Diagnostics shows "Tables: 0" | Misleading - checked wrong DB |
| 9 | User dismisses, continues working | **DATA LOSS** - original tables gone |
| 10 | Status bar shows "OPFS: Error: No write access" | Contradicts "recovery successful" |

### Root Cause

The recovery flow in `duckdbManager.ts:228-282` catches WAL errors and falls back to in-memory mode, but the recovery state machine's `runDiagnostics()` method checks the **currently active** database (in-memory) instead of attempting to diagnose the **OPFS database** that failed.

```typescript
// recoveryStateMachine.ts:251-259 - WRONG
const manager = DuckDBManager.getInstance();
// This checks the in-memory fallback DB, not the broken OPFS DB!
await manager.executeQuery('SELECT 1', [], 'ro');
```

### Expected Behavior

| State | What should happen |
|-------|-------------------|
| WAL conflict detected | Show "Database Issue Detected" with error details |
| In-memory fallback active | Clearly indicate "Running in degraded mode - data not persisted" |
| Diagnostics | Attempt to open OPFS separately, report its status |
| If OPFS recoverable | Offer: (1) Delete corrupt WAL and retry, (2) Export backup from WAL-corrupted state, (3) Full reset |
| If OPFS unrecoverable | Offer: (1) Export any salvageable data, (2) Full reset with confirmation |
| Never | Claim "recovery successful" when OPFS is inaccessible |

### Files Requiring Changes

| File | Changes needed |
|------|----------------|
| `lib/recoveryStateMachine.ts` | Track `isInMemoryFallback` state; run diagnostics against OPFS directly; fix state transitions |
| `lib/duckdbManager.ts` | Report fallback status to state machine; expose method to attempt OPFS recovery |
| `components/RecoveryStatus.tsx` | Show accurate state for fallback mode; display "degraded" indicator |
| `contexts/DuckDBContext.tsx` | Expose `isInMemoryFallback` flag |

### Acceptance Criteria

- [ ] When app falls back to in-memory mode, UI clearly shows "Degraded Mode" with explanation
- [ ] "Run Diagnostics" checks OPFS status separately from in-memory DB status
- [ ] "Recovery Successful" only shown when OPFS is actually working with write access
- [ ] User can attempt OPFS-specific recovery (delete WAL, reconnect) from the recovery UI
- [ ] "Export Backup" attempts to export from OPFS if possible, with clear error if not
- [ ] Screenshots: `docs/h04-browser-verification-3-recovery-state.png` shows the bug in action

## Execution Order

1. **H00 (CRITICAL)** -> Fix false-success bug before any other work.
2. H01 -> H02 -> H03 -> H04 -> H05 -> H10 -> H11.
2. H06 can proceed after H01 and H02.
3. H07 and H08 can begin after H01; H08 should follow H05 for memory policy alignment.
4. H09 should follow H08.
5. H12 should follow H02 and finalize after build-path changes settle.
6. Lower-priority features (`L01`-`L07`) can be batched after H10 unless explicitly needed earlier.

## Definition of Done (Per Feature)

A feature row can only move to `merged` when all are true:

1. Code/docs for that row are implemented.
2. Validation command(s) in `Validation` pass (or justified exception is documented in `Notes`).
3. Browser verification steps were provided and user-confirmed in Charm Crush workflow.
4. Commit SHA is recorded in the row.
5. Dependent docs are updated if behavior or expectations changed.

## Standard Validation Commands

- `npm run typecheck`
- `npm run lint`
- `npm test`
- `npm run build`

Run the subset required by each feature row, then update its status + SHA.

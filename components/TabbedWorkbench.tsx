'use client';

import React, { useState, useCallback, useMemo, useRef, Suspense } from 'react';
import dynamic from 'next/dynamic';
import Image from 'next/image';
import { Download, LayoutDashboard, ChartColumn, Moon, Plus, Search, Settings, Sun, Upload } from 'lucide-react';
import { useDuckDB } from '@/contexts/DuckDBContext';
import { useDataImport, type ImportJob } from '@/hooks/useDataImport';
import { useLiveQuery } from '@/hooks/useLiveQuery';
import { useQueryRunner, type QueryRun, type ResultView } from '@/hooks/useQueryRunner';
import { useQueryTabs, type QueryToOpen } from '@/hooks/useQueryTabs';
import { useSchemaCatalog } from '@/hooks/useSchemaCatalog';
import { downloadBackup } from '@/lib/backup';
import { confirmAction } from '@/lib/confirm';
import { countChartsOf, followRename } from '@/lib/dashboardStore';
import { dropTable, watchForReset } from '@/lib/deleteData';
import { logger } from '@/lib/logger';
import { tableNameFor } from '@/lib/dataImport';
import { protectStorageQuietly } from '@/lib/persistentStorage';
import { addQueryToHistory, getAllQueries, updateQuery, type SavedChart } from '@/lib/queryStore';
import type { CatalogTable } from '@/lib/schemaCatalog';
import { formatIdent, isReadStatement, isSubquery, quoteIdent, splitStatements, statementKeyword } from '@/lib/sqlText';
import { toast } from '@/lib/toast';
import { formatDuration, formatRowCount, toErrorMessage } from '@/lib/utils';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/Tabs';
import { Button } from '@/components/ui/Button';
import { ConfirmDialog } from './ConfirmDialog';
import { EditTableDialog } from './EditTableDialog';
import { ErrorBoundary } from './ErrorBoundary';
import { exportWithNotice } from './ExportButton';
import { FileDropOverlay } from './FileDropOverlay';
import { InstrumentPanel } from './InstrumentPanel';
import { QueryWorkspace } from './QueryWorkspace';
import { SaveQueryDialog } from './SaveQueryDialog';
import { SaveTableDialog } from './SaveTableDialog';
import { SearchDialog, type SearchAction } from './SearchDialog';
import type { TableActions } from './SchemaExplorer';
import type { RunTarget, SQLEditorHandle } from './SQLEditor';
import { Toaster } from './Toaster';
import type { ChartState } from './Visualization';

// Dynamic imports for heavy components - loaded only when needed
const FileUploader = dynamic(() => import('./FileUploader').then(mod => ({ default: mod.FileUploader })), {
  loading: () => <div className="animate-pulse stable-skeleton-uploader" />
});

const DataPreview = dynamic(() => import('./DataPreview').then(mod => ({ default: mod.DataPreview })), {
  loading: () => <div className="animate-pulse stable-skeleton-preview" />
});

const SettingsModal = dynamic(() => import('./SettingsModal').then(mod => ({ default: mod.SettingsModal })), {
  ssr: false,
  loading: () => null
});

const RecoveryStatus = dynamic(() => import('./RecoveryStatus').then(mod => ({ default: mod.RecoveryStatus })), {
  ssr: false,
  loading: () => null
});

const Visualization = dynamic(() => import('./Visualization').then(mod => ({ default: mod.Visualization })), {
  loading: () => <div className="animate-pulse stable-skeleton-visualization" />
});

const Dashboard = dynamic(() => import('./Dashboard').then(mod => ({ default: mod.Dashboard })), {
  loading: () => <div className="animate-pulse stable-skeleton-visualization" />
});

type Page = 'upload' | 'query' | 'visualization' | 'dashboard';

/** On large screens each page scrolls below the header, which stays in view */
const PAGE_CLASSES = 'min-h-0 flex-1 px-6 py-4 lg:overflow-y-auto';

/** Queries that take longer than this are announced when they finish out of sight */
const LONG_QUERY_MS = 3000;

const firstRowsSql = (tableName: string) => `SELECT *\nFROM ${formatIdent(tableName)}\nLIMIT 100;`;

export const TabbedWorkbench: React.FC = () => {
  const { error: dbError, setTyping } = useDuckDB();
  const catalog = useSchemaCatalog();
  const { refresh: refreshCatalog } = catalog;
  const queryTabs = useQueryTabs(setTyping);
  const { activeTab, edit: editTab, open: openTab, update: updateTab } = queryTabs;
  const savedQueries = useLiveQuery(getAllQueries);
  const [page, setPage] = useState<Page>('query');
  const [hasSelection, setHasSelection] = useState(false);
  const [latestQuery, setLatestQuery] = useState<string | null>(null);
  const [chart, setChart] = useState<ChartState>({ source: null, config: null });
  const [previewTable, setPreviewTable] = useState<string | null>(null);
  const [isSaveDialogOpen, setIsSaveDialogOpen] = useState(false);
  const [sqlForTable, setSqlForTable] = useState<string | null>(null);
  const [tableToEdit, setTableToEdit] = useState<CatalogTable | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  // Default values that are the same on server and client to avoid hydration mismatches
  const [modifierKey, setModifierKey] = useState('Ctrl+');
  const [theme, setTheme] = useState<'light' | 'dark'>('dark');
  const [useWebGL, setUseWebGL] = useState<boolean>(true);
  const [chartRowLimit, setChartRowLimit] = useState<number>(10000);
  const [settingsHydrated, setSettingsHydrated] = useState(false);

  const hasData = catalog.tables.length > 0;
  React.useEffect(() => {
    if (hasData) protectStorageQuietly().catch((error) => logger.warn('Could not ask for persistent storage:', error));
  }, [hasData]);

  React.useEffect(() => watchForReset(() => window.location.reload()), []);

  // Load persisted settings on mount (client only) to prevent SSR/CSR mismatches
  React.useEffect(() => {
    if (/Mac|iPhone|iPad/.test(navigator.platform)) setModifierKey('⌘');
    try {
      const storedTheme = localStorage.getItem('theme');
      if (storedTheme === 'light' || storedTheme === 'dark') {
        setTheme(storedTheme);
      }
      const storedUseWebGL = localStorage.getItem('useWebGL');
      if (storedUseWebGL === 'false') setUseWebGL(false);
      const storedChartRowLimit = localStorage.getItem('chartRowLimit');
      if (storedChartRowLimit) {
        const n = parseInt(storedChartRowLimit, 10);
        if (!Number.isNaN(n)) setChartRowLimit(n);
      }
    } catch {}
    setSettingsHydrated(true);
  }, []);

  React.useEffect(() => {
    if (!settingsHydrated) return;
    const root = typeof document !== 'undefined' ? document.documentElement : null;
    if (!root) return;
    if (theme === 'dark') root.classList.add('dark');
    else root.classList.remove('dark');
    try { localStorage.setItem('theme', theme); } catch {}
  }, [theme, settingsHydrated]);

  React.useEffect(() => {
    if (!settingsHydrated) return;
    try { localStorage.setItem('useWebGL', String(useWebGL)); } catch {}
  }, [useWebGL, settingsHydrated]);

  React.useEffect(() => {
    if (!settingsHydrated) return;
    try { localStorage.setItem('chartRowLimit', String(chartRowLimit)); } catch {}
  }, [chartRowLimit, settingsHydrated]);

  const editorRef = useRef<SQLEditorHandle>(null);
  // Current values for callbacks that outlive the render they were made in
  const currentRef = useRef({ page, queryTabs });
  React.useEffect(() => {
    currentRef.current = { page, queryTabs };
  }, [page, queryTabs]);

  const handleRunFinished = useCallback((tabId: string, run: QueryRun) => {
    const finished = run.statements.slice(0, run.results.length).map(({ text }) => text);
    setLatestQuery((previous) => finished.filter(isSubquery).pop() ?? previous);
    if (!finished.every(isReadStatement)) void refreshCatalog();
    if (run.status === 'done' && !finished.every((text) => statementKeyword(text) === 'EXPLAIN')) {
      // A comment at the end of a statement must not swallow the semicolon
      const script = finished.map((text) => (/--.*$/.test(text) ? `${text}\n` : text)).join(';\n\n').trim();
      addQueryToHistory(script).catch((error) => logger.warn('Could not add query to history:', error));
    }

    const { page: currentPage, queryTabs: { tabs, activeTab: visibleTab, select } } = currentRef.current;
    const tab = tabs.find(({ id }) => id === tabId);
    const isInView = currentPage === 'query' && visibleTab.id === tabId;
    if (!tab || isInView || run.status === 'cancelled' || (run.duration ?? 0) < LONG_QUERY_MS) return;
    toast({
      variant: run.status === 'error' ? 'error' : 'success',
      title: `${tab.label} ${run.status === 'error' ? 'failed' : 'finished'} after ${formatDuration(run.duration ?? 0)}`,
      action: {
        label: 'Show',
        onClick: () => {
          setPage('query');
          select(tabId);
        }
      }
    });
  }, [refreshCatalog]);

  const runner = useQueryRunner(handleRunFinished);
  const { execute } = runner;

  const runEditor = useCallback((target: RunTarget) => {
    const source = editorRef.current?.getRunText(target);
    if (!source) return;
    void execute(activeTab.id, splitStatements(source.text).map(({ text, from, to }) => ({
      text,
      from: from + source.offset,
      to: to + source.offset
    })));
  }, [execute, activeTab.id]);

  const explainStatement = (analyze: boolean) => {
    const source = editorRef.current?.getRunText(hasSelection ? 'all' : 'statement');
    const [statement] = splitStatements(source?.text ?? '');
    if (statement) void execute(activeTab.id, [{ ...statement, text: `EXPLAIN ${analyze ? 'ANALYZE ' : ''}${statement.text}` }]);
  };

  const openQuery = useCallback((query: QueryToOpen, isRun = false, view?: ResultView) => {
    setPage('query');
    const tabId = openTab(query);
    if (isRun) void execute(tabId, splitStatements(query.sql), view);
  }, [openTab, execute]);
  const openSql = useCallback((sql: string, label?: string) => openQuery({ sql, label }), [openQuery]);

  const queryTable = useCallback((name: string) => openQuery({ sql: firstRowsSql(name), label: name }, true), [openQuery]);

  const visualizeTable = useCallback((name: string) => {
    setChart({ source: { kind: 'table', name }, config: null });
    setPage('visualization');
  }, []);

  const visualizeQuery = useCallback((query: string) => {
    setChart({ source: { kind: 'query', sql: query }, config: null });
    setPage('visualization');
  }, []);

  const newChart = useCallback(() => {
    setChart(({ source }) => ({ source, config: null }));
    setPage('visualization');
  }, []);

  const editChart = useCallback(({ id, source, config }: SavedChart) => {
    setChart({ source, config, savedId: id });
    setPage('visualization');
  }, []);

  const showDashboard = useCallback(() => setPage('dashboard'), []);

  const confirmAndDrop = useCallback(async (table: CatalogTable) => {
    const charts = await countChartsOf(table.name);
    const isConfirmed = await confirmAction({
      title: `Delete ${table.name}?`,
      description: [
        table.kind === 'view' ? 'The tables it reads stay.' : `Its ${formatRowCount(table.rowCount ?? 0)} are deleted for good.`,
        charts > 0 && `${charts === 1 ? 'A chart' : `${charts} charts`} on the dashboard will no longer work.`,
      ].filter(Boolean).join(' '),
      action: 'Delete',
    });
    if (!isConfirmed) return;
    try {
      await dropTable(table);
      toast({ variant: 'success', title: `Deleted ${table.name}` });
    } catch (error) {
      toast({ variant: 'error', title: `Could not delete ${table.name}`, description: toErrorMessage(error) });
    }
    void refreshCatalog();
  }, [refreshCatalog]);

  const tableActions = useMemo<TableActions>(() => ({
    query: queryTable,
    describe: (name) => openQuery({ sql: `SELECT *\nFROM ${formatIdent(name)};`, label: `${name} columns` }, true, 'columns'),
    visualize: visualizeTable,
    export: (name, format) => void exportWithNotice(`FROM ${quoteIdent(name)}`, format),
    edit: setTableToEdit,
    drop: (table) => void confirmAndDrop(table),
  }), [queryTable, openQuery, visualizeTable, confirmAndDrop]);

  /** Update the saved query of the visible tab, or ask for a name if it has none. */
  const saveQuery = useCallback(async () => {
    const { id, content, savedQueryId } = activeTab;
    const sql = content.trim();
    if (!sql) return;
    const saved = savedQueries?.find((query) => query.id === savedQueryId);
    if (!saved || savedQueryId === undefined) {
      setIsSaveDialogOpen(true);
      return;
    }
    try {
      await updateQuery(savedQueryId, { sql });
      toast({
        variant: 'success',
        title: `Updated “${saved.name}”`,
        action: saved.sql === sql ? undefined : {
          label: 'Save as new',
          onClick: () => {
            void updateQuery(savedQueryId, { sql: saved.sql });
            updateTab(id, { savedQueryId: undefined });
            setIsSaveDialogOpen(true);
          }
        }
      });
    } catch (error) {
      toast({ variant: 'error', title: `Could not update “${saved.name}”`, description: toErrorMessage(error) });
    }
  }, [activeTab, savedQueries, updateTab]);

  // The editor handles these itself; this covers the rest of the page, for example after clicking a result
  React.useEffect(() => {
    if (page !== 'query') return;
    const handleShortcut = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !(event.ctrlKey || event.metaKey)) return;
      if (event.target instanceof Element && event.target.closest('[role=dialog], [role=menu]')) return;
      if (event.key === 'Enter') runEditor(event.shiftKey ? 'statement' : 'all');
      else if (event.key === 's') void saveQuery();
      else return;
      event.preventDefault();
    };
    document.addEventListener('keydown', handleShortcut);
    return () => document.removeEventListener('keydown', handleShortcut);
  }, [page, runEditor, saveQuery]);

  // Before the editor, which has its own use for Ctrl+K on a Mac
  React.useEffect(() => {
    const isMac = modifierKey === '⌘';
    const handleSearchShortcut = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== 'k' || event.shiftKey || event.altKey || !(isMac ? event.metaKey : event.ctrlKey)) return;
      event.preventDefault();
      event.stopPropagation();
      // Not on top of another dialog
      if (!document.querySelector('[role=dialog], [role=alertdialog]')) setIsSearchOpen(true);
    };
    document.addEventListener('keydown', handleSearchShortcut, { capture: true });
    return () => document.removeEventListener('keydown', handleSearchShortcut, { capture: true });
  }, [modifierKey]);

  const handleImportsFinished = useCallback((jobs: ImportJob[]) => {
    const { page: currentPage, queryTabs: { activeTab: visibleTab } } = currentRef.current;
    const isWatching = currentPage === 'upload';
    for (const job of jobs) {
      if (job.status === 'error' && !isWatching) {
        toast({ variant: 'error', title: `Could not import ${job.label}`, description: job.detail, action: { label: 'Open', onClick: () => setPage('upload') } });
      }
    }
    for (const job of jobs) if (job.restored) currentRef.current.queryTabs.addAll(job.restored.tabs);
    const imported = jobs.flatMap((job) => job.tables);
    if (imported.length === 0) return;
    const [{ name, rowCount }] = imported;
    setPreviewTable(name);
    // Give an empty editor something to start from
    if (!visibleTab.content.trim()) editTab(visibleTab.id, firstRowsSql(name));
    if (isWatching) return;
    toast(imported.length === 1 ? {
      variant: 'success',
      title: `Imported ${name}`,
      description: rowCount === undefined ? undefined : formatRowCount(rowCount),
      action: { label: 'Query', onClick: () => queryTable(name) }
    } : {
      variant: 'success',
      title: `Imported ${imported.length} tables`,
      description: 'Tables with the same columns can be combined.',
      action: { label: 'Open', onClick: () => setPage('upload') }
    });
  }, [queryTable, editTab]);

  const imports = useDataImport({ onChange: refreshCatalog, onFinish: handleImportsFinished });
  const { importFiles, isReviewing } = imports;

  const handleDrop = useCallback((files: File[]) => {
    importFiles(files);
    // Files are reviewed on the import page
    if (isReviewing) setPage('upload');
  }, [importFiles, isReviewing]);

  const preview = catalog.tables.find(({ name }) => name === previewTable);
  const toggleTheme = () => setTheme(t => t === 'dark' ? 'light' : 'dark');
  const showImport = () => setPage('upload');
  const searchActions: SearchAction[] = [
    { name: 'New query', context: 'tab', icon: Plus, run: () => { setPage('query'); queryTabs.add(); } },
    { name: 'Import data', context: 'file open load url csv excel', icon: Upload, run: showImport },
    { name: 'New chart', context: 'visualization plot', icon: ChartColumn, run: newChart },
    { name: 'Dashboard', context: 'charts', icon: LayoutDashboard, run: showDashboard },
    {
      name: 'Download backup',
      context: 'save export database',
      icon: Download,
      run: () => void downloadBackup().catch((error) => toast({ variant: 'error', title: 'Could not create the backup', description: toErrorMessage(error) })),
    },
    { name: `Use the ${theme === 'dark' ? 'light' : 'dark'} theme`, context: 'mode color appearance', icon: theme === 'dark' ? Sun : Moon, run: toggleTheme },
    { name: 'Settings', context: 'options preferences delete storage', icon: Settings, run: () => setShowSettings(true) },
  ];

  return (
    // The body reserves 2.5rem for the status bar
    <div className="flex min-h-[calc(100svh-2.5rem)] w-full flex-col overflow-x-clip bg-background text-foreground lg:h-[calc(100svh-2.5rem)]">
      <Tabs value={page} onValueChange={(value) => setPage(value as Page)} className="flex min-h-0 flex-1 flex-col">
        {/* Top bar: logo + pages on left, settings on right */}
        <header className="flex h-12 shrink-0 items-center justify-between border-b border-border px-4">
          <div className="flex min-w-0 items-center gap-3">
            <Image src="/logo.webp" alt="HomeBench logo" width={24} height={24} className="hidden rounded sm:block" />
            <TabsList className="bg-transparent p-0 rounded-none">
              <TabsTrigger value="upload" className="rounded-none px-2 sm:px-3">Import<span className="hidden sm:inline">&nbsp;Data</span></TabsTrigger>
              <TabsTrigger value="query" className="rounded-none px-2 sm:px-3">Query<span className="hidden sm:inline">&nbsp;Editor</span></TabsTrigger>
              <TabsTrigger value="visualization" className="rounded-none px-2 sm:px-3">
                <span className="sm:hidden">Charts</span><span className="hidden sm:inline">Visualization</span>
              </TabsTrigger>
              <TabsTrigger value="dashboard" className="rounded-none px-2 sm:px-3">Dashboard</TabsTrigger>
            </TabsList>
          </div>
          <div className="flex items-center gap-2">
            <Button onClick={() => setIsSearchOpen(true)} variant="outline" size="sm" className="gap-2 px-2.5 font-normal text-muted-foreground" aria-label="Search" title={`Find tables, columns, queries and actions (${modifierKey}K)`}>
              <Search className="h-4 w-4" />
              <span className="hidden lg:inline">Search</span>
              <kbd className="hidden rounded border bg-muted px-1.5 font-sans text-[10px] lg:inline">{modifierKey}K</kbd>
            </Button>
            <Button onClick={() => setShowSettings(true)} variant="ghost" size="icon" title="Settings" aria-label="Open settings">
              <Settings className="h-5 w-5" />
            </Button>
          </div>
        </header>

        <div className="shrink-0 px-4 pt-4 empty:hidden">
          <RecoveryStatus />
        </div>

        {dbError && (
          <div role="alert" className="shrink-0 border-b border-red-300 bg-red-50 px-4 py-2 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-200">
            Database initialization failed: {dbError.message}. Please refresh the page.
          </div>
        )}

        <TabsContent value="upload" className={`space-y-6 ${PAGE_CLASSES}`}>
          <ErrorBoundary name="The import page">
            <Suspense fallback={<div className="animate-pulse stable-skeleton-uploader" />}>
              <FileUploader
                imports={imports}
                tables={catalog.tables}
                onPreview={setPreviewTable}
                onQuery={queryTable}
                onVisualize={visualizeTable}
              />
            </Suspense>

            {/* Preview of the latest import, unless a file is being reviewed */}
            {preview && imports.reviews.length === 0 && (
              <Suspense fallback={<div className="animate-pulse stable-skeleton-preview" />}>
                <DataPreview table={preview} />
              </Suspense>
            )}
          </ErrorBoundary>
        </TabsContent>

        {/* Stays mounted so the editor keeps its undo history and the results their scroll position */}
        <TabsContent value="query" forceMount className="min-h-0 flex-1 data-[state=inactive]:hidden">
          <QueryWorkspace
            catalog={catalog}
            queryTabs={queryTabs}
            runner={runner}
            editorRef={editorRef}
            theme={theme}
            modifierKey={modifierKey}
            tableActions={tableActions}
            hasSelection={hasSelection}
            onSelectionChange={setHasSelection}
            onRun={runEditor}
            onExplain={explainStatement}
            onSave={saveQuery}
            onOpenQuery={openQuery}
            onVisualize={visualizeQuery}
            onSaveAsTable={setSqlForTable}
            onImportData={showImport}
            onLoadSampleData={imports.importSampleData}
          />
        </TabsContent>

        <TabsContent value="visualization" className={PAGE_CLASSES}>
          <ErrorBoundary name="The chart">
            <Suspense fallback={<div className="animate-pulse stable-skeleton-visualization" />}>
              <Visualization
                state={chart}
                onStateChange={setChart}
                tables={catalog.tables}
                latestQuery={latestQuery}
                theme={theme}
                useWebGL={useWebGL}
                maxPoints={chartRowLimit}
                onOpenQuery={openSql}
                onImportData={showImport}
                onShowDashboard={showDashboard}
              />
            </Suspense>
          </ErrorBoundary>
        </TabsContent>

        <TabsContent value="dashboard" className={PAGE_CLASSES}>
          <ErrorBoundary name="The dashboard">
            <Suspense fallback={<div className="animate-pulse stable-skeleton-visualization" />}>
              <Dashboard
                catalog={catalog}
                theme={theme}
                maxPoints={chartRowLimit}
                onNewChart={newChart}
                onEditChart={editChart}
                onOpenQuery={openSql}
                onImportData={showImport}
                onLoadSampleData={imports.importSampleData}
              />
            </Suspense>
          </ErrorBoundary>
        </TabsContent>
      </Tabs>

      {isSearchOpen && (
        <SearchDialog
          tables={catalog.tables}
          queryTabs={queryTabs}
          savedQueries={savedQueries ?? []}
          actions={searchActions}
          onShowTab={(id) => {
            setPage('query');
            queryTabs.select(id, true);
          }}
          onQueryTable={queryTable}
          onOpenQuery={openQuery}
          onClose={() => setIsSearchOpen(false)}
        />
      )}

      {isSaveDialogOpen && (
        <SaveQueryDialog
          sql={activeTab.content}
          suggestedName={/^Query \d+$/.test(activeTab.label) ? '' : activeTab.label}
          onClose={() => setIsSaveDialogOpen(false)}
          onSaved={(savedQueryId, label) => updateTab(activeTab.id, { savedQueryId, label })}
        />
      )}

      {sqlForTable !== null && (
        <SaveTableDialog
          sql={sqlForTable}
          suggestedName={tableNameFor(activeTab.label).toLowerCase()}
          tables={catalog.tables}
          onClose={() => setSqlForTable(null)}
          onSaved={(name) => {
            setSqlForTable(null);
            void refreshCatalog();
            toast({ variant: 'success', title: `Created ${name}`, action: { label: 'Query', onClick: () => queryTable(name) } });
          }}
        />
      )}

      {tableToEdit && (
        <EditTableDialog
          table={tableToEdit}
          tables={catalog.tables}
          onClose={() => setTableToEdit(null)}
          onSaved={(rename) => {
            setTableToEdit(null);
            setPreviewTable((previewed) => (previewed === rename.table ? rename.newTable : previewed));
            setChart((previous) => followRename(previous, rename));
            imports.renameTable(rename.table, rename.newTable);
            void refreshCatalog();
            toast({ variant: 'success', title: `Changed ${rename.newTable}` });
          }}
        />
      )}

      {showSettings && (
        <Suspense fallback={null}>
          <SettingsModal
            onClose={() => setShowSettings(false)}
            theme={theme}
            onThemeToggle={toggleTheme}
            useWebGL={useWebGL}
            onWebGLToggle={() => setUseWebGL(prev => !prev)}
            chartRowLimit={chartRowLimit}
            onChartRowLimitChange={setChartRowLimit}
            onTablesDeleted={() => void refreshCatalog()}
          />
        </Suspense>
      )}

      <InstrumentPanel theme={theme} onThemeToggle={toggleTheme} />
      <FileDropOverlay onDrop={handleDrop} />
      <ConfirmDialog />
      <Toaster />
    </div>
  );
};

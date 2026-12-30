'use client';

import React, { useState, useCallback, useRef, Suspense } from 'react';
import dynamic from 'next/dynamic';
import Image from 'next/image';
import { ChevronDown, Play, Save, Settings, Sparkles, Square, Upload, WandSparkles } from 'lucide-react';
import { useDuckDB } from '@/contexts/DuckDBContext';
import { useDataImport, type ImportJob } from '@/hooks/useDataImport';
import { usePersistence } from '@/hooks/usePersistence';
import { useQueryRunner, type QueryRun } from '@/hooks/useQueryRunner';
import { useSchemaCatalog } from '@/hooks/useSchemaCatalog';
import { executeDurableWrite } from '@/lib/durableOperations';
import { logger } from '@/lib/logger';
import { addQueryToHistory, type SavedChart } from '@/lib/queryStore';
import type { CatalogTable } from '@/lib/schemaCatalog';
import { formatIdent, isReadStatement, isSubquery, locateError, quoteIdent, splitStatements } from '@/lib/sqlText';
import { toast } from '@/lib/toast';
import { formatRowCount, toErrorMessage } from '@/lib/utils';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/Tabs';
import { Button } from '@/components/ui/Button';
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuShortcut } from '@/components/ui/DropdownMenu';
import { CollapsibleSidebar } from './CollapsibleSidebar';
import { EditorStatus } from './EditorStatus';
import { FileDropOverlay } from './FileDropOverlay';
import { TriangleIcon } from './icons';
import { InstrumentPanel } from './InstrumentPanel';
import { SaveQueryDialog } from './SaveQueryDialog';
import type { ErrorMarker, RunTarget, SQLEditorHandle } from './SQLEditor';
import { Toaster } from './Toaster';
import type { ChartState } from './Visualization';

// Dynamic imports for heavy components - loaded only when needed
const FileUploader = dynamic(() => import('./FileUploader').then(mod => ({ default: mod.FileUploader })), {
  loading: () => <div className="animate-pulse stable-skeleton-uploader" />
});

const DataPreview = dynamic(() => import('./DataPreview').then(mod => ({ default: mod.DataPreview })), {
  loading: () => <div className="animate-pulse stable-skeleton-preview" />
});

const TabbedSQLEditor = dynamic(() => import('./TabbedSQLEditor').then(mod => ({ default: mod.TabbedSQLEditor })), {
  loading: () => <div className="animate-pulse stable-skeleton-editor" />
});

const ResultsPanel = dynamic(() => import('./ResultsPanel').then(mod => ({ default: mod.ResultsPanel })), {
  loading: () => <div className="animate-pulse stable-skeleton-results" />
});

const ExplainPanel = dynamic(() => import('./ExplainPanel').then(mod => ({ default: mod.ExplainPanel })), {
  loading: () => <div className="animate-pulse stable-skeleton-results" />
});

const SchemaExplorer = dynamic(() => import('./SchemaExplorer').then(mod => ({ default: mod.SchemaExplorer })), {
  loading: () => <div className="animate-pulse stable-skeleton-sidebar" />
});

const SavedQueries = dynamic(() => import('./SavedQueries').then(mod => ({ default: mod.SavedQueries })), {
  loading: () => <div className="animate-pulse stable-skeleton-sidebar" />
});

const RecentQueries = dynamic(() => import('./RecentQueries').then(mod => ({ default: mod.RecentQueries })), {
  loading: () => <div className="animate-pulse stable-skeleton-sidebar" />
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

type TabType = 'upload' | 'query' | 'visualization' | 'dashboard';

const firstRowsSql = (tableName: string) => `SELECT *\nFROM ${formatIdent(tableName)}\nLIMIT 100;`;

export const TabbedWorkbench: React.FC = () => {
  const { error: dbError, setTyping, isReady } = useDuckDB();
  const { loadSession, checkSessionExists, isSupported } = usePersistence();
  const catalog = useSchemaCatalog();
  const { refresh: refreshCatalog } = catalog;
  const [activeTab, setActiveTab] = useState<TabType>('query');
  const [sql, setSql] = useState<string>('');
  const [queryToOpen, setQueryToOpen] = useState<{ sql: string; label?: string } | null>(null);
  const [hasSelection, setHasSelection] = useState(false);
  const [errorMarker, setErrorMarker] = useState<ErrorMarker | null>(null);
  const [explain, setExplain] = useState<{ id: number; sql: string; analyze: boolean } | null>(null);
  const [latestQuery, setLatestQuery] = useState<string | null>(null);
  const [chart, setChart] = useState<ChartState>({ source: null, config: null });
  const [previewTable, setPreviewTable] = useState<string | null>(null);
  const [sqlToSave, setSqlToSave] = useState<string | null>(null);
  const [savedQueriesVersion, setSavedQueriesVersion] = useState(0);
  const [historyVersion, setHistoryVersion] = useState(0);
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [restoreMessage, setRestoreMessage] = useState<string>('');
  const [autoLoaded, setAutoLoaded] = useState(false);
  // Default values that are the same on server and client to avoid hydration mismatches
  const [modifierKey, setModifierKey] = useState('Ctrl+');
  const [theme, setTheme] = useState<'light' | 'dark'>('dark');
  const [useWebGL, setUseWebGL] = useState<boolean>(true);
  const [chartRowLimit, setChartRowLimit] = useState<number>(10000);
  const [settingsHydrated, setSettingsHydrated] = useState(false);

  // Mobile detection for responsive sidebar defaults
  const [isDesktop, setIsDesktop] = useState(() => {
    // Initialize with actual window size if available (client-side)
    if (typeof window !== 'undefined') {
      return window.innerWidth >= 1280; // xl breakpoint is 1280px
    }
    // SSR safe default - assume mobile to prevent unexpected expansion
    return false;
  });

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

  // Mobile detection for responsive sidebar defaults
  React.useEffect(() => {
    const mq = typeof window !== 'undefined' ? window.matchMedia('(min-width: 1280px)') : null; // xl breakpoint is 1280px
    const update = () => setIsDesktop(!!mq && mq.matches);
    update();
    mq?.addEventListener('change', update);
    return () => mq?.removeEventListener('change', update);
  }, []);

  // Auto-load session on component mount
  React.useEffect(() => {
    const checkAndLoadSession = async () => {
      if (!isReady || !isSupported || autoLoaded) return;
      
      try {
        const exists = await checkSessionExists();
        if (exists) {
          await loadSession();
          setAutoLoaded(true);
          setRestoreMessage('Restored your saved session from previous visit');
          setTimeout(() => setRestoreMessage(''), 5000);
        }
      } catch (error: any) {
        // Swallow auto-load errors silently; UI remains usable
      }
    };

    checkAndLoadSession();
  }, [isReady, isSupported, autoLoaded, checkSessionExists, loadSession]);

  const editorRef = useRef<SQLEditorHandle>(null);
  // Current values for callbacks that outlive the render they were made in
  const currentRef = useRef({ activeTab, sql });
  React.useEffect(() => {
    currentRef.current = { activeTab, sql };
  }, [activeTab, sql]);

  // Positions of an error only hold for the text that was run
  const handleSqlChange = useCallback((value: string) => {
    setSql(value);
    setErrorMarker(null);
  }, []);

  const handleRunFinished = useCallback((run: QueryRun) => {
    const finished = run.statements.slice(0, run.results.length).map(({ text }) => text);

    const failed = run.status === 'error' ? run.statements[run.results.length] : undefined;
    const position = failed && run.error ? locateError(run.error, failed.text) : null;
    // The text may have been edited, or another query tab opened, while the statement ran
    const isStillThere = failed && currentRef.current.sql.slice(failed.from, failed.to) === failed.text;
    if (isStillThere && position && run.error) {
      setErrorMarker({ from: failed.from + position.from, to: failed.from + position.to, message: run.error });
    }

    setLatestQuery((previous) => finished.filter(isSubquery).pop() ?? previous);
    if (!finished.every(isReadStatement)) void refreshCatalog();
    if (run.status === 'done') {
      // A comment at the end of a statement must not swallow the semicolon
      const script = finished.map((text) => (/--.*$/.test(text) ? `${text}\n` : text)).join(';\n\n').trim();
      addQueryToHistory(script).then(
        () => setHistoryVersion((version) => version + 1),
        (error) => logger.warn('Could not add query to history:', error)
      );
    }
  }, [refreshCatalog]);

  const { run, previousRun, isRunning, execute, cancel } = useQueryRunner(handleRunFinished);

  const runEditor = useCallback((target: RunTarget) => {
    const source = editorRef.current?.getRunText(target);
    if (!source) return;
    setErrorMarker(null);
    setExplain(null);
    void execute(splitStatements(source.text).map(({ text, from, to }) => ({
      text,
      from: from + source.offset,
      to: to + source.offset
    })));
  }, [execute]);

  const openQuery = useCallback((query: string, label?: string) => {
    setActiveTab('query');
    setQueryToOpen({ sql: query, label });
  }, []);

  const openAndRun = useCallback((query: string, label: string) => {
    openQuery(query, label);
    setExplain(null);
    void execute(splitStatements(query));
  }, [openQuery, execute]);

  const queryTable = useCallback((name: string) => openAndRun(firstRowsSql(name), name), [openAndRun]);

  const summarizeTable = useCallback((name: string) => {
    openAndRun(`SUMMARIZE ${formatIdent(name)};`, `${name} statistics`);
  }, [openAndRun]);

  const visualizeTable = useCallback((name: string) => {
    setChart({ source: { kind: 'table', name }, config: null });
    setActiveTab('visualization');
  }, []);

  const visualizeQuery = useCallback((query: string) => {
    setChart({ source: { kind: 'query', sql: query }, config: null });
    setActiveTab('visualization');
  }, []);

  const newChart = useCallback(() => {
    setChart(({ source }) => ({ source, config: null }));
    setActiveTab('visualization');
  }, []);

  const editChart = useCallback(({ id, source, config }: SavedChart) => {
    setChart({ source, config, savedId: id });
    setActiveTab('visualization');
  }, []);

  const showDashboard = useCallback(() => setActiveTab('dashboard'), []);

  const dropTable = useCallback(async (table: CatalogTable) => {
    if (!confirm(`Delete the ${table.kind} "${table.name}"? This cannot be undone.`)) return;
    const result = await executeDurableWrite(`DROP ${table.kind.toUpperCase()} ${quoteIdent(table.name)}`, [], {
      description: `Deleting ${table.name}`
    });
    if (result.success) toast({ variant: 'success', title: `Deleted ${table.name}` });
    else toast({ variant: 'error', title: `Could not delete ${table.name}`, description: toErrorMessage(result.error) });
    void refreshCatalog();
  }, [refreshCatalog]);

  const explainStatement = (analyze: boolean) => {
    const source = editorRef.current?.getRunText(hasSelection ? 'all' : 'statement');
    const [statement] = splitStatements(source?.text ?? '');
    if (statement) setExplain((previous) => ({ id: (previous?.id ?? 0) + 1, sql: statement.text, analyze }));
  };

  const saveEditorSql = useCallback(() => {
    const text = editorRef.current?.getRunText('all').text ?? '';
    if (text.trim()) setSqlToSave(text);
  }, []);

  // The editor handles these itself; this covers the rest of the page, for example after clicking a result
  React.useEffect(() => {
    if (activeTab !== 'query') return;
    const handleShortcut = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !(event.ctrlKey || event.metaKey)) return;
      if (event.target instanceof Element && event.target.closest('[role=dialog], [role=menu]')) return;
      if (event.key === 'Enter') runEditor(event.shiftKey ? 'statement' : 'all');
      else if (event.key === 's') saveEditorSql();
      else return;
      event.preventDefault();
    };
    document.addEventListener('keydown', handleShortcut);
    return () => document.removeEventListener('keydown', handleShortcut);
  }, [activeTab, runEditor, saveEditorSql]);

  const handleImportFinished = useCallback((job: ImportJob) => {
    const isWatching = currentRef.current.activeTab === 'upload';
    if (job.status === 'error') {
      if (!isWatching) toast({ variant: 'error', title: `Could not import ${job.label}`, description: job.detail });
      return;
    }
    void refreshCatalog();
    const [{ name, rowCount }, ...others] = job.tables;
    setPreviewTable(name);
    // Give an empty editor something to start from. It is not saved before it is
    // edited: saving replaces the queries of other browser tabs.
    if (editorRef.current && !currentRef.current.sql.trim()) setSql(firstRowsSql(name));
    if (!isWatching) {
      toast({
        variant: 'success',
        title: others.length > 0 ? `Imported ${job.tables.length} tables` : `Imported ${name}`,
        description: rowCount !== undefined && others.length === 0 ? `${formatRowCount(rowCount)} from ${job.label}` : `From ${job.label}`,
        action: { label: 'Query', onClick: () => queryTable(name) }
      });
    }
  }, [refreshCatalog, queryTable]);

  const imports = useDataImport(handleImportFinished);
  const { importFiles, reviewTypes } = imports;

  const handleDrop = useCallback((files: File[]) => {
    importFiles(files);
    // Column types are reviewed on the import page
    if (reviewTypes) setActiveTab('upload');
  }, [importFiles, reviewTypes]);

  // Detect if the SQL Editor instrumentation (status + buttons) overflows available width.
  const toolbarContainerRef = React.useRef<HTMLDivElement>(null);
  const toolbarRightRef = React.useRef<HTMLDivElement>(null);
  const toolbarLeftRef = React.useRef<HTMLDivElement>(null);
  const [isToolbarOverflowing, setIsToolbarOverflowing] = React.useState(false);

  React.useEffect(() => {
    const measure = () => {
      const container = toolbarContainerRef.current;
      const right = toolbarRightRef.current;
      const left = toolbarLeftRef.current;
      if (!container || !right || !left) return;

      // Available width for right side = container width - left width - gap
      const containerWidth = container.clientWidth;
      const leftWidth = left.clientWidth;
      const gap = 16; // approximate spacing between left/right
      const available = Math.max(0, containerWidth - leftWidth - gap);
      const needed = right.scrollWidth; // intrinsic width of right content

      // Also consider vertical stack when base layout is column
      const isColumn = getComputedStyle(container).flexDirection === 'column';

      setIsToolbarOverflowing(isColumn || needed > available);
    };

    const ro = new ResizeObserver(measure);
    if (toolbarContainerRef.current) ro.observe(toolbarContainerRef.current);
    if (toolbarRightRef.current) ro.observe(toolbarRightRef.current);
    if (toolbarLeftRef.current) ro.observe(toolbarLeftRef.current);
    // Initial measure
    measure();
    return () => ro.disconnect();
  }, []);

  const preview = catalog.tables.find(({ name }) => name === previewTable);
  // Keep the last results on screen until the next run has some of its own
  const isWaitingForResults = isRunning && run?.results.length === 0;
  const visibleRun = isWaitingForResults ? previousRun : run;
  const toggleTheme = () => setTheme(t => t === 'dark' ? 'light' : 'dark');

  return (
    // The body reserves 2.5rem for the status bar
    <div className="w-full min-h-[calc(100svh-2.5rem)] overflow-x-hidden overflow-y-auto bg-background text-foreground">
      <div className="min-h-0 h-full">
        <Tabs value={activeTab} onValueChange={(v) => setActiveTab(v as TabType)}>
          {/* Top bar: logo + tabs on left, settings on right */}
          <header className="border-b border-border h-12 flex items-center justify-between px-4">
            <div className="flex items-center gap-3 min-w-0">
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
              <Button onClick={() => setShowSettings(true)} variant="ghost" size="icon" title="Settings" aria-label="Open settings">
                <Settings className="h-5 w-5" />
              </Button>
            </div>
          </header>

          <div className="px-4 pt-4 empty:hidden">
            <RecoveryStatus />
          </div>

          {dbError && (
            <div role="alert" className="border-b border-red-300 bg-red-50 px-4 py-2 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-200">
              Database initialization failed: {dbError.message}. Please refresh the page.
            </div>
          )}

          {/* Tab Content */}
          <TabsContent value="upload" className="space-y-6 px-6 py-4">
            <Suspense fallback={<div className="animate-pulse stable-skeleton-uploader" />}>
              <FileUploader
                imports={imports}
                onPreview={setPreviewTable}
                onQuery={queryTable}
                onVisualize={visualizeTable}
              />
            </Suspense>

            {/* Preview of the latest import, unless column types are being reviewed */}
            {preview && imports.reviews.length === 0 && (
              <Suspense fallback={<div className="animate-pulse stable-skeleton-preview" />}>
                <DataPreview table={preview} />
              </Suspense>
            )}
          </TabsContent>

          {/* Stays mounted so the editor keeps its undo history and the results their scroll position */}
          <TabsContent value="query" forceMount className="data-[state=inactive]:hidden">
          <div className={`grid gap-0 xl:min-h-[calc(100svh-5.5rem)] ${isSidebarCollapsed ? 'grid-cols-1 xl:grid-cols-[2.5rem_minmax(0,1fr)]' : 'grid-cols-1 xl:grid-cols-[320px_minmax(0,1fr)]'}`}>
            {/* Sidebar (collapsible to a slim rail) */}
            <div className="bg-muted/30 border-r xl:border-r border-b xl:border-b-0 border-border">
              {isSidebarCollapsed ? (
                <aside className="w-full h-10 xl:h-full">
                  <Button
                    onClick={() => setIsSidebarCollapsed(false)}
                    variant="ghost"
                    className="w-full h-full rounded-none flex items-center justify-start pl-3 xl:items-start xl:justify-center xl:pt-2 xl:px-0 xl:py-0 xl:gap-0 xl:shrink-0 hover:bg-muted/40"
                    title="Expand sidebar"
                    aria-label="Expand sidebar"
                  >
                    <TriangleIcon className="transition-transform duration-200" />
                  </Button>
                </aside>
              ) : (
                <aside className="pt-1 pb-3 px-3 xl:pt-2 xl:px-3 xl:pb-3">
                  <div className="flex items-center justify-end mb-0 xl:mb-2">
                    <Button
                      onClick={() => setIsSidebarCollapsed(true)}
                      variant="ghost"
                      size="icon"
                      title="Collapse sidebar"
                      aria-label="Collapse sidebar"
                    >
                      <TriangleIcon className="transition-transform duration-200 rotate-180" />
                    </Button>
                  </div>

                  <div className="space-y-4">
                    <CollapsibleSidebar title="Schema" defaultExpanded={isDesktop}>
                      <Suspense fallback={<div className="animate-pulse stable-skeleton-sidebar" />}>
                        <SchemaExplorer
                          catalog={catalog}
                          onInsertName={(name, kind) => editorRef.current?.insertName(name, kind)}
                          onQuery={queryTable}
                          onSummarize={summarizeTable}
                          onVisualize={visualizeTable}
                          onDrop={dropTable}
                          onImportData={() => setActiveTab('upload')}
                        />
                      </Suspense>
                    </CollapsibleSidebar>

                    <CollapsibleSidebar title="Saved Queries" defaultExpanded={isDesktop}>
                      <Suspense fallback={<div className="animate-pulse stable-skeleton-sidebar" />}>
                        <SavedQueries onQuerySelect={openQuery} refreshTrigger={savedQueriesVersion} />
                      </Suspense>
                    </CollapsibleSidebar>

                    <CollapsibleSidebar title="Recent Queries" defaultExpanded={false}>
                      <Suspense fallback={<div className="animate-pulse stable-skeleton-sidebar" />}>
                        <RecentQueries onQuerySelect={openQuery} refreshTrigger={historyVersion} />
                      </Suspense>
                    </CollapsibleSidebar>
                  </div>
                </aside>
              )}
            </div>

            {/* Main Content */}
            <div className="min-w-0 space-y-4 px-6 py-4">
              {/* SQL Editor */}
              <div>
                <div ref={toolbarContainerRef} className="flex flex-col sm:flex-row sm:items-center sm:justify-between mb-3 space-y-2 sm:space-y-0">
                  <div ref={toolbarLeftRef} className="flex items-center space-x-3">
                    <h3 className="text-lg font-semibold">SQL Editor</h3>
                  </div>
                  <div ref={toolbarRightRef} className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-3">
                    <EditorStatus runningSince={isRunning && run ? run.startedAt : null} restoreMessage={restoreMessage} />
                    <div className="flex gap-2">
                      <Button onClick={() => void editorRef.current?.format()} variant="ghost" disabled={!sql.trim()} title="Format SQL (Shift+Alt+F)">
                        <WandSparkles className="h-4 w-4" /> Format
                      </Button>
                      <Button onClick={saveEditorSql} variant="secondary" disabled={!sql.trim()} title={`Save query (${modifierKey}S)`}>
                        <Save className="h-4 w-4" /> Save
                      </Button>
                      {isRunning ? (
                        <Button onClick={cancel} variant="destructive" className="w-[9.5rem]">
                          <Square className="h-3.5 w-3.5 fill-current" /> Stop
                        </Button>
                      ) : (
                        <div className="flex w-[9.5rem]">
                          <Button
                            onClick={() => runEditor('all')}
                            disabled={!isReady || !sql.trim()}
                            title={`${hasSelection ? 'Run the selected SQL' : 'Run everything'} (${modifierKey}Enter)`}
                            className="flex-1 rounded-r-none px-3"
                          >
                            <Play className="h-3.5 w-3.5 fill-current" /> {hasSelection ? 'Run selection' : 'Run'}
                          </Button>
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <Button
                                disabled={!isReady || !sql.trim()}
                                className="w-8 min-w-0 rounded-l-none border-l border-primary-foreground/20 px-2"
                                title="More ways to run"
                                aria-label="More ways to run"
                              >
                                <ChevronDown className="h-4 w-4" />
                              </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end" className="w-72">
                              <DropdownMenuItem onSelect={() => runEditor('all')}>
                                {hasSelection ? 'Run selection' : 'Run everything'} <DropdownMenuShortcut>{modifierKey}Enter</DropdownMenuShortcut>
                              </DropdownMenuItem>
                              <DropdownMenuItem onSelect={() => runEditor('statement')}>
                                Run statement at cursor <DropdownMenuShortcut>{modifierKey}Shift+Enter</DropdownMenuShortcut>
                              </DropdownMenuItem>
                              <DropdownMenuSeparator />
                              <DropdownMenuItem onSelect={() => explainStatement(false)}>Explain statement</DropdownMenuItem>
                              <DropdownMenuItem onSelect={() => explainStatement(true)}>Run and profile statement</DropdownMenuItem>
                            </DropdownMenuContent>
                          </DropdownMenu>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
                <Suspense fallback={<div className="animate-pulse stable-skeleton-editor" />}>
                  <TabbedSQLEditor
                    handleRef={editorRef}
                    value={sql}
                    onChange={handleSqlChange}
                    queryToOpen={queryToOpen}
                    onQueryOpened={() => setQueryToOpen(null)}
                    catalog={catalog}
                    theme={theme}
                    errorMarker={errorMarker}
                    onRun={runEditor}
                    onSave={saveEditorSql}
                    onSelectionChange={setHasSelection}
                    onSavingChange={setTyping}
                    useMobilePlaceholder={isToolbarOverflowing}
                  />
                </Suspense>
              </div>

              {/* Results directly follow the editor to keep context tight */}
              {explain ? (
                <Suspense fallback={<div className="animate-pulse stable-skeleton-results" />}>
                  <ExplainPanel
                    key={explain.id}
                    sql={explain.sql}
                    analyze={explain.analyze}
                    theme={theme}
                    onDataChange={refreshCatalog}
                    onClose={() => setExplain(null)}
                  />
                </Suspense>
              ) : visibleRun ? (
                <Suspense fallback={<div className="animate-pulse stable-skeleton-results" />}>
                  <ResultsPanel run={visibleRun} isStale={isWaitingForResults} theme={theme} onVisualize={visualizeQuery} />
                </Suspense>
              ) : catalog.isLoaded && catalog.tables.length === 0 ? (
                <div className="flex flex-col items-center gap-3 rounded-lg border border-dashed px-6 py-12 text-center">
                  <div>
                    <h3 className="font-semibold">Start with some data</h3>
                    <p className="text-sm text-muted-foreground">Drop a file anywhere on this page. It stays in your browser.</p>
                  </div>
                  <div className="flex flex-wrap justify-center gap-2">
                    <Button onClick={() => setActiveTab('upload')}><Upload className="h-4 w-4" /> Import data</Button>
                    <Button variant="secondary" onClick={imports.importSampleData}><Sparkles className="h-4 w-4" /> Load sample data</Button>
                  </div>
                </div>
              ) : (
                <p className="rounded-lg border border-dashed px-6 py-10 text-center text-sm text-muted-foreground">
                  Results appear here. Press <kbd className="rounded border bg-muted px-1.5 py-0.5 font-mono text-xs">{modifierKey}Enter</kbd> in the editor to run it.
                </p>
              )}
            </div>
          </div>
          </TabsContent>

          <TabsContent value="visualization" className="px-6 py-4">
            <Suspense fallback={<div className="animate-pulse stable-skeleton-visualization" />}>
              <Visualization
                state={chart}
                onStateChange={setChart}
                tables={catalog.tables}
                latestQuery={latestQuery}
                theme={theme}
                useWebGL={useWebGL}
                maxPoints={chartRowLimit}
                onOpenQuery={openQuery}
                onImportData={() => setActiveTab('upload')}
                onShowDashboard={showDashboard}
              />
            </Suspense>
          </TabsContent>

          <TabsContent value="dashboard" className="px-6 py-4">
            <Suspense fallback={<div className="animate-pulse stable-skeleton-visualization" />}>
              <Dashboard
                catalog={catalog}
                theme={theme}
                maxPoints={chartRowLimit}
                onNewChart={newChart}
                onEditChart={editChart}
                onOpenQuery={openQuery}
                onImportData={() => setActiveTab('upload')}
                onLoadSampleData={imports.importSampleData}
              />
            </Suspense>
          </TabsContent>
        </Tabs>
      </div>

      {sqlToSave !== null && (
        <SaveQueryDialog
          sql={sqlToSave}
          onClose={() => setSqlToSave(null)}
          onSaved={() => setSavedQueriesVersion((version) => version + 1)}
        />
      )}

      {/* Settings Modal */}
      {showSettings && (
        <Suspense fallback={null}>
          <SettingsModal
            isOpen={showSettings}
            onClose={() => setShowSettings(false)}
            theme={theme}
            onThemeToggle={toggleTheme}
            useWebGL={useWebGL}
            onWebGLToggle={() => setUseWebGL(prev => !prev)}
            chartRowLimit={chartRowLimit}
            onChartRowLimitChange={setChartRowLimit}
          />
        </Suspense>
      )}
      
      {/* Instrument Panel */}
      <InstrumentPanel theme={theme} onThemeToggle={toggleTheme} />
      <FileDropOverlay onDrop={handleDrop} />
      <Toaster />
    </div>
  );
};

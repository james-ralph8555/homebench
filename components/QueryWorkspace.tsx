'use client';

import React, { Suspense, useMemo, useState } from 'react';
import dynamic from 'next/dynamic';
import { ChevronDown, PanelLeftClose, PanelLeftOpen, Play, Save, Sparkles, Square, Upload, WandSparkles } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuShortcut } from '@/components/ui/DropdownMenu';
import { useDuckDB } from '@/contexts/DuckDBContext';
import type { QueryRunner } from '@/hooks/useQueryRunner';
import type { QueryTabs, QueryToOpen } from '@/hooks/useQueryTabs';
import type { SchemaCatalog } from '@/hooks/useSchemaCatalog';
import { locateError } from '@/lib/sqlText';
import { cn } from '@/lib/utils';
import { EditorStatus } from './EditorStatus';
import { ErrorBoundary } from './ErrorBoundary';
import type { TableActions } from './SchemaExplorer';
import { SidebarSection } from './SidebarSection';
import type { ErrorMarker, RunTarget, SQLEditorHandle } from './SQLEditor';

const TabbedSQLEditor = dynamic(() => import('./TabbedSQLEditor').then(mod => ({ default: mod.TabbedSQLEditor })), {
  loading: () => <div className="animate-pulse stable-skeleton-editor" />
});

const ResultsPanel = dynamic(() => import('./ResultsPanel').then(mod => ({ default: mod.ResultsPanel })), {
  loading: () => <div className="flex-1 animate-pulse rounded-lg bg-muted/40" />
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

interface QueryWorkspaceProps {
  catalog: SchemaCatalog;
  queryTabs: QueryTabs;
  runner: QueryRunner;
  editorRef: React.RefObject<SQLEditorHandle>;
  theme: 'light' | 'dark';
  /** `Ctrl+` or `⌘` */
  modifierKey: string;
  tableActions: TableActions;
  hasSelection: boolean;
  onSelectionChange: (hasSelection: boolean) => void;
  onRun: (target: RunTarget) => void;
  onExplain: (analyze: boolean) => void;
  onSave: () => void;
  onOpenQuery: (query: QueryToOpen, isRun?: boolean) => void;
  onVisualize: (sql: string) => void;
  onSaveAsTable: (sql: string) => void;
  onImportData: () => void;
  onLoadSampleData: () => void;
}

/** The query page: schema and saved queries on the side, the editor above the results of the visible tab. */
export const QueryWorkspace: React.FC<QueryWorkspaceProps> = ({
  catalog,
  queryTabs,
  runner,
  editorRef,
  theme,
  modifierKey,
  tableActions,
  hasSelection,
  onSelectionChange,
  onRun,
  onExplain,
  onSave,
  onOpenQuery,
  onVisualize,
  onSaveAsTable,
  onImportData,
  onLoadSampleData,
}) => {
  const { isReady } = useDuckDB();
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(false);
  const { activeTab } = queryTabs;
  const isEmpty = !activeTab.content.trim();

  const { run = null, previous = null } = runner.runs[activeTab.id] ?? {};
  const isRunning = run?.status === 'running';
  // Keep the last results on screen until the next run has some of its own
  const isWaitingForResults = isRunning && run.results.length === 0;
  const visibleRun = isWaitingForResults ? previous : run;
  const runningTabIds = useMemo(
    () => new Set(Object.entries(runner.runs).flatMap(([id, tabRun]) => (tabRun?.run.status === 'running' ? [id] : []))),
    [runner.runs]
  );

  const errorMarker = useMemo<ErrorMarker | null>(() => {
    const failed = run?.status === 'error' ? run.statements[run.results.length] : undefined;
    // Positions of an error only hold for the text that was run
    if (!run?.error || !failed || activeTab.content.slice(failed.from, failed.to) !== failed.text) return null;
    const position = locateError(run.error, failed.text);
    return position && { from: failed.from + position.from, to: failed.from + position.to, message: run.error };
  }, [run, activeTab.content]);

  return (
    <div className={cn(
      'grid grid-cols-1 lg:h-full lg:grid-rows-[minmax(0,1fr)]',
      isSidebarCollapsed ? 'lg:grid-cols-[2.75rem_minmax(0,1fr)]' : 'lg:grid-cols-[17rem_minmax(0,1fr)] xl:grid-cols-[20rem_minmax(0,1fr)]'
    )}>
      <aside className="border-b bg-muted/30 lg:min-h-0 lg:overflow-y-auto lg:border-b-0 lg:border-r">
        {isSidebarCollapsed ? (
          <Button onClick={() => setIsSidebarCollapsed(false)} variant="ghost" size="icon" className="m-1" title="Show the sidebar" aria-label="Expand sidebar">
            <PanelLeftOpen className="h-4 w-4" />
          </Button>
        ) : (
          <div className="space-y-1 p-2">
            <SidebarSection
              title="Schema"
              action={(
                <Button onClick={() => setIsSidebarCollapsed(true)} variant="ghost" size="icon" className="h-7 w-7 text-muted-foreground" title="Hide the sidebar" aria-label="Collapse sidebar">
                  <PanelLeftClose className="h-4 w-4" />
                </Button>
              )}
            >
              <SchemaExplorer
                catalog={catalog}
                onInsertName={(name, kind) => editorRef.current?.insertName(name, kind)}
                actions={tableActions}
                onImportData={onImportData}
              />
            </SidebarSection>
            <SidebarSection title="Saved queries">
              <SavedQueries onOpen={onOpenQuery} />
            </SidebarSection>
            <SidebarSection title="Recent queries" isInitiallyOpen={false}>
              <RecentQueries onOpen={onOpenQuery} />
            </SidebarSection>
          </div>
        )}
      </aside>

      <div className="flex min-w-0 flex-col px-4 py-3 lg:min-h-0 lg:overflow-y-auto">
        <Suspense fallback={<div className="animate-pulse stable-skeleton-editor" />}>
          <div className="shrink-0">
            <TabbedSQLEditor
              handleRef={editorRef}
              queryTabs={queryTabs}
              runningTabIds={runningTabIds}
              onTabClose={runner.discard}
              catalog={catalog}
              theme={theme}
              errorMarker={errorMarker}
              onRun={onRun}
              onSave={onSave}
              onSelectionChange={onSelectionChange}
            >
              <EditorStatus runningSince={isRunning ? run.startedAt : null} />
              <div className="ml-auto flex gap-2">
                <Button size="sm" onClick={() => void editorRef.current?.format()} variant="ghost" disabled={isEmpty} title="Format SQL (Shift+Alt+F)">
                  <WandSparkles className="h-4 w-4" /> Format
                </Button>
                <Button size="sm" onClick={onSave} variant="secondary" disabled={isEmpty} title={`Save query (${modifierKey}S)`}>
                  <Save className="h-4 w-4" /> Save
                </Button>
                {isRunning ? (
                  <Button size="sm" onClick={() => runner.cancel(activeTab.id)} variant="destructive" className="w-36">
                    <Square className="h-3.5 w-3.5 fill-current" /> Stop
                  </Button>
                ) : (
                  <div className="flex w-36">
                    <Button
                      size="sm"
                      onClick={() => onRun('all')}
                      disabled={!isReady || isEmpty}
                      title={`${hasSelection ? 'Run the selected SQL' : 'Run everything'} (${modifierKey}Enter)`}
                      className="flex-1 rounded-r-none px-2"
                    >
                      <Play className="h-3.5 w-3.5 fill-current" /> {hasSelection ? 'Run selection' : 'Run'}
                    </Button>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button
                          size="sm"
                          disabled={!isReady || isEmpty}
                          className="w-7 min-w-0 rounded-l-none border-l border-primary-foreground/20 px-1.5"
                          title="More ways to run"
                          aria-label="More ways to run"
                        >
                          <ChevronDown className="h-4 w-4" />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="w-72">
                        <DropdownMenuItem onSelect={() => onRun('all')}>
                          {hasSelection ? 'Run selection' : 'Run everything'} <DropdownMenuShortcut>{modifierKey}Enter</DropdownMenuShortcut>
                        </DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => onRun('statement')}>
                          Run statement at cursor <DropdownMenuShortcut>{modifierKey}Shift+Enter</DropdownMenuShortcut>
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem onSelect={() => onExplain(false)}>Explain statement</DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => onExplain(true)}>Run and profile statement</DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                )}
              </div>
            </TabbedSQLEditor>
          </div>
        </Suspense>

        {/* Everything below the editor belongs to the results; only they scroll */}
        <div className="mt-1 flex flex-1 flex-col lg:min-h-72">
          {visibleRun ? (
            <ErrorBoundary name="The result" resetKey={visibleRun.id}>
              <Suspense fallback={<div className="flex-1 animate-pulse rounded-lg bg-muted/40" />}>
                <ResultsPanel
                  run={visibleRun}
                  isStale={isWaitingForResults}
                  theme={theme}
                  onVisualize={onVisualize}
                  onSaveAsTable={onSaveAsTable}
                  onOpenQuery={(sql, label) => onOpenQuery({ sql, label }, true)}
                />
              </Suspense>
            </ErrorBoundary>
          ) : catalog.isLoaded && catalog.tables.length === 0 ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 rounded-lg border border-dashed px-6 py-12 text-center">
              <div>
                <h3 className="font-semibold">Start with some data</h3>
                <p className="text-sm text-muted-foreground">Drop a file anywhere on this page. It stays in your browser.</p>
              </div>
              <div className="flex flex-wrap justify-center gap-2">
                <Button onClick={onImportData}><Upload className="h-4 w-4" /> Import data</Button>
                <Button variant="secondary" onClick={onLoadSampleData}><Sparkles className="h-4 w-4" /> Load sample data</Button>
              </div>
            </div>
          ) : (
            <p className="flex flex-1 items-center justify-center rounded-lg border border-dashed px-6 py-10 text-center text-sm text-muted-foreground">
              <span>
                Results of this query appear here. Press <kbd className="rounded border bg-muted px-1.5 py-0.5 font-mono text-xs">{modifierKey}Enter</kbd> to run it.
              </span>
            </p>
          )}
        </div>
      </div>
    </div>
  );
};

'use client';

import React, { useEffect, useRef, useState } from 'react';
import { GripHorizontal, LoaderCircle } from 'lucide-react';
import { SQLEditor, type ErrorMarker, type RunTarget, type SQLEditorHandle } from './SQLEditor';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/Tabs';
import { Button } from '@/components/ui/Button';
import { XIcon, PlusIcon } from './icons';
import type { QueryTabs } from '@/hooks/useQueryTabs';
import type { SchemaCatalog } from '@/hooks/useSchemaCatalog';
import { toast } from '@/lib/toast';

interface TabbedSQLEditorProps {
  queryTabs: QueryTabs;
  /** Tabs with a script in progress */
  runningTabIds: ReadonlySet<string>;
  onTabClose: (id: string) => void;
  catalog: Pick<SchemaCatalog, 'tables' | 'functions'>;
  theme: 'light' | 'dark';
  /** An error in the visible tab */
  errorMarker?: ErrorMarker | null;
  onRun: (target: RunTarget) => void;
  onSave: () => void;
  onSelectionChange?: (hasSelection: boolean) => void;
  /** The editor of the visible tab. A prop instead of `ref` because next/dynamic does not forward refs. */
  handleRef?: React.Ref<SQLEditorHandle>;
  /** Buttons next to the tabs */
  children?: React.ReactNode;
}

const HEIGHT_KEY = 'editorHeight';
const MIN_HEIGHT = 100;
const MAX_HEIGHT = 800;
/** Until someone drags the handle, the editor takes a share of the window */
const DEFAULT_HEIGHT = 'clamp(11rem, 26svh, 18rem)';

export const TabbedSQLEditor: React.FC<TabbedSQLEditorProps> = ({
  queryTabs,
  runningTabIds,
  onTabClose,
  catalog,
  theme,
  errorMarker,
  onRun,
  onSave,
  onSelectionChange,
  handleRef,
  children
}) => {
  const { tabs, activeTab, focusTabId, select, edit, update, add, close } = queryTabs;
  const [height, setHeight] = useState<number | null>(null);
  const [resizeStart, setResizeStart] = useState<{ y: number; height: number } | null>(null);
  const [renamingTabId, setRenamingTabId] = useState<string | null>(null);
  const tabListRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  // Editors stay mounted once they were shown, so each tab keeps its undo history, cursor and scroll position
  const shownTabIds = useRef(new Set<string>());
  shownTabIds.current.add(activeTab.id);

  useEffect(() => {
    const saved = Number(localStorage.getItem(HEIGHT_KEY));
    if (saved >= MIN_HEIGHT) setHeight(saved);
  }, []);

  // With many tabs the strip scrolls
  useEffect(() => {
    tabListRef.current?.querySelector('[data-state=active]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [activeTab.id]);

  const rename = (id: string, label: string) => {
    setRenamingTabId(null);
    if (label.trim()) update(id, { label: label.trim() });
  };

  const closeTab = (id: string, event: React.SyntheticEvent) => {
    event.stopPropagation();
    const tab = tabs.find((candidate) => candidate.id === id);
    // Closing with the keyboard removes the focused element
    const reopen = close(id, event.type === 'keydown');
    if (!tab || !reopen) return;
    shownTabIds.current.delete(id);
    onTabClose(id);
    if (tab.content.trim()) toast({ title: `Closed ${tab.label}`, action: { label: 'Undo', onClick: reopen } });
  };

  const currentHeight = () => height ?? panelRef.current?.offsetHeight ?? MIN_HEIGHT;
  const resizeTo = (next: number) => {
    const limited = Math.round(Math.max(MIN_HEIGHT, Math.min(MAX_HEIGHT, next)));
    setHeight(limited);
    localStorage.setItem(HEIGHT_KEY, String(limited));
  };

  return (
    <Tabs value={activeTab.id} onValueChange={select}>
      <div className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-2">
        <div className="flex min-w-0 flex-1 basis-60 items-center gap-1">
          <div className="min-w-0 overflow-x-auto rounded-md bg-muted p-1 scrollbar-thin">
            <TabsList ref={tabListRef} className="h-7 w-max flex-nowrap justify-start whitespace-nowrap bg-transparent p-0" aria-label="Query tabs">
              {tabs.map((tab) => tab.id === renamingTabId ? (
                <input
                  key={tab.id}
                  autoFocus
                  defaultValue={tab.label}
                  aria-label={`New name for ${tab.label}`}
                  size={Math.max(8, tab.label.length)}
                  onFocus={(e) => e.currentTarget.select()}
                  onBlur={(e) => rename(tab.id, e.currentTarget.value)}
                  onKeyDown={(e) => {
                    // Keep the tab list from treating typed keys as navigation
                    e.stopPropagation();
                    if (e.key === 'Escape') e.currentTarget.value = tab.label;
                    if (e.key === 'Enter' || e.key === 'Escape') e.currentTarget.blur();
                  }}
                  className="h-7 flex-shrink-0 rounded-sm border border-input bg-background px-2 text-sm text-foreground outline-none"
                />
              ) : (
                <TabsTrigger
                  key={tab.id}
                  value={tab.id}
                  onDoubleClick={() => setRenamingTabId(tab.id)}
                  onAuxClick={(e) => {
                    if (e.button === 1) closeTab(tab.id, e);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Delete') closeTab(tab.id, e);
                    if (e.key === 'F2') setRenamingTabId(tab.id);
                  }}
                  title="Double-click to rename"
                  className="h-7 flex-shrink-0 gap-1.5 whitespace-nowrap px-3 pr-1.5"
                >
                  {runningTabIds.has(tab.id) && <LoaderCircle className="h-3 w-3 animate-spin" aria-label="Running" />}
                  <span className="max-w-56 truncate">{tab.label}</span>
                  {tabs.length > 1 ? (
                    <span
                      onClick={(e) => closeTab(tab.id, e)}
                      onMouseDown={(e) => {
                        // Prevent focusing/switching tabs when pressing the close icon
                        e.preventDefault();
                        e.stopPropagation();
                      }}
                      className="inline-flex h-4 w-4 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-destructive/20 hover:text-foreground"
                      title={`Close ${tab.label}`}
                      aria-label={`Close ${tab.label}`}
                      role="button"
                    >
                      <XIcon size={12} />
                    </span>
                  ) : <span className="w-1.5" />}
                </TabsTrigger>
              ))}
            </TabsList>
          </div>
          <Button onClick={add} variant="ghost" size="icon" className="h-8 w-8 flex-shrink-0" title="New query tab" aria-label="Add new tab">
            <PlusIcon size={16} />
          </Button>
        </div>
        {children}
      </div>

      <div ref={panelRef} style={{ height: height ?? DEFAULT_HEIGHT }}>
        {tabs.map((tab) => (
          <TabsContent
            key={tab.id}
            value={tab.id}
            forceMount={shownTabIds.current.has(tab.id) ? true : undefined}
            className="mt-0 h-full data-[state=inactive]:hidden"
          >
            <SQLEditor
              // The previous editor can lose its ref after the new one got it, and must not clear it
              ref={tab.id === activeTab.id ? handleRef : null}
              value={tab.content}
              onChange={(content) => edit(tab.id, content)}
              catalog={catalog}
              theme={theme}
              isVisible={tab.id === activeTab.id}
              autoFocus={tab.id === focusTabId}
              errorMarker={tab.id === activeTab.id ? errorMarker : null}
              onRun={onRun}
              onSave={onSave}
              onSelectionChange={onSelectionChange}
            />
          </TabsContent>
        ))}
      </div>

      {/* Resize handle. Capturing the pointer keeps the drag going outside of it. */}
      <div
        role="separator"
        aria-orientation="horizontal"
        aria-label="Resize editor"
        aria-valuenow={height ?? undefined}
        aria-valuemin={MIN_HEIGHT}
        aria-valuemax={MAX_HEIGHT}
        tabIndex={0}
        className={`flex h-3 cursor-ns-resize touch-none items-center justify-center rounded-b-md text-muted-foreground transition-colors hover:bg-accent focus-visible:bg-accent focus-visible:outline-none ${
          resizeStart ? 'bg-accent' : ''
        }`}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          setResizeStart({ y: e.clientY, height: currentHeight() });
        }}
        onPointerMove={(e) => {
          if (resizeStart) resizeTo(resizeStart.height + e.clientY - resizeStart.y);
        }}
        onLostPointerCapture={() => setResizeStart(null)}
        onDoubleClick={() => {
          setHeight(null);
          localStorage.removeItem(HEIGHT_KEY);
        }}
        onKeyDown={(e) => {
          if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
          e.preventDefault();
          resizeTo(currentHeight() + (e.key === 'ArrowDown' ? 20 : -20));
        }}
        title="Drag to resize the editor, double-click to reset"
      >
        <GripHorizontal className="h-3.5 w-3.5" />
      </div>
    </Tabs>
  );
};

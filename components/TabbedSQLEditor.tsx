'use client';

import React, { useState, useCallback, useRef } from 'react';
import { GripHorizontal } from 'lucide-react';
import { SQLEditor, type ErrorMarker, type RunTarget, type SQLEditorHandle } from './SQLEditor';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/Tabs';
import { Button } from '@/components/ui/Button';
import { XIcon, PlusIcon } from './icons';
import type { SchemaCatalog } from '@/hooks/useSchemaCatalog';
import { getPreference, setPreference } from '@/lib/queryStore';
import { toast } from '@/lib/toast';

interface SQLTab {
  id: string;
  label: string;
  content: string;
}

type EditorState = {
  tabs: SQLTab[];
  activeTabId: string;
  nextTabId: number;
  // height?: number; // Not required for spec, can add later
};

interface TabbedSQLEditorProps {
  value: string;
  onChange: (value: string) => void;
  /**
   * A query to show without overwriting anything: in the tab that already holds
   * it, in the current tab if that is empty, otherwise in a new tab.
   */
  queryToOpen: { sql: string; label?: string } | null;
  onQueryOpened: () => void;
  className?: string;
  catalog: Pick<SchemaCatalog, 'tables' | 'functions'>;
  theme: 'light' | 'dark';
  errorMarker?: ErrorMarker | null;
  onRun: (target: RunTarget) => void;
  onSave: () => void;
  onSelectionChange?: (hasSelection: boolean) => void;
  useMobilePlaceholder?: boolean;
  /** Called with `true` while edits are not yet persisted, `false` once they are. */
  onSavingChange?: (pending: boolean) => void;
  /** The editor of the visible tab. A prop instead of `ref` because next/dynamic does not forward refs. */
  handleRef?: React.Ref<SQLEditorHandle>;
}

// Persisted editor state key
const PREF_KEY = 'editorState';
// Delay after the last edit before writing to IndexedDB
const SAVE_DELAY_MS = 300;

// Latest editor state for this page session. Should the editor remount, starting
// from this snapshot avoids restoring an older IndexedDB copy over what was
// just typed.
let sessionEditorState: EditorState | null = null;

// Synchronous backup of edits not yet confirmed in IndexedDB. Written when the
// page is hidden or unloaded, because a reload can cut off an IndexedDB write.
const PENDING_EDITS_KEY = 'homebench:pendingEditorState';

function isEditorState(value: unknown): value is EditorState {
  return (
    typeof value === 'object' && value !== null &&
    'tabs' in value && Array.isArray(value.tabs) &&
    'activeTabId' in value && typeof value.activeTabId === 'string' &&
    'nextTabId' in value && typeof value.nextTabId === 'number'
  );
}

function readPendingEdits(): EditorState | null {
  try {
    const raw = localStorage.getItem(PENDING_EDITS_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    return isEditorState(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function writePendingEdits(state: EditorState): void {
  try {
    localStorage.setItem(PENDING_EDITS_KEY, JSON.stringify(state));
  } catch {}
}

function clearPendingEdits(): void {
  try {
    localStorage.removeItem(PENDING_EDITS_KEY);
  } catch {}
}

export const TabbedSQLEditor: React.FC<TabbedSQLEditorProps> = ({
  value,
  onChange,
  queryToOpen,
  onQueryOpened,
  className = '',
  catalog,
  theme,
  errorMarker,
  onRun,
  onSave,
  onSelectionChange,
  useMobilePlaceholder,
  onSavingChange,
  handleRef
}) => {
  const [tabs, setTabs] = useState<SQLTab[]>(() =>
    sessionEditorState?.tabs ?? [{ id: '1', label: 'Query 1', content: value }]
  );
  const [activeTab, setActiveTab] = useState<string>(() => sessionEditorState?.activeTabId ?? '1');
  const [nextTabId, setNextTabId] = useState(() => sessionEditorState?.nextTabId ?? 2);
  const [height, setHeight] = useState(300);
  const [resizeStart, setResizeStart] = useState<{ y: number; height: number } | null>(null);
  const [renamingTabId, setRenamingTabId] = useState<string | null>(null);
  const tabListRef = useRef<HTMLDivElement>(null);
  // The tab that was opened for typing; its editor takes the focus once it exists
  const [autoFocusTabId, setAutoFocusTabId] = useState<string | null>(null);
  const isHydratedRef = useRef<boolean>(false);
  // The same as state, for the effect that has to wait for it
  const [isHydrated, setIsHydrated] = useState(false);
  const userEditedRef = useRef<boolean>(false);
  const activeTabRef = useRef<string>(activeTab);
  const lastUserEditRef = useRef<string | null>(null);
  // Track initial and latest parent-provided value to prevent overwriting active typing on restore
  const initialValueRef = useRef<string>(value);
  const latestValueRef = useRef<string>(value);
  React.useEffect(() => {
    latestValueRef.current = value;
  }, [value]);

  // Keep a ref to current active tab for effects that must not depend on it
  React.useEffect(() => {
    activeTabRef.current = activeTab;
  }, [activeTab]);

  // With many tabs the strip scrolls
  React.useEffect(() => {
    tabListRef.current?.querySelector('[data-state=active]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [activeTab]);

  // Latest committed editor state; saves read it when they run, so a save
  // never persists content older than what is on screen.
  const editorStateRef = useRef<EditorState>({ tabs, activeTabId: activeTab, nextTabId });
  React.useEffect(() => {
    const state: EditorState = { tabs, activeTabId: activeTab, nextTabId };
    editorStateRef.current = state;
    if (isHydratedRef.current) sessionEditorState = state;
  }, [tabs, activeTab, nextTabId]);

  const onSavingChangeRef = useRef(onSavingChange);
  React.useEffect(() => {
    onSavingChangeRef.current = onSavingChange;
  }, [onSavingChange]);

  const saveTimerRef = useRef<number | null>(null);
  // Writes are chained so they land in IndexedDB in order
  const saveQueueRef = useRef<Promise<void>>(Promise.resolve());
  const writesInFlightRef = useRef(0);

  // Write a pending save now (no-op when nothing is pending)
  const flushSave = useCallback(() => {
    if (saveTimerRef.current === null) return;
    window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = null;

    const state = editorStateRef.current;
    writesInFlightRef.current += 1;
    saveQueueRef.current = saveQueueRef.current
      .then(() => setPreference(PREF_KEY, state))
      .then(
        () => true,
        (e: unknown) => {
          console.warn('Failed to persist editor state:', e);
          return false;
        }
      )
      .then((saved) => {
        writesInFlightRef.current -= 1;
        // Still saving if more edits were scheduled or written meanwhile
        if (saveTimerRef.current !== null || writesInFlightRef.current > 0) return;
        if (saved) clearPendingEdits();
        onSavingChangeRef.current?.(false);
      });
  }, []);

  // Persist the latest state shortly after the last change
  const scheduleSave = useCallback(() => {
    if (!isHydratedRef.current) return;
    window.clearTimeout(saveTimerRef.current ?? undefined);
    saveTimerRef.current = window.setTimeout(flushSave, SAVE_DELAY_MS);
    onSavingChangeRef.current?.(true);
  }, [flushSave]);

  // Never drop pending edits when the page is hidden, closed, or reloaded, or
  // when the editor unmounts
  React.useEffect(() => {
    const backUpPendingEdits = () => {
      if (saveTimerRef.current === null && writesInFlightRef.current === 0) return;
      flushSave();
      // The IndexedDB write may not finish before the page goes away
      writePendingEdits(editorStateRef.current);
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') backUpPendingEdits();
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('pagehide', backUpPendingEdits);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('pagehide', backUpPendingEdits);
      flushSave();
    };
  }, [flushSave]);

  // Restore editor state from IndexedDB (Dexie preferences)
  React.useEffect(() => {
    // Remount within this page session: state was initialized from the snapshot
    if (sessionEditorState) {
      isHydratedRef.current = true;
      setIsHydrated(true);
      return;
    }
    let cancelled = false;
    // Edits a reload cut off from IndexedDB are newer than its copy
    const pendingEdits = readPendingEdits();
    (async () => {
      try {
        const saved = pendingEdits ?? await getPreference<EditorState | null>(PREF_KEY, null);
        if (cancelled || !saved) {
          return;
        }
        const savedTabs = saved.tabs && saved.tabs.length > 0 ? saved.tabs : [{ id: '1', label: 'Query 1', content: value }];
        const nextActiveId = saved.activeTabId || (savedTabs[0]?.id ?? '1');

        // If the user has started typing already (before hydration completes),
        // do NOT overwrite their current content. Merge saved structure but keep current value.
        let nextTabs = savedTabs;
        if (userEditedRef.current || latestValueRef.current !== initialValueRef.current) {
          nextTabs = savedTabs.map(t => t.id === nextActiveId ? { ...t, content: latestValueRef.current } : t);
        }

        setTabs(nextTabs);
        setActiveTab(nextActiveId);
        setNextTabId(saved.nextTabId || 2);

        // Only push saved content into parent if the user hasn't edited since mount
        if (!userEditedRef.current && latestValueRef.current === initialValueRef.current) {
          const active = nextTabs.find(t => t.id === nextActiveId) || nextTabs[0];
          if (active) {
            onChange(active.content || '');
          }
        }
      } catch (e) {
        // If anything goes wrong, proceed with defaults
        console.warn('Failed to restore editor state:', e);
      } finally {
        if (!cancelled) {
          isHydratedRef.current = true;
          setIsHydrated(true);
          // Edits made before hydration were not scheduled for saving, and
          // recovered edits still need to reach IndexedDB
          if (userEditedRef.current || pendingEdits) scheduleSave();
        }
      }
    })();
    return () => { cancelled = true; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Update the active tab's content when value prop changes from parent (not from our own edit)
  React.useEffect(() => {
    // If the latest value equals what we just edited locally, skip echo update
    if (lastUserEditRef.current === value) {
      lastUserEditRef.current = null;
      return;
    }
    setTabs(prevTabs =>
      prevTabs.map(tab =>
        tab.id === activeTabRef.current ? { ...tab, content: value } : tab
      )
    );
  }, [value]);

  const handleTabChange = useCallback((tabId: string) => {
    const tab = tabs.find(t => t.id === tabId);
    if (tab) {
      setActiveTab(tabId);
      // Arrow keys move through the tab list and must not end up in the editor
      setAutoFocusTabId(null);
      onChange(tab.content);
      scheduleSave();
    }
  }, [tabs, onChange, scheduleSave]);

  const handleTabContentChange = useCallback((newContent: string) => {
    userEditedRef.current = true;
    lastUserEditRef.current = newContent;
    setTabs(prevTabs => 
      prevTabs.map(tab => 
        tab.id === activeTab ? { ...tab, content: newContent } : tab
      )
    );
    onChange(newContent);
    scheduleSave();
  }, [activeTab, onChange, scheduleSave]);

  const addNewTab = useCallback((content = '', label = `Query ${nextTabId}`) => {
    const newTab: SQLTab = {
      id: nextTabId.toString(),
      label,
      content
    };
    setTabs(prev => [...prev, newTab]);
    setNextTabId(prev => prev + 1);
    setActiveTab(newTab.id);
    setAutoFocusTabId(newTab.id);
    onChange(content);
    scheduleSave();
  }, [nextTabId, onChange, scheduleSave]);

  const renameTab = useCallback((tabId: string, label: string) => {
    setRenamingTabId(null);
    const trimmed = label.trim();
    if (!trimmed) return;
    setTabs(prev => prev.map(tab => (tab.id === tabId ? { ...tab, label: trimmed } : tab)));
    scheduleSave();
  }, [scheduleSave]);

  const openQuery = useCallback((sql: string, label?: string) => {
    const existing = tabs.find(tab => tab.content.trim() === sql.trim());
    if (existing) {
      handleTabChange(existing.id);
      return;
    }
    const current = tabs.find(tab => tab.id === activeTab);
    if (!current || current.content.trim()) {
      addNewTab(sql, label);
      return;
    }
    handleTabContentChange(sql);
    if (label) renameTab(current.id, label);
  }, [tabs, activeTab, addNewTab, handleTabChange, handleTabContentChange, renameTab]);

  // Restoring the saved tabs would replace a query opened before that
  React.useEffect(() => {
    if (!isHydrated || !queryToOpen) return;
    openQuery(queryToOpen.sql, queryToOpen.label);
    onQueryOpened();
  }, [isHydrated, queryToOpen, openQuery, onQueryOpened]);

  const closeTab = useCallback((tabId: string, e: React.SyntheticEvent) => {
    e.stopPropagation();
    if (tabs.length <= 1) return; // Don't close the last tab
    
    const tabIndex = tabs.findIndex(t => t.id === tabId);
    const closedTab = tabs[tabIndex];
    const newTabs = tabs.filter(t => t.id !== tabId);
    setTabs(newTabs);
    
    // If closing the active tab, switch to another tab
    if (activeTab === tabId) {
      const nextActiveIndex = Math.min(tabIndex, newTabs.length - 1);
      const nextActiveTab = newTabs[nextActiveIndex];
      setActiveTab(nextActiveTab.id);
      onChange(nextActiveTab.content);
      // Closing with the keyboard removes the focused element
      setAutoFocusTabId(e.type === 'keydown' ? nextActiveTab.id : null);
    }
    scheduleSave();

    if (closedTab.content.trim()) {
      toast({
        title: `Closed ${closedTab.label}`,
        action: {
          label: 'Undo',
          onClick: () => {
            setTabs(prev => [...prev.slice(0, tabIndex), closedTab, ...prev.slice(tabIndex)]);
            setActiveTab(closedTab.id);
            onChange(closedTab.content);
            scheduleSave();
          }
        }
      });
    }
  }, [tabs, activeTab, onChange, scheduleSave]);


  // Resize functionality
  const resizeTo = (newHeight: number) => setHeight(Math.max(100, Math.min(800, newHeight)));

  return (
    <div className={`${className}`}>
      <Tabs value={activeTab} onValueChange={handleTabChange}>
        <div className="flex items-center justify-between mb-2">
          <div className="flex items-center flex-1 min-w-0 mr-2 overflow-x-auto bg-muted rounded-md p-1 scrollbar-thin scrollbar-track-transparent scrollbar-thumb-gray-300 dark:scrollbar-thumb-gray-600">
              <TabsList ref={tabListRef} className="h-8 flex-nowrap whitespace-nowrap w-max justify-start bg-transparent p-0">
                {tabs.map((tab) => tab.id === renamingTabId ? (
                  <input
                    key={tab.id}
                    autoFocus
                    defaultValue={tab.label}
                    aria-label={`New name for ${tab.label}`}
                    size={Math.max(8, tab.label.length)}
                    onFocus={(e) => e.currentTarget.select()}
                    onBlur={(e) => renameTab(tab.id, e.currentTarget.value)}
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
                    className="group relative px-3 pr-6 py-1.5 whitespace-nowrap flex-shrink-0"
                  >
                    {tab.label}
                    {tabs.length > 1 && (
                      <span
                        onClick={(e: React.MouseEvent) => closeTab(tab.id, e)}
                        onMouseDown={(e) => {
                          // Prevent focusing/switching tabs when pressing the close icon
                          e.preventDefault();
                          e.stopPropagation();
                        }}
                        className="absolute right-1 inline-flex items-center justify-center h-4 w-4 rounded transition-colors text-muted-foreground hover:text-foreground hover:bg-destructive/20"
                        title={`Close ${tab.label}`}
                        aria-label={`Close ${tab.label}`}
                        role="button"
                      >
                        <XIcon size={12} />
                      </span>
                    )}
                  </TabsTrigger>
                ))}
              </TabsList>
          </div>
          <Button
            onClick={() => addNewTab()}
            variant="ghost"
            size="sm"
            className="px-2 py-1 h-8 flex-shrink-0"
            title="Add new tab"
            aria-label="Add new tab"
          >
            <PlusIcon size={16} />
          </Button>
        </div>

        {tabs.map((tab) => (
          <TabsContent key={tab.id} value={tab.id} className="mt-0">
            <SQLEditor
              // The previous editor can unmount after the new one mounted, and must not clear its ref
              ref={tab.id === activeTab ? handleRef : null}
              value={tab.content}
              onChange={handleTabContentChange}
              catalog={catalog}
              theme={theme}
              height={height}
              autoFocus={tab.id === autoFocusTabId}
              errorMarker={errorMarker}
              onRun={onRun}
              onSave={onSave}
              onSelectionChange={onSelectionChange}
              useMobilePlaceholder={useMobilePlaceholder}
            />
            {/* Resize handle. Capturing the pointer keeps the drag going outside of it. */}
            <div
              role="separator"
              aria-orientation="horizontal"
              aria-label="Resize editor"
              aria-valuenow={height}
              aria-valuemin={100}
              aria-valuemax={800}
              tabIndex={0}
              className={`h-3 cursor-ns-resize touch-none flex items-center justify-center rounded-b-md text-muted-foreground hover:bg-accent focus-visible:bg-accent focus-visible:outline-none transition-colors ${
                resizeStart ? 'bg-accent' : ''
              }`}
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture(e.pointerId);
                setResizeStart({ y: e.clientY, height });
              }}
              onPointerMove={(e) => {
                if (resizeStart) resizeTo(resizeStart.height + e.clientY - resizeStart.y);
              }}
              onLostPointerCapture={() => setResizeStart(null)}
              onKeyDown={(e) => {
                if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
                e.preventDefault();
                resizeTo(height + (e.key === 'ArrowDown' ? 20 : -20));
              }}
              title="Drag to resize editor"
            >
              <GripHorizontal className="h-3.5 w-3.5" />
            </div>
          </TabsContent>
        ))}
      </Tabs>
    </div>
  );
};

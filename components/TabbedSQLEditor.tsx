'use client';

import React, { useState, useCallback, useRef } from 'react';
import { SQLEditor } from './SQLEditor';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/Tabs';
import { Button } from '@/components/ui/Button';
import { XIcon, PlusIcon, GripVerticalIcon } from './icons';
import { getPreference, setPreference } from '@/lib/queryStore';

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
  className?: string;
  useMobilePlaceholder?: boolean;
  /** Called with `true` while edits are not yet persisted, `false` once they are. */
  onSavingChange?: (pending: boolean) => void;
}

// Persisted editor state key
const PREF_KEY = 'editorState';
// Delay after the last edit before writing to IndexedDB
const SAVE_DELAY_MS = 300;

// Latest editor state for this page session. The editor unmounts whenever the
// Query Editor tab is hidden; remounting from this snapshot avoids restoring an
// older IndexedDB copy over what was just typed.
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
  className = '',
  useMobilePlaceholder,
  onSavingChange
}) => {
  const [tabs, setTabs] = useState<SQLTab[]>(() =>
    sessionEditorState?.tabs ?? [{ id: '1', label: 'Query 1', content: value }]
  );
  const [activeTab, setActiveTab] = useState<string>(() => sessionEditorState?.activeTabId ?? '1');
  const [nextTabId, setNextTabId] = useState(() => sessionEditorState?.nextTabId ?? 2);
  const [height, setHeight] = useState(360);
  const [isResizing, setIsResizing] = useState(false);
  const resizeRef = useRef<HTMLDivElement>(null);
  const startYRef = useRef<number>(0);
  const startHeightRef = useRef<number>(0);
  const isHydratedRef = useRef<boolean>(false);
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

  const addNewTab = useCallback(() => {
    const newTab: SQLTab = {
      id: nextTabId.toString(),
      label: `Query ${nextTabId}`,
      content: ''
    };
    setTabs(prev => [...prev, newTab]);
    setNextTabId(prev => prev + 1);
    setActiveTab(newTab.id);
    onChange('');
    scheduleSave();
  }, [nextTabId, onChange, scheduleSave]);

  const closeTab = useCallback((tabId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    if (tabs.length <= 1) return; // Don't close the last tab
    
    const tabIndex = tabs.findIndex(t => t.id === tabId);
    const newTabs = tabs.filter(t => t.id !== tabId);
    setTabs(newTabs);
    
    // If closing the active tab, switch to another tab
    if (activeTab === tabId) {
      const nextActiveIndex = Math.min(tabIndex, newTabs.length - 1);
      const nextActiveTab = newTabs[nextActiveIndex];
      setActiveTab(nextActiveTab.id);
      onChange(nextActiveTab.content);
    }
    scheduleSave();
  }, [tabs, activeTab, onChange, scheduleSave]);


  // Resize functionality
  const handleMouseMove = useCallback((e: MouseEvent) => {
    if (!isResizing) return;
    
    const deltaY = e.clientY - startYRef.current;
    const newHeight = Math.max(100, Math.min(800, startHeightRef.current + deltaY));
    setHeight(newHeight);
  }, [isResizing]);

  const handleMouseUp = useCallback(() => {
    setIsResizing(false);
    document.removeEventListener('mousemove', handleMouseMove);
    document.removeEventListener('mouseup', handleMouseUp);
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
  }, [handleMouseMove]);

  const handleMouseDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    setIsResizing(true);
    startYRef.current = e.clientY;
    startHeightRef.current = height;
    
    document.addEventListener('mousemove', handleMouseMove);
    document.addEventListener('mouseup', handleMouseUp);
    document.body.style.cursor = 'ns-resize';
    document.body.style.userSelect = 'none';
  }, [height, handleMouseMove, handleMouseUp]);

  // Cleanup event listeners
  React.useEffect(() => {
    return () => {
      document.removeEventListener('mousemove', handleMouseMove);
      document.removeEventListener('mouseup', handleMouseUp);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };
  }, [handleMouseMove, handleMouseUp]);

  const currentTab = tabs.find(t => t.id === activeTab);

  return (
    <div className={`${className}`}>
      <Tabs value={activeTab} onValueChange={handleTabChange}>
        <div className="flex items-center justify-between mb-2">
          <div className="flex items-center flex-1 min-w-0 mr-2 overflow-x-auto bg-muted rounded-md p-1 scrollbar-thin scrollbar-track-transparent scrollbar-thumb-gray-300 dark:scrollbar-thumb-gray-600">
              <TabsList className="flex-nowrap whitespace-nowrap w-max justify-start bg-transparent p-0">
                {tabs.map((tab) => (
                  <TabsTrigger
                    key={tab.id}
                    value={tab.id}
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
            onClick={addNewTab}
            variant="ghost"
            size="sm"
            className="px-2 py-1 h-8 flex-shrink-0"
            title="Add new tab"
          >
            <PlusIcon size={16} />
          </Button>
        </div>

        {tabs.map((tab) => (
          <TabsContent key={tab.id} value={tab.id} className="mt-0">
            <div className="relative overflow-hidden rounded-none">
              <SQLEditor
                value={tab.content}
                onChange={handleTabContentChange}
                style={{ height: `${height}px` }}
                useMobilePlaceholder={useMobilePlaceholder}
              />
              {/* Resize handle */}
              <div
                ref={resizeRef}
                className={`absolute bottom-0 left-0 right-0 h-3 cursor-ns-resize flex items-center justify-center group hover:bg-gray-200/50 dark:hover:bg-gray-700/50 transition-colors ${
                  isResizing ? 'bg-gray-300/70 dark:bg-gray-600/70' : ''
                }`}
                onMouseDown={handleMouseDown}
                title="Drag to resize editor"
              >
                <GripVerticalIcon size={14} className="text-gray-400 group-hover:text-gray-600 dark:group-hover:text-gray-300" />
              </div>
            </div>
          </TabsContent>
        ))}
      </Tabs>
    </div>
  );
};

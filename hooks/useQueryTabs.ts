'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { backUpEditorState, nextLabel, openEditorState, saveEditorState, type EditorState, type QueryTab } from '@/lib/editorStore';
import { logger } from '@/lib/logger';

export interface QueryToOpen {
  sql: string;
  label?: string;
  savedQueryId?: number;
}

export interface QueryTabs {
  tabs: readonly QueryTab[];
  activeTab: QueryTab;
  /** The tab whose editor takes the focus when it appears */
  focusTabId: string | null;
  /** Show a tab, and let its editor take the focus if asked to. */
  select: (id: string, isFocused?: boolean) => void;
  edit: (id: string, content: string) => void;
  update: (id: string, changes: Partial<Pick<QueryTab, 'label' | 'savedQueryId'>>) => void;
  /** Open an empty tab. */
  add: () => void;
  /**
   * Show a query without overwriting anything: in the tab that already holds it,
   * in the current tab if that is empty, otherwise in a new tab. Returns the tab's id.
   */
  open: (query: QueryToOpen) => string;
  /** Add tabs with these queries behind the others, leaving out queries that are open already. */
  addAll: (tabs: readonly Pick<QueryTab, 'label' | 'content' | 'savedQueryId'>[]) => void;
  /** Close a tab, unless it is the last one. Returns a function that brings it back. */
  close: (id: string, focusNext: boolean) => (() => void) | null;
}

interface State extends EditorState {
  focusTabId: string | null;
}

/** Delay after the last change before writing to IndexedDB */
const SAVE_DELAY_MS = 300;

/**
 * The query tabs of this window, saved shortly after every change.
 * @param onSavingChange - Called with `true` while changes are not saved yet, `false` once they are
 */
export function useQueryTabs(onSavingChange: (isPending: boolean) => void): QueryTabs {
  const [state, setState] = useState<State>({ tabs: [{ id: '1', label: 'Query 1', content: '' }], activeTabId: '1', focusTabId: null });
  // The current state for callbacks, which can run several times between two renders
  const stateRef = useRef(state);
  const saving = useRef({ isRestored: false, timer: 0, writes: 0, onChange: onSavingChange });
  useEffect(() => {
    saving.current.onChange = onSavingChange;
  }, [onSavingChange]);

  const save = useCallback(() => {
    const { timer } = saving.current;
    if (timer === 0) return;
    window.clearTimeout(timer);
    saving.current.timer = 0;
    saving.current.writes++;
    const { tabs, activeTabId } = stateRef.current;
    saveEditorState({ tabs, activeTabId })
      .catch((error) => logger.warn('Could not save the query tabs:', error))
      .finally(() => {
        saving.current.writes--;
        if (saving.current.writes === 0 && saving.current.timer === 0) saving.current.onChange(false);
      });
  }, []);

  const change = useCallback((update: (previous: State) => State) => {
    const next = update(stateRef.current);
    if (next === stateRef.current) return;
    stateRef.current = next;
    setState(next);
    if (!saving.current.isRestored) return;
    window.clearTimeout(saving.current.timer);
    saving.current.timer = window.setTimeout(save, SAVE_DELAY_MS);
    saving.current.onChange(true);
  }, [save]);

  useEffect(() => {
    let isCurrent = true;
    openEditorState().then((saved) => {
      if (!isCurrent || saving.current.isRestored) return;
      // Something may have been written or opened before the saved tabs were back
      const early = stateRef.current.tabs.filter(({ content }) => content.trim());
      if (saved) change(() => ({ ...saved, focusTabId: null }));
      saving.current.isRestored = true;
      if (saved && early.length > 0) {
        change((previous) => {
          const added = early.map(({ content, label }) => ({ id: crypto.randomUUID(), content, label: /^Query \d+$/.test(label) ? nextLabel(previous.tabs) : label }));
          const { id } = added[added.length - 1];
          return { tabs: [...previous.tabs, ...added], activeTabId: id, focusTabId: id };
        });
      }
    });
    return () => { isCurrent = false; };
  }, [change]);

  // Never lose changes when the page is hidden, closed or reloaded
  useEffect(() => {
    const backUp = () => {
      if (saving.current.timer === 0 && saving.current.writes === 0) return;
      const { tabs, activeTabId } = stateRef.current;
      backUpEditorState({ tabs, activeTabId });
      save();
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') backUp();
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('pagehide', backUp);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('pagehide', backUp);
      save();
    };
  }, [save]);

  const select = useCallback((id: string, isFocused = false) => {
    change((previous) => (previous.activeTabId === id ? previous : { ...previous, activeTabId: id, focusTabId: isFocused ? id : null }));
  }, [change]);

  const patch = useCallback((id: string, changes: Partial<QueryTab>) => {
    change((previous) => ({ ...previous, tabs: previous.tabs.map((tab) => (tab.id === id ? { ...tab, ...changes } : tab)) }));
  }, [change]);

  const edit = useCallback((id: string, content: string) => {
    if (stateRef.current.tabs.find((tab) => tab.id === id)?.content !== content) patch(id, { content });
  }, [patch]);

  const insert = useCallback((tab: Omit<QueryTab, 'id' | 'label'> & { label?: string }): string => {
    const id = crypto.randomUUID();
    change((previous) => ({
      tabs: [...previous.tabs, { ...tab, id, label: tab.label ?? nextLabel(previous.tabs) }],
      activeTabId: id,
      focusTabId: id,
    }));
    return id;
  }, [change]);

  const open = useCallback(({ sql, label, savedQueryId }: QueryToOpen): string => {
    const { tabs, activeTabId } = stateRef.current;
    const existing = tabs.find((tab) => tab.content.trim() === sql.trim() || (savedQueryId !== undefined && tab.savedQueryId === savedQueryId));
    if (existing) {
      select(existing.id);
      return existing.id;
    }
    const current = tabs.find((tab) => tab.id === activeTabId);
    if (!current || current.content.trim()) return insert({ content: sql, label, savedQueryId });
    patch(current.id, { content: sql, label: label ?? current.label, savedQueryId });
    return current.id;
  }, [insert, patch, select]);

  const addAll = useCallback((added: readonly Pick<QueryTab, 'label' | 'content' | 'savedQueryId'>[]) => {
    change((previous) => {
      const isOpen = (content: string) => previous.tabs.some((tab) => tab.content.trim() === content.trim());
      const missing = added.filter(({ content }) => !isOpen(content)).map((tab) => ({ ...tab, id: crypto.randomUUID() }));
      if (missing.length === 0) return previous;
      // A single empty tab makes room for them
      const [only] = previous.tabs;
      const isUnused = previous.tabs.length === 1 && !only.content.trim();
      return isUnused ? { tabs: missing, activeTabId: missing[0].id, focusTabId: null } : { ...previous, tabs: [...previous.tabs, ...missing] };
    });
  }, [change]);

  const close = useCallback((id: string, focusNext: boolean) => {
    const { tabs } = stateRef.current;
    const position = tabs.findIndex((tab) => tab.id === id);
    if (position === -1 || tabs.length === 1) return null;
    const closed = tabs[position];
    change((previous) => {
      const remaining = previous.tabs.filter((tab) => tab !== closed);
      if (previous.activeTabId !== id) return { ...previous, tabs: remaining };
      const next = remaining[Math.min(position, remaining.length - 1)];
      return { tabs: remaining, activeTabId: next.id, focusTabId: focusNext ? next.id : null };
    });
    return () => change((previous) => ({
      tabs: [...previous.tabs.slice(0, position), closed, ...previous.tabs.slice(position)],
      activeTabId: id,
      focusTabId: null,
    }));
  }, [change]);

  return {
    tabs: state.tabs,
    activeTab: state.tabs.find(({ id }) => id === state.activeTabId) ?? state.tabs[0],
    focusTabId: state.focusTabId,
    select,
    edit,
    update: patch,
    add: useCallback(() => void insert({ content: '' }), [insert]),
    open,
    addAll,
    close,
  };
}

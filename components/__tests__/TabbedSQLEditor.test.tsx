import React, { act, createRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useQueryTabs, type QueryTabs } from '@/hooks/useQueryTabs';
import { db, setPreference } from '@/lib/queryStore';
import type { SQLEditorHandle } from '../SQLEditor';
import { TabbedSQLEditor } from '../TabbedSQLEditor';

// React refuses act() outside of a declared test environment
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
// jsdom does no layout, which the editor and the tab strip ask for
Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
Element.prototype.scrollIntoView = () => {};

let root: Root;
let queryTabs: QueryTabs;
const editor = createRef<SQLEditorHandle>();
const runText = () => editor.current?.getRunText('all').text;
const waitForText = (text: string) => vi.waitFor(async () => {
  await act(async () => {}); // Applies updates that came from outside of React
  expect(runText()).toBe(text);
});
const tabNames = () => Array.from(document.querySelectorAll('[role=tab]'), (tab) => tab.textContent);
const click = (label: string) => act(async () => document.querySelector<HTMLElement>(`[aria-label="${label}"]`)!.click());

const ignoreSaving = () => {};
const noTabs = new Set<string>();
const Harness: React.FC = () => {
  queryTabs = useQueryTabs(ignoreSaving);
  return (
    <TabbedSQLEditor
      handleRef={editor}
      queryTabs={queryTabs}
      runningTabIds={noTabs}
      onTabClose={() => {}}
      catalog={{ tables: [], functions: [] }}
      theme="dark"
      onRun={() => {}}
      onSave={() => {}}
    />
  );
};

beforeEach(async () => {
  await setPreference('editorState', {
    tabs: [{ id: '1', label: 'First', content: 'SELECT 1' }, { id: '2', label: 'Second', content: 'SELECT 2' }],
    activeTabId: '2',
  });
  const container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
  act(() => root.render(<Harness />));
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
});

describe('TabbedSQLEditor', () => {
  // Radix mounts the panel of a new tab before it hides the previous one, whose
  // editor must not take the handle down with it: Run would silently do nothing
  it('runs the visible tab, whether restored, opened or added, and overwrites none', async () => {
    // Opened before the saved tabs are back, which must not replace it
    act(() => void queryTabs.open({ sql: 'SELECT 3', label: 'Early' }));
    await waitForText('SELECT 3');
    await vi.waitFor(() => expect(tabNames()).toEqual(['First', 'Second', 'Early']));
    await waitForText('SELECT 3');

    await act(async () => queryTabs.open({ sql: 'SELECT 2' }));
    await waitForText('SELECT 2');
    await click('Add new tab');
    await waitForText('');
    await act(async () => queryTabs.open({ sql: 'SELECT 4' }));
    await waitForText('SELECT 4');
    expect(tabNames()).toEqual(['First', 'Second', 'Early', 'Query 1']);
    await click('Close Query 1');
    await waitForText('SELECT 3');

    // Everything is saved, and only under the id of this window
    await vi.waitFor(async () => {
      const [saved, ...others] = await db.preferences.toArray();
      expect(others).toEqual([]);
      expect(saved.value.tabs.map(({ content }: { content: string }) => content)).toEqual(['SELECT 1', 'SELECT 2', 'SELECT 3']);
    });
  });
});

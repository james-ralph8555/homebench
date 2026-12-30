import React, { act, createRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setPreference } from '@/lib/queryStore';
import type { SQLEditorHandle } from '../SQLEditor';
import { TabbedSQLEditor } from '../TabbedSQLEditor';

// React refuses act() outside of a declared test environment
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
// jsdom does no layout, which the editor and the tab strip ask for
Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
Element.prototype.scrollIntoView = () => {};

let root: Root;
let openQuery: (sql: string, label?: string) => void;
const editor = createRef<SQLEditorHandle>();
const runText = () => editor.current?.getRunText('all').text;
const waitForText = (text: string) => vi.waitFor(async () => {
  await act(async () => {}); // Applies updates that came from outside of React
  expect(runText()).toBe(text);
});
const tabNames = () => Array.from(document.querySelectorAll('[role=tab]'), (tab) => tab.textContent);

const Harness: React.FC = () => {
  const [sql, setSql] = React.useState('');
  const [queryToOpen, setQueryToOpen] = React.useState<{ sql: string; label?: string } | null>(null);
  openQuery = (query, label) => setQueryToOpen({ sql: query, label });
  return (
    <TabbedSQLEditor
      handleRef={editor}
      value={sql}
      onChange={setSql}
      queryToOpen={queryToOpen}
      onQueryOpened={() => setQueryToOpen(null)}
      catalog={{ tables: [], functions: [] }}
      theme="dark"
      onRun={() => {}}
      onSave={() => {}}
      useMobilePlaceholder={false}
    />
  );
};

beforeEach(async () => {
  await setPreference('editorState', {
    tabs: [{ id: '1', label: 'First', content: 'SELECT 1' }, { id: '2', label: 'Second', content: 'SELECT 2' }],
    activeTabId: '2',
    nextTabId: 3,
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
  // Radix mounts the panel of a new tab before it removes the previous one, whose
  // editor must not take the handle down with it: Run would silently do nothing
  it('runs the visible tab, whether restored, opened or added', async () => {
    // Opened before the saved tabs are back, which must not replace it
    act(() => openQuery('SELECT 3', 'Early'));
    await waitForText('SELECT 3');
    expect(tabNames()).toEqual(['First', 'Second', 'Early']);
    await act(async () => openQuery('SELECT 2'));
    await waitForText('SELECT 2');
    await act(async () => document.querySelector<HTMLElement>('[aria-label="Add new tab"]')!.click());
    await waitForText('');
    await act(async () => openQuery('SELECT 4'));
    await waitForText('SELECT 4');
    await act(async () => document.querySelector<HTMLElement>('[aria-label="Close Query 4"]')!.click());
    await waitForText('SELECT 3');
  });
});

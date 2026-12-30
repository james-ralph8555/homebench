import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EditorState } from '../editorStore';
import { db, setPreference } from '../queryStore';

type Store = typeof import('../editorStore');

/** Which window holds each lock. Closing a window releases its locks, like in a browser. */
const locks = new Map<string, Window>();

/** A browser window with its own session storage and copy of the module */
class Window {
  store!: Store;
  constructor(private session = new Map<string, string>()) {}

  async open(): Promise<EditorState | null> {
    const { session } = this;
    vi.stubGlobal('sessionStorage', { getItem: (key: string) => session.get(key) ?? null, setItem: (key: string, value: string) => session.set(key, value) });
    vi.stubGlobal('navigator', {
      locks: {
        request: async (name: string, options: LockOptions, callback: (lock: object | null) => unknown) => {
          const owner = locks.get(name);
          if (owner && owner !== this) {
            if (options.ifAvailable) return callback(null);
            throw new DOMException('', 'TimeoutError');
          }
          locks.set(name, this);
          return callback({});
        },
      },
    });
    vi.resetModules();
    this.store = await import('../editorStore');
    return this.store.openEditorState();
  }

  close(): void {
    for (const [name, owner] of locks) if (owner === this) locks.delete(name);
  }

  /** What the browser does for "Duplicate tab" */
  duplicate(): Window {
    return new Window(new Map(this.session));
  }
}

const state = (...contents: string[]): EditorState => ({
  tabs: contents.map((content, i) => ({ id: String(i + 1), label: `Query ${i + 1}`, content })),
  activeTabId: String(contents.length),
});
const contents = (saved: EditorState | null) => saved?.tabs.map(({ content }) => content);

beforeEach(async () => {
  locks.clear();
  localStorage.clear();
  // The windows below load modules anew, but there is only one database
  await db.preferences.clear();
});
afterEach(() => vi.unstubAllGlobals());

describe('editorStore', () => {
  it('gives a reloaded window its own tabs back, and a second window none of them', async () => {
    const first = new Window();
    expect(await first.open()).toBeNull();
    await first.store.saveEditorState(state('SELECT 1', ''));

    const second = new Window();
    expect(await second.open()).toBeNull();
    await second.store.saveEditorState(state('SELECT 2'));

    first.close();
    // Also the empty tab and the choice of the active one
    expect(await first.open()).toEqual(state('SELECT 1', ''));
    second.close();
    expect(contents(await second.open())).toEqual(['SELECT 2']);
  });

  it('collects the tabs of all closed windows in the next one', async () => {
    const [first, second] = [new Window(), new Window()];
    await first.open();
    await first.store.saveEditorState(state('SELECT 1', 'shared'));
    await second.open();
    await new Promise((resolve) => setTimeout(resolve, 5));
    await second.store.saveEditorState(state('SELECT 2', '', 'shared'));
    first.close();
    second.close();

    const next = new Window();
    const restored = await next.open();
    // The window used last comes back as it was; copies are left out of the others
    expect(contents(restored)).toEqual(['SELECT 2', '', 'shared', 'SELECT 1']);
    expect(new Set(restored?.tabs.map(({ id }) => id)).size).toBe(4);
    expect(restored?.tabs.map(({ label }) => label)).toEqual(['Query 1', 'Query 2', 'Query 3', 'Query 4']);
    next.close();
    // They moved rather than being copied
    expect(contents(await new Window().open())).toHaveLength(4);
  });

  it('starts a duplicated window with a copy that is saved separately', async () => {
    const original = new Window();
    await original.open();
    await original.store.saveEditorState(state('SELECT 1'));
    const copy = original.duplicate();
    expect(contents(await copy.open())).toEqual(['SELECT 1']);
    await copy.store.saveEditorState(state('SELECT 1 + 1'));

    original.close();
    expect(contents(await original.open())).toEqual(['SELECT 1']);
  });

  it('takes over the tabs that versions before this one shared between windows', async () => {
    await setPreference('editorState', { ...state('SELECT 1', 'SELECT 2'), nextTabId: 3 });
    expect(await new Window().open()).toEqual(state('SELECT 1', 'SELECT 2'));
    expect((await db.preferences.toArray()).map(({ key }) => key)).not.toContain('editorState');
  });

  it('prefers what was backed up while the page was closing', async () => {
    const window = new Window();
    await window.open();
    await window.store.saveEditorState(state('SELECT old'));
    window.store.backUpEditorState(state('SELECT new'));
    window.close();
    expect(contents(await window.open())).toEqual(['SELECT new']);
    // It was used once and does not come back over later changes
    await window.store.saveEditorState(state('SELECT newer'));
    window.close();
    expect(contents(await window.open())).toEqual(['SELECT newer']);
  });
});

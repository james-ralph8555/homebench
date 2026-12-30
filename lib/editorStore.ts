/**
 * Keeps the query tabs of each browser window in IndexedDB.
 *
 * Every window saves under an id of its own, so windows cannot overwrite each
 * other's tabs. It holds a Web Lock on that id for as long as it is open. A
 * window that starts takes over the tabs saved under ids nobody holds any more,
 * which brings back the tabs of all windows that were closed.
 */

import { logger } from './logger';
import { db, setPreference } from './queryStore';

export interface QueryTab {
  id: string;
  label: string;
  content: string;
  /** The saved query this tab was opened from or saved as */
  savedQueryId?: number;
}

export interface EditorState {
  tabs: QueryTab[];
  activeTabId: string;
}

/** Earlier versions shared one state between all windows, saved without an id. */
const SHARED_ID = '';
const STATE_KEY = 'editorState';
const BACKUP_KEY = 'homebench:pendingEditorState';
/** In session storage, which a window keeps when it is reloaded */
const WINDOW_ID_KEY = 'homebench:editorWindow';

const keyFor = (base: string, id: string) => (id === SHARED_ID ? base : `${base}:${id}`);
const idFrom = (base: string, key: string) => (key === base ? SHARED_ID : key.startsWith(`${base}:`) ? key.slice(base.length + 1) : null);

let windowId: string = crypto.randomUUID();
let opening: Promise<EditorState | null> | null = null;

/** The tabs to start with, or null if there are none yet. Call once saving should begin; later calls get the same tabs. */
export function openEditorState(): Promise<EditorState | null> {
  opening ??= restore().catch((error) => {
    logger.warn('Could not restore the query tabs:', error);
    return null;
  });
  return opening;
}

export async function saveEditorState(state: EditorState): Promise<void> {
  await setPreference(keyFor(STATE_KEY, windowId), state);
  localStorage.removeItem(keyFor(BACKUP_KEY, windowId));
}

/** The tabs of all windows, open or closed. */
export async function readAllTabs(): Promise<QueryTab[]> {
  const saved = await Promise.all([...(await listIds())].map(read));
  return mergeStates(saved.filter((state) => state !== null).sort((a, b) => b.savedAt - a.savedAt).map(({ state }) => state))?.tabs ?? [];
}

/** Save without waiting, for a page that is about to go away: it can cut off a write to IndexedDB. */
export function backUpEditorState(state: EditorState): void {
  try {
    localStorage.setItem(keyFor(BACKUP_KEY, windowId), JSON.stringify(state));
  } catch (error) {
    logger.warn('Could not back up the query tabs:', error);
  }
}

async function restore(): Promise<EditorState | null> {
  const previousId = sessionStorage.getItem(WINDOW_ID_KEY);
  // The reloaded page may take a moment to give up its lock. If it never does, the
  // browser duplicated the window along with its session storage.
  const isReload = previousId !== null && await hold(previousId, 1000);
  if (isReload) windowId = previousId;
  else await hold(windowId);
  sessionStorage.setItem(WINDOW_ID_KEY, windowId);

  const abandonedIds: string[] = [];
  for (const id of await listIds()) {
    if (id !== previousId && id !== windowId && await hold(id)) abandonedIds.push(id);
  }
  const own = previousId === null ? null : await read(previousId);
  const abandoned = (await Promise.all(abandonedIds.map(read))).filter((saved) => saved !== null)
    .sort((a, b) => b.savedAt - a.savedAt);
  const state = mergeStates([...(own ? [own] : []), ...abandoned].map((saved) => saved.state));
  if (!state) return null;

  await db.transaction('rw', db.preferences, async () => {
    await setPreference(keyFor(STATE_KEY, windowId), state);
    await db.preferences.where('key').anyOf(abandonedIds.map((id) => keyFor(STATE_KEY, id))).delete();
  });
  for (const id of [windowId, ...abandonedIds]) localStorage.removeItem(keyFor(BACKUP_KEY, id));
  return state;
}

/**
 * Hold a window's id until this page goes away. Resolves false if another
 * window has it and does not give it up within `waitMs`.
 */
function hold(id: string, waitMs = 0): Promise<boolean> {
  if (!('locks' in navigator)) return Promise.resolve(true);
  return new Promise((resolve) => {
    const options: LockOptions = waitMs > 0 ? { signal: AbortSignal.timeout(waitMs) } : { ifAvailable: true };
    navigator.locks.request(`homebench:editor:${id}`, options, (lock) => {
      resolve(lock !== null);
      return lock === null ? undefined : new Promise<void>(() => {});
    }).catch(() => resolve(false));
  });
}

async function listIds(): Promise<Set<string>> {
  const saved = await db.preferences.where('key').startsWith(STATE_KEY).primaryKeys();
  const keys = (await db.preferences.bulkGet(saved)).map((preference) => idFrom(STATE_KEY, preference?.key ?? ''));
  const backups = Object.keys(localStorage).map((key) => idFrom(BACKUP_KEY, key));
  return new Set([...keys, ...backups].filter((id) => id !== null));
}

async function read(id: string): Promise<{ state: EditorState; savedAt: number } | null> {
  // A backup only exists while it is newer than what is in IndexedDB
  const backup = parse(localStorage.getItem(keyFor(BACKUP_KEY, id)));
  if (backup) return { state: backup, savedAt: Date.now() };
  const saved = await db.preferences.where('key').equals(keyFor(STATE_KEY, id)).first();
  return saved && isEditorState(saved.value) ? { state: saved.value, savedAt: saved.updatedAt.getTime() } : null;
}

function parse(text: string | null): EditorState | null {
  try {
    const value: unknown = JSON.parse(text ?? 'null');
    return isEditorState(value) ? value : null;
  } catch {
    return null;
  }
}

function isEditorState(value: unknown): value is EditorState {
  return typeof value === 'object' && value !== null
    && 'tabs' in value && Array.isArray(value.tabs) && value.tabs.length > 0
    && 'activeTabId' in value && typeof value.activeTabId === 'string';
}

/** `Query 3` when the highest number in use is 2. */
export function nextLabel(tabs: readonly QueryTab[]): string {
  const numbers = tabs.map(({ label }) => Number(/^Query (\d+)$/.exec(label)?.[1] ?? 0));
  return `Query ${Math.max(0, ...numbers) + 1}`;
}

/** The first state with the tabs of the others added, except for empty ones and queries it has already. */
export function mergeStates([first, ...others]: readonly EditorState[]): EditorState | null {
  if (!first) return null;
  const tabs = first.tabs.map(({ id, label, content, savedQueryId }): QueryTab => ({ id, label, content, savedQueryId }));
  for (const { id, label, content, savedQueryId } of others.flatMap((state) => state.tabs)) {
    if (!content.trim() || tabs.some((tab) => tab.content.trim() === content.trim())) continue;
    const isTaken = (key: 'id' | 'label', value: string) => tabs.some((tab) => tab[key] === value);
    tabs.push({
      id: isTaken('id', id) ? crypto.randomUUID() : id,
      label: isTaken('label', label) ? nextLabel(tabs) : label,
      content,
      savedQueryId,
    });
  }
  return { tabs, activeTabId: tabs.some(({ id }) => id === first.activeTabId) ? first.activeTabId : tabs[0].id };
}

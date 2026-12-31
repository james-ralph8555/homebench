import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_MULTITAB_CONFIG } from '../multitab/types';

/** How long a stolen lock takes to arrive after its former holder noticed the loss */
const STEAL_DELAY_MS = 30;

/** Web Locks for one lock, shared by all tabs of a test. */
function createLocks() {
  let holder: { lose: (error: unknown) => void } | null = null;
  const queue: (() => void)[] = [];
  const grantNext = () => { if (!holder) queue.shift()?.(); };
  return {
    request(_name: string, options: LockOptions, callback: (lock: object | null) => unknown): Promise<unknown> {
      return new Promise((resolve, reject) => {
        const grant = () => {
          const self = { lose: reject };
          holder = self;
          Promise.resolve(callback({})).then((result) => {
            if (holder === self) holder = null;
            resolve(result);
            grantNext();
          }, reject);
        };
        if (options.steal) {
          holder?.lose(new DOMException('Lock broken by another request', 'AbortError'));
          holder = { lose: () => {} };
          setTimeout(grant, STEAL_DELAY_MS);
        } else if (!holder) {
          grant();
        } else if (options.ifAvailable) {
          resolve(callback(null));
        } else {
          queue.push(grant);
          options.signal?.addEventListener('abort', () => {
            queue.splice(queue.indexOf(grant), 1);
            reject(options.signal!.reason);
          });
        }
      });
    },
  };
}

/** A tab with modules of its own, as in a separate window */
async function openTab(openDatabase = async () => {}, closeDatabase = async () => {}) {
  vi.resetModules();
  const boot = await import('../multitab/boot');
  const client = await import('../multitab/client');
  await boot.boot({ onBecomeLeader: openDatabase, onStepDown: closeDatabase });
  return { ...boot, ...client };
}

let tabs: Awaited<ReturnType<typeof openTab>>[] = [];

beforeEach(() => {
  vi.stubGlobal('navigator', { ...navigator, locks: createLocks() });
});

afterEach(() => {
  tabs.forEach((tab) => tab.cleanup());
  tabs = [];
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('starting', () => {
  it('does not wait for the answer of a page that has gone away', async () => {
    // Chromium keeps a page in memory after someone leaves it, until another one wants its lock
    const channel = new BroadcastChannel(DEFAULT_MULTITAB_CONFIG.channelName);
    void navigator.locks.request(DEFAULT_MULTITAB_CONFIG.lockName, {}, () => new Promise<void>((leave) => {
      channel.onmessage = ({ data }) => { if (data.type === 'connect') leave(); };
    }));
    const warn = vi.spyOn(console, 'warn');
    let finishOpening = () => {};
    const openDatabase = vi.fn(() => new Promise<void>((resolve) => { finishOpening = resolve; }));
    const onStarted = vi.fn();
    const starting = openTab(openDatabase).then((tab) => {
      onStarted();
      return tab;
    });

    // Includes loading the modules, which takes a while on slow machines. Waiting in vain would take 5 s.
    await vi.waitFor(() => expect(openDatabase).toHaveBeenCalled(), { timeout: 4000 });
    // Nothing can be queried before the database is open
    expect(onStarted).not.toHaveBeenCalled();
    finishOpening();
    tabs = [await starting];
    channel.close();
    expect(tabs[0].getMultiTabState().isLeader).toBe(true);
    // As it does after waiting in vain
    expect(warn).not.toHaveBeenCalled();
  });
});

describe('ensureLeader', () => {
  it('takes over from a page that was left, before a request to it gets lost', async () => {
    const channel = new BroadcastChannel(DEFAULT_MULTITAB_CONFIG.channelName);
    let isLeft = false;
    void navigator.locks.request(DEFAULT_MULTITAB_CONFIG.lockName, {}, () => new Promise<void>((drop) => {
      channel.onmessage = ({ data }) => {
        // Chromium drops such a page when it gets a message
        if (isLeft) drop();
        else if (data.type === 'connect') channel.postMessage({ type: 'connect_ack' });
      };
    }));
    tabs = [await openTab()];
    const [tab] = tabs;
    await tab.ensureLeader();
    expect(tab.getMultiTabState().isLeader).toBe(false);

    isLeft = true;
    await tab.ensureLeader();
    expect(tab.getMultiTabState().isLeader).toBe(true);
    channel.close();
  });

  it('waits while the database moves to another tab', async () => {
    let isMoved: Promise<boolean> | undefined;
    // Asks at a moment when nobody leads
    const first = await openTab(undefined, async () => {
      isMoved = second.ensureLeader().then(() => third.getMultiTabState().isLeader);
    });
    const second = await openTab();
    const third = await openTab();
    tabs = [first, second, third];
    await third.requestLeadership();
    expect(await isMoved).toBe(true);
  });
});

describe('taking control', () => {
  it('leaves the former leader connected to the new one', async () => {
    tabs = [await openTab(), await openTab()];
    const [first, second] = tabs;
    expect(first.getMultiTabState().isLeader).toBe(true);
    expect(second.getClientState().isConnected).toBe(true);

    await second.requestLeadership();
    expect(second.getMultiTabState().isLeader).toBe(true);
    expect(first.getMultiTabState().isLeader).toBe(false);
    await vi.waitFor(() => expect(first.getClientState().isConnected).toBe(true));
  });
});

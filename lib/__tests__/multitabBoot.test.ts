import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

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
async function openTab() {
  vi.resetModules();
  const boot = await import('../multitab/boot');
  const client = await import('../multitab/client');
  await boot.boot({ onBecomeLeader: async () => {}, onStepDown: async () => {} });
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

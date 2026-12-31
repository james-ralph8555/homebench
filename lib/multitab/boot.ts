/**
 * @fileoverview Multi-tab DuckDB boot sequence and coordination
 *
 * Leadership is a Web Lock held for as long as a tab leads. Every other tab
 * keeps a queued request for the same lock, so the browser promotes exactly
 * one of them the moment the leader's lock goes away (tab closed, crashed or
 * reloaded). "Take Control" hands the database over explicitly: the leader
 * closes its database, then the requesting tab steals the lock.
 */

import {
  ControlMessage,
  DEFAULT_MULTITAB_CONFIG,
  MultiTabConfig,
  LeaderConnectionError,
  LeaderCrashError,
  SqlRequest,
  SqlResponse,
} from './types';
import { logger } from '@/lib/logger';
import { disconnectClient, failInflightQueries, initializeClient } from './client';
import { handleBroadcastQuery } from './leader';

/**
 * Callbacks the database owner (DuckDBManager) provides for role changes.
 */
export interface LeadershipHooks {
  /** Open the database in this tab. Client queries wait until it settles. */
  onBecomeLeader: () => Promise<void>;
  /** Flush and close the database so another tab can open the OPFS file. */
  onStepDown: () => Promise<void>;
}

/** How long either side of a handoff waits for the other before giving up. */
const HANDOFF_TIMEOUT_MS = 10000;
/** How long a request waits for a sign of the leader before it is sent anyway. */
const LEADER_ANSWER_TIMEOUT_MS = 5000;

// =============================================================================
// GLOBAL STATE
// =============================================================================

let config = DEFAULT_MULTITAB_CONFIG;
let hooks: LeadershipHooks | null = null;
let tabId = '';
let isInitialized = false;
let isLeader = false;
let lastHeartbeat = Date.now();
let channel: BroadcastChannel | null = null;
let leaderPortFactory: ((port: MessagePort) => void) | null = null;
let mockPortHandler: ((event: { data: unknown }) => void) | null = null;
let heartbeatTimer: number | null = null;
/** Settles once this tab's database is open; client queries wait on it. */
let leaderReady: Promise<void> | null = null;
/** Whether this tab holds the leadership lock (kept until unload or stolen). */
let holdsLeadershipLock = false;
/** Cancels this tab's queued leadership request. */
let queuedRequest: AbortController | null = null;
/** Set while this tab finds out whether anyone leads. */
let leaderCheck: { promise: Promise<void>; finish: () => void } | null = null;
/** Resumes leadership if a tab asked for the database but never took it. */
let handoffTimer: number | null = null;
/** Take Control request made by this tab, settled once this tab leads. */
let pendingHandoff: {
  promise: Promise<void>;
  resolve: () => void;
  reject: (error: Error) => void;
  timer: number;
} | null = null;

// =============================================================================
// LEADER ELECTION & BOOT SEQUENCE
// =============================================================================

/**
 * Initialize the multi-tab coordination system.
 * This function should be called once per tab on startup. It resolves once the
 * role is decided and, for the leader, once its database is open.
 *
 * @param leadershipHooks - Opens/closes the database when this tab's role changes
 * @param customConfig - Optional configuration overrides
 */
export async function boot(
  leadershipHooks: LeadershipHooks,
  customConfig?: Partial<MultiTabConfig>
): Promise<void> {
  if (isInitialized) {
    logger.warn('Multi-tab system already initialized');
    return;
  }

  config = { ...DEFAULT_MULTITAB_CONFIG, ...customConfig };
  hooks = leadershipHooks;
  tabId = crypto.randomUUID();
  channel = new BroadcastChannel(config.channelName);
  channel.onmessage = handleControlMessage;

  logger.info('Starting multi-tab DuckDB coordination...');

  if (!('locks' in navigator)) {
    logger.warn('Web Locks API not supported - assuming leadership');
    await startLeader();
  } else if (await acquireLeadershipLock({ ifAvailable: true })) {
    logger.info('Acquired leadership lock');
    await startLeader();
  } else {
    logger.info('Leadership lock held by another tab - becoming client');
    // Queue first so this tab is promoted as soon as the leader goes away,
    // even while the client connection is still being established. That is common:
    // Chromium keeps a page that was left in memory until another one wants its lock.
    queueLeadershipRequest();
    await startClient();
    await leaderReady;
  }

  isInitialized = true;
}

/**
 * Request the leadership lock. Resolves `true` once it is granted; the lock is
 * then held until the page unloads or another tab steals it. Resolves `false`
 * when the lock is unavailable (`ifAvailable`) or the request was aborted.
 */
function acquireLeadershipLock(options: LockOptions): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    let granted = false;
    navigator.locks
      .request(config.lockName, options, (lock) => {
        if (!lock) {
          resolve(false);
          return undefined;
        }
        granted = true;
        holdsLeadershipLock = true;
        resolve(true);
        // Never settles: the lock stays held until the page unloads or another tab steals it
        return new Promise<void>(() => {});
      })
      .catch((error: unknown) => {
        if (granted) {
          void handleLockStolen();
          return;
        }
        if (!(error instanceof DOMException && error.name === 'AbortError')) {
          logger.error('Leadership lock request failed:', error);
        }
        resolve(false);
      });
  });
}

/**
 * Wait in line for the leadership lock; the browser grants it when the current
 * leader's tab closes, crashes or reloads.
 */
function queueLeadershipRequest(): void {
  queuedRequest?.abort();
  const controller = new AbortController();
  queuedRequest = controller;

  void acquireLeadershipLock({ signal: controller.signal }).then(async (granted) => {
    if (!granted) return;
    if (queuedRequest === controller) queuedRequest = null;
    logger.info('Leadership lock granted - promoting this tab');
    try {
      await startLeader();
    } catch (error) {
      logger.error('Failed to start as leader:', error);
    }
  });
}

/**
 * Another tab stole the lock (Take Control). Make sure the database is closed,
 * then follow the new leader as a client.
 */
async function handleLockStolen(): Promise<void> {
  holdsLeadershipLock = false;
  if (handoffTimer !== null) {
    clearTimeout(handoffTimer);
    handoffTimer = null;
  }
  if (!channel) return; // Shut down

  logger.info('Another tab took control of the database');
  if (isLeader) {
    await stepDown();
  }
  queueLeadershipRequest();
  await startClient();
}

// =============================================================================
// CONTROL MESSAGES
// =============================================================================

function handleControlMessage(event: MessageEvent<ControlMessage>): void {
  const msg = event.data;

  switch (msg.type) {
    case 'hb':
      lastHeartbeat = Date.now();
      break;

    case 'connect':
      if (isLeader) handleConnectionRequest();
      break;

    case 'connect_ack':
      attachLeaderPort();
      finishLeaderCheck();
      break;

    case 'query':
      if (isLeader) void handleQueryMessage(msg.payload);
      break;

    case 'query_response':
      // Forward query responses to the client's mock port handler
      if (!isLeader && mockPortHandler) {
        const { type, ...responseData } = msg;
        logger.debug('Client received query response:', responseData);
        mockPortHandler({ data: responseData });
      }
      break;

    case 'leader_changed':
      if (isLeader) break;
      failInflightClientQueries();
      // A request sent while the new leader was still taking over went unanswered
      if (leaderPortFactory) channel?.postMessage({ type: 'connect' } satisfies ControlMessage);
      finishLeaderCheck();
      break;

    case 'handoff_request':
      void handOffLeadership(msg.from);
      break;

    case 'handoff_ready':
      if (msg.to === tabId) void completeHandoff();
      break;
  }
}

// =============================================================================
// LEADER
// =============================================================================

/**
 * Lead from this tab: announce it, open the database, and serve client queries.
 * Resolves once the database is open.
 */
async function startLeader(): Promise<void> {
  if (!hooks || !channel) {
    throw new Error('Multi-tab system not booted');
  }
  logger.info('Starting as leader tab...');

  // Flip the role and start opening the database in the same tick, so callers
  // never observe a leader without a pending database.
  isLeader = true;
  leaderReady = hooks.onBecomeLeader();

  startHeartbeat();
  // Queries sent to the previous leader will never be answered.
  channel.postMessage({ type: 'leader_changed' } satisfies ControlMessage);
  failInflightClientQueries();
  leaderPortFactory = null;
  disconnectClient();
  finishLeaderCheck();

  await leaderReady;
  logger.info('Multi-tab system initialized as LEADER');
  finishHandoff();
}

/**
 * Stop leading and close the database. The lock stays held until the caller
 * releases it or another tab steals it.
 */
async function stepDown(): Promise<void> {
  isLeader = false;
  leaderReady = null;
  stopHeartbeat();
  try {
    await hooks?.onStepDown();
  } catch (error) {
    logger.error('Failed to close database while stepping down:', error);
  }
}

/**
 * Start broadcasting heartbeat messages
 */
function startHeartbeat(): void {
  stopHeartbeat();
  heartbeatTimer = window.setInterval(() => {
    channel?.postMessage({ type: 'hb' } satisfies ControlMessage);
  }, config.heartbeatInterval);
}

function stopHeartbeat(): void {
  if (heartbeatTimer !== null) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
}

/**
 * Handle incoming client connection requests
 */
function handleConnectionRequest(): void {
  logger.debug('Leader received connection request');

  // Queries are handled directly via BroadcastChannel; acknowledging tells the
  // client a leader is listening.
  channel?.postMessage({ type: 'connect_ack' } satisfies ControlMessage);
}

/**
 * Handle query messages from clients via BroadcastChannel
 */
async function handleQueryMessage(queryData: SqlRequest): Promise<void> {
  logger.debug('Leader handling query:', queryData);

  try {
    // Client queries can arrive while this tab is still opening its database.
    await leaderReady;
    const activeChannel = channel;
    if (!activeChannel) return;
    await handleBroadcastQuery(queryData, activeChannel);
    logger.debug('Leader completed query:', queryData.id);
  } catch (error) {
    logger.error('Leader failed to handle query:', error);
    const errorResponse: SqlResponse = {
      id: queryData.id,
      ok: false,
      error: error instanceof Error ? error.message : String(error)
    };
    channel?.postMessage({ type: 'query_response', ...errorResponse });
  }
}

// =============================================================================
// TAKE CONTROL (HANDOFF)
// =============================================================================

/**
 * Ask the current leader to hand the database to this tab ("Take Control").
 * Resolves once this tab leads with its database open.
 */
export function requestLeadership(): Promise<void> {
  if (isLeader) {
    return leaderReady ?? Promise.resolve();
  }
  if (pendingHandoff) {
    return pendingHandoff.promise;
  }
  const activeChannel = channel;
  if (!activeChannel || !('locks' in navigator)) {
    return Promise.reject(new LeaderConnectionError('Multi-tab coordination is not available'));
  }

  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  const timer = window.setTimeout(() => {
    finishHandoff(new LeaderConnectionError('The tab that owns the database did not respond'));
  }, HANDOFF_TIMEOUT_MS);
  pendingHandoff = { promise, resolve, reject, timer };

  logger.info('Requesting database control from leader...');
  activeChannel.postMessage({ type: 'handoff_request', from: tabId } satisfies ControlMessage);
  return promise;
}

/**
 * Leader side of Take Control: close the database, then let the requester
 * steal the lock. If it never does, resume leading so the database is not
 * left without an owner.
 */
async function handOffLeadership(requester: string): Promise<void> {
  // Ignore while not leading, while a handoff is underway, or without Web Locks.
  if (!isLeader || !holdsLeadershipLock) return;

  logger.info('Handing database over to another tab...');
  await stepDown();
  channel?.postMessage({ type: 'handoff_ready', to: requester } satisfies ControlMessage);

  handoffTimer = window.setTimeout(() => {
    handoffTimer = null;
    if (holdsLeadershipLock && !isLeader) {
      logger.warn('Handoff was not completed - resuming leadership');
      startLeader().catch((error) => logger.error('Failed to resume leadership:', error));
    }
  }, HANDOFF_TIMEOUT_MS);
}

/**
 * Requester side of Take Control: the leader has closed its database, so steal
 * its lock and open the database here.
 */
async function completeHandoff(): Promise<void> {
  if (!pendingHandoff) return;
  // Opening the database can take a while; the leader is already waiting on us.
  clearTimeout(pendingHandoff.timer);

  queuedRequest?.abort();
  queuedRequest = null;
  await acquireLeadershipLock({ steal: true });

  try {
    await startLeader();
  } catch (error) {
    finishHandoff(error instanceof Error ? error : new Error(String(error)));
  }
}

/**
 * Settle this tab's pending Take Control request, if any.
 */
function finishHandoff(error?: Error): void {
  const handoff = pendingHandoff;
  if (!handoff) return;
  pendingHandoff = null;
  clearTimeout(handoff.timer);
  if (error) {
    handoff.reject(error);
  } else {
    handoff.resolve();
  }
}

// =============================================================================
// CLIENT
// =============================================================================

/**
 * Initialize this tab as a client
 */
async function startClient(): Promise<void> {
  logger.info('Starting as client tab...');

  await initializeClient(requestLeaderConnection);

  if (!isLeader) logger.info('Multi-tab system initialized as CLIENT');
}

/**
 * Resolves once someone who can answer leads, which may be this tab by then. Requests wait
 * for it, because the lock can be held by a page that was left and is only kept in memory.
 * Chromium drops such a page when it gets a message, and promotes the next tab in line.
 */
export function ensureLeader(): Promise<void> {
  if (isLeader || !channel) return Promise.resolve();
  if (!leaderCheck) {
    let resolve!: () => void;
    const promise = new Promise<void>((res) => { resolve = res; });
    const timer = window.setTimeout(finishLeaderCheck, LEADER_ANSWER_TIMEOUT_MS);
    leaderCheck = {
      promise,
      finish: () => {
        clearTimeout(timer);
        resolve();
      },
    };
    channel.postMessage({ type: 'connect' } satisfies ControlMessage);
  }
  return leaderCheck.promise;
}

function finishLeaderCheck(): void {
  leaderCheck?.finish();
  leaderCheck = null;
}

/**
 * Request a dedicated connection from the leader
 */
function requestLeaderConnection(callback: (port: MessagePort) => void): void {
  if (!channel) {
    throw new LeaderConnectionError('Broadcast channel not initialized');
  }

  leaderPortFactory = callback;

  logger.info('Requesting connection to leader...');
  channel.postMessage({ type: 'connect' } satisfies ControlMessage);
}

/**
 * The leader acknowledged our connection request: hand the client a port that
 * sends queries over the BroadcastChannel.
 */
function attachLeaderPort(): void {
  const factory = leaderPortFactory;
  if (isLeader || !factory) return;

  logger.info('Received connection acknowledgment from leader');
  const mockPort = {
    postMessage: (data: unknown) => {
      logger.debug('Client sending query:', data);
      channel?.postMessage({ type: 'query', payload: data });
    },
    onmessage: null as ((event: { data: unknown }) => void) | null,
    onmessageerror: null,
    start: () => {},
    close: () => {}
  };

  // Responses arrive as `query_response` broadcasts and are forwarded here.
  mockPortHandler = (event) => mockPort.onmessage?.(event);
  leaderPortFactory = null;
  // The client only uses postMessage/onmessage/start/close, which the mock provides.
  factory(mockPort as unknown as MessagePort);
}

/**
 * Reject this tab's in-flight client queries; the leader they were sent to is gone.
 */
function failInflightClientQueries(): void {
  failInflightQueries(
    new LeaderCrashError('The tab that owns the database changed while the query was running. Run it again.')
  );
}

// =============================================================================
// CLEANUP & STATE
// =============================================================================

/**
 * Get current multi-tab state
 */
export function getMultiTabState() {
  return {
    isInitialized,
    isLeader,
    lastHeartbeat,
    timeSinceLastHeartbeat: Date.now() - lastHeartbeat,
    config,
  };
}

/**
 * Cleanup multi-tab resources.
 *
 * A held leadership lock is kept until the page unloads, so no other tab opens
 * the database file while this one is being torn down (e.g. during an OPFS
 * wipe, which reloads the page afterwards).
 */
export function cleanup(): void {
  stopHeartbeat();

  if (handoffTimer !== null) {
    clearTimeout(handoffTimer);
    handoffTimer = null;
  }
  finishHandoff(new LeaderConnectionError('Multi-tab coordination shut down'));
  finishLeaderCheck();

  queuedRequest?.abort();
  queuedRequest = null;

  try {
    channel?.close();
  } catch {}
  channel = null;

  isInitialized = false;
  isLeader = false;
  leaderReady = null;
  leaderPortFactory = null;
  mockPortHandler = null;
  hooks = null;

  logger.info('Multi-tab system cleaned up');
}

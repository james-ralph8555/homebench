/**
 * @fileoverview Multi-tab DuckDB client implementation
 * 
 * Client tabs connect to the leader and send query requests through
 * a dedicated MessagePort connection. They receive streaming results
 * and handle leader failover/reconnection.
 */

import { 
  SqlRequest, 
  SqlResponse, 
  StatementPayload,
  StreamQueryOptions, 
  PendingQuery, 
  LeaderConnectionError,
  QueryCancelledError,
  LeaderCrashError
} from './types';
import { tableFromArrays, tableFromIPC } from 'apache-arrow';
import { logger } from '@/lib/logger';
import { untilAborted, type ScriptOptions } from '@/lib/scriptRunner';
import type { QueryParameters } from '@/lib/types';
import { toErrorMessage } from '@/lib/utils';

// =============================================================================
// CLIENT STATE
// =============================================================================

let port: MessagePort | null = null;
let connectionRequestor: ((callback: (port: MessagePort) => void) => void) | null = null;
/** Ends the attempt to connect that is still waiting for an answer */
let endAttempt: (() => void) | null = null;
let inflightQueries = new Map<string, PendingQuery>();
let isReconnecting = false;
let reconnectAttempts = 0;
const maxReconnectAttempts = 5;
/** Requests waiting for a leader to connect to. */
const connectionWaiters = new Set<() => void>();
/** How long they wait. A tab has no leader for a moment while another one takes over the database. */
const CONNECTION_WAIT_MS = 5000;

// =============================================================================
// CLIENT INITIALIZATION
// =============================================================================

/**
 * Initialize the client connection system
 */
export async function initializeClient(
  requestConnection: (callback: (port: MessagePort) => void) => void
): Promise<void> {
  logger.debug('Initializing client connection...');
  
  connectionRequestor = requestConnection;
  
  try {
    await attemptConnection();
    if (port) logger.info('Client connection initialized');
  } catch (error) {
    logger.warn('Client connection failed, using fallback mode:', error);
    // For now, just continue without a real connection
    // Queries will fail gracefully and show appropriate errors
  }
}

/**
 * Attempt to connect to the leader
 */
async function attemptConnection(): Promise<void> {
  if (!connectionRequestor) {
    throw new LeaderConnectionError('Connection requestor not set');
  }
  
  return new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => {
      reject(new LeaderConnectionError('Connection timeout'));
    }, 5000);
    endAttempt = () => {
      clearTimeout(timeout);
      resolve();
    };
    
    connectionRequestor!((receivedPort: MessagePort) => {
      clearTimeout(timeout);
      port = receivedPort;
      setupPortHandling();
      isReconnecting = false;
      reconnectAttempts = 0;
      connectionWaiters.forEach((proceed) => proceed());
      resolve();
    });
  });
}

/** The connection to the leader, as soon as there is one. */
async function connectedPort(): Promise<MessagePort> {
  if (!port) {
    await new Promise<void>((resolve) => {
      const proceed = () => {
        clearTimeout(timer);
        connectionWaiters.delete(proceed);
        resolve();
      };
      const timer = setTimeout(proceed, CONNECTION_WAIT_MS);
      connectionWaiters.add(proceed);
    });
  }
  if (!port) throw new LeaderConnectionError();
  return port;
}

/**
 * Set up message handling for the leader connection
 */
function setupPortHandling(): void {
  if (!port) return;
  
  logger.debug('Client setting up port message handling');
  
  port.onmessage = (event: MessageEvent<SqlResponse>) => {
    const response = event.data;
    const pendingQuery = inflightQueries.get(response.id);
    
    if (!pendingQuery) {
      // Ignore responses for cancelled or unknown queries
      return;
    }
    
    try {
      if (response.ok) {
        // Handle different response types
        if ('chunk' in response && response.chunk) {
          // Arrow chunk
          pendingQuery.onChunk?.(response.chunk);
        } else if ('rows' in response && response.rows) {
          // JSON rows chunk
          pendingQuery.onChunk?.(response.rows);
        } else if ('statement' in response && response.statement) {
          // Finished script statement
          pendingQuery.onChunk?.(response.statement);
        } else if ('file' in response && response.file) {
          // Contents of a file
          pendingQuery.onChunk?.(response.file);
        } else if ('done' in response && response.done) {
          // Query completion
          pendingQuery.resolve(null);
          inflightQueries.delete(response.id);
        }
        // Initial acknowledgment is ignored
      } else {
        // Query error
        const error = new Error(response.error || 'Query failed');
        pendingQuery.reject(error);
        inflightQueries.delete(response.id);
      }
    } catch (error) {
      pendingQuery.reject(error);
      inflightQueries.delete(response.id);
    }
  };
  
  port.onmessageerror = () => {
    handleConnectionLoss();
  };
  
  port.start();
}

/**
 * Handle connection loss and attempt reconnection
 */
async function handleConnectionLoss(): Promise<void> {
  logger.warn('Lost connection to leader, attempting reconnection...');
  
  // Mark all in-flight queries as failed
  const crashError = new LeaderCrashError();
  for (const [id, query] of inflightQueries) {
    query.reject(crashError);
  }
  inflightQueries.clear();
  
  // Close current port
  if (port) {
    try {
      port.close();
    } catch {}
    port = null;
  }
  
  // Attempt reconnection with exponential backoff
  if (!isReconnecting && reconnectAttempts < maxReconnectAttempts) {
    isReconnecting = true;
    reconnectAttempts++;
    
    const backoffDelay = Math.min(1000 * Math.pow(2, reconnectAttempts - 1), 10000);
    
    setTimeout(async () => {
      try {
        await attemptConnection();
        logger.info('Reconnected to new leader');
      } catch (error) {
        logger.error(`Failed to reconnect (attempt ${reconnectAttempts}):`, error);
        if (reconnectAttempts < maxReconnectAttempts) {
          await handleConnectionLoss(); // Retry
        } else {
          logger.error('Max reconnection attempts reached');
        }
      }
    }, backoffDelay);
  }
}

// =============================================================================
// QUERY EXECUTION
// =============================================================================

/**
 * Send a request to the leader. Resolves once the leader reports it done.
 */
async function sendRequest(
  request: Exclude<SqlRequest, { type: 'cancel' }>,
  onChunk?: PendingQuery['onChunk'],
  signal?: AbortSignal
): Promise<void> {
  const leader = await (signal ? untilAborted(connectedPort(), signal) : connectedPort());
  return new Promise<void>((resolve, reject) => {
    // Track this request
    const abortController = new AbortController();
    inflightQueries.set(request.id, { resolve, reject, onChunk, abortController });
    
    // Handle abortion
    abortController.signal.addEventListener('abort', () => {
      const cancelRequest: SqlRequest = { id: request.id, type: 'cancel' };
      try {
        port?.postMessage(cancelRequest);
      } catch {}
      
      inflightQueries.delete(request.id);
      reject(new QueryCancelledError());
    });
    // The leader answers once the script has stopped, after reporting what still finished
    signal?.addEventListener('abort', () => {
      port?.postMessage({ id: request.id, type: 'cancel' } satisfies SqlRequest);
    }, { once: true });
    
    try {
      leader.postMessage(request);
    } catch (error) {
      inflightQueries.delete(request.id);
      reject(new LeaderConnectionError(`Failed to send query to leader: ${toErrorMessage(error)}`));
    }
  });
}

/**
 * Execute a streaming query against the leader
 */
export function queryStream(options: StreamQueryOptions): Promise<void> {
  return sendRequest(
    {
      id: crypto.randomUUID(),
      type: 'sql',
      sql: options.sql,
      args: options.args,
      mode: options.mode ?? 'ro',
      fmt: options.fmt ?? 'arrow',
      chunkRows: options.chunkRows
    },
    options.fmt === 'json' ? options.onJsonChunk : options.onArrowChunk
  );
}

/**
 * Run a script on one of the leader's connections
 */
export function executeScript(statements: readonly string[], { mode, signal, onResult }: ScriptOptions): Promise<void> {
  return sendRequest(
    { id: crypto.randomUUID(), type: 'script', statements, mode },
    ({ ipc, duration, truncated }: StatementPayload) => onResult({ table: tableFromIPC(ipc), duration, truncated }),
    signal
  );
}

/**
 * Let the leader read a file picked in this tab
 */
export function registerFile(name: string, file: File): Promise<void> {
  return sendRequest({ id: crypto.randomUUID(), type: 'register_file', name, file });
}

/**
 * Get a file that a query wrote from the leader
 */
export async function readFile(name: string): Promise<Blob> {
  const files: Blob[] = [];
  await sendRequest({ id: crypto.randomUUID(), type: 'read_file', name }, (file: Blob) => files.push(file));
  return files[0];
}

/**
 * Let the leader release a file
 */
export function dropFile(name: string): Promise<void> {
  return sendRequest({ id: crypto.randomUUID(), type: 'drop_file', name });
}

/**
 * Execute a simple query and return results as Arrow Table
 */
export async function executeQuery(
  sql: string, 
  args?: QueryParameters, 
  mode: 'ro' | 'rw' = 'ro'
): Promise<unknown> {
  const chunks: ArrayBuffer[] = [];
  let jsonRows: unknown[] = [];
  let hasJsonFallback = false;
  
  await queryStream({
    sql,
    args,
    mode,
    fmt: 'arrow',
    onArrowChunk: (chunk) => chunks.push(chunk),
    onJsonChunk: (rows) => {
      jsonRows.push(...rows);
      hasJsonFallback = true;
    }
  });
  
  // Handle JSON fallback case
  if (hasJsonFallback && jsonRows.length > 0) {
    // Convert JSON data back to an Arrow Table for compatibility
    if (jsonRows.length === 0) {
      // Return empty table with no columns
      return tableFromArrays({});
    }
    
    // Extract column names and data from JSON rows
    const firstRow = jsonRows[0];
    const columns: { [key: string]: unknown[] } = {};
    
    // Initialize columns
    if (firstRow && typeof firstRow === 'object') {
      for (const key of Object.keys(firstRow)) {
        columns[key] = [];
      }
    }
    
    // Fill columns with data
    for (const row of jsonRows) {
      if (row && typeof row === 'object') {
        for (const key of Object.keys(columns)) {
          columns[key].push((row as Record<string, unknown>)[key] ?? null);
        }
      }
    }
    
    return tableFromArrays(columns);
  }
  
  // Handle Arrow IPC case
  if (chunks.length === 0) {
    throw new Error('No data returned from query');
  }
  
  if (chunks.length === 1) {
    return tableFromIPC(chunks[0]);
  }
  
  // Concatenate multiple chunks
  const totalSize = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
  const combined = new Uint8Array(totalSize);
  let offset = 0;
  
  for (const chunk of chunks) {
    combined.set(new Uint8Array(chunk), offset);
    offset += chunk.byteLength;
  }
  
  return tableFromIPC(combined.buffer);
}

/**
 * Execute a query and return results as JSON rows
 */
export async function executeQueryJson(
  sql: string, 
  args?: QueryParameters, 
  mode: 'ro' | 'rw' = 'ro'
): Promise<unknown[]> {
  const allRows: unknown[] = [];
  
  await queryStream({
    sql,
    args,
    mode,
    fmt: 'json',
    onJsonChunk: (rows) => allRows.push(...rows)
  });
  
  return allRows;
}

/**
 * Cancel a query by ID
 */
export function cancelQuery(queryId: string): void {
  const pendingQuery = inflightQueries.get(queryId);
  if (pendingQuery) {
    pendingQuery.abortController.abort();
  }
}

/**
 * Cancel all in-flight queries
 */
export function cancelAllQueries(): void {
  for (const [id, query] of inflightQueries) {
    query.abortController.abort();
  }
  inflightQueries.clear();
}

/**
 * Reject all in-flight queries with `error`; used when the leader they were
 * sent to is gone and will never answer.
 */
export function failInflightQueries(error: Error): void {
  for (const query of inflightQueries.values()) {
    query.reject(error);
  }
  inflightQueries.clear();
}

/** Drop the connection to the leader, or stop waiting for it, because this tab takes its place. */
export function disconnectClient(): void {
  port = null;
  endAttempt?.();
  endAttempt = null;
}

// =============================================================================
// CONNECTION STATE
// =============================================================================

/**
 * Get current client connection state
 */
export function getClientState() {
  return {
    isConnected: !!port,
    isReconnecting,
    reconnectAttempts,
    inflightQueryCount: inflightQueries.size,
    maxReconnectAttempts,
  };
}

/**
 * Force reconnection to leader
 */
export async function forceReconnect(): Promise<void> {
  if (port) {
    try {
      port.close();
    } catch {}
    port = null;
  }
  
  isReconnecting = false;
  reconnectAttempts = 0;
  
  await attemptConnection();
}

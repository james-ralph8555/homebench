/**
 * @fileoverview Multi-tab DuckDB leader implementation
 * 
 * The leader tab is responsible for:
 * - Spawning and managing the DuckDB worker
 * - Opening the OPFS-backed database with write access
 * - Accepting client connections and providing dedicated DuckDB connections
 * - Serializing writes while allowing concurrent reads
 * - Streaming query results via Arrow IPC or JSON
 */

import * as duckdb from '@duckdb/duckdb-wasm';
import { toIpc } from '@/lib/arrowValues';
import { logger } from '@/lib/logger';
import { SqlRequest, SqlResponse, DEFAULT_MULTITAB_CONFIG, DatabaseHandedOverError, PendingQuery, QueryCancelledError } from './types';
import type { DuckDatabase, DuckConnection } from '@/lib/types';
import { runScript, untilAborted, type ScriptOptions } from '@/lib/scriptRunner';
import { toErrorMessage } from '@/lib/utils';

// =============================================================================
// LEADER STATE
// =============================================================================

let db: DuckDatabase | null = null;
let isOpfsSupported = false;
const connectionPool = new Map<MessagePort, DuckConnection>();
/** Stops the scripts of client tabs, by request id. */
const clientScripts = new Map<string, AbortController>();
/** Every script that runs on this tab's database or waits for its turn to write. */
const activeScripts = new Set<{ stop: () => void; settled: Promise<void> }>();
/** How long closing the database waits for work to end. Shorter than another tab waits to take over. */
const STOP_TIMEOUT_MS = 5000;
let writeQueue = Promise.resolve();

// =============================================================================
// LEADER INITIALIZATION
// =============================================================================

/**
 * Set the leader's DuckDB instance (called by DuckDBManager), or clear it with
 * `null` when this tab stops leading.
 * This avoids circular dependency issues
 */
export function setLeaderDatabase(dbInstance: DuckDatabase | null, opfsSupported: boolean): void {
  db = dbInstance;
  isOpfsSupported = opfsSupported;
  // Writes that never got an answer from the previous database must not hold up this one
  if (dbInstance) writeQueue = Promise.resolve();
  logger.info(dbInstance
    ? `Leader DuckDB set (OPFS: ${isOpfsSupported ? 'enabled' : 'disabled'})`
    : 'Leader DuckDB cleared');
}

// =============================================================================
// CLIENT CONNECTION HANDLING
// =============================================================================

/**
 * Handle a new client connection by giving them a dedicated DuckDB connection
 */
export async function handleClientConnection(port: MessagePort): Promise<void> {
  if (!db) {
    throw new Error('Leader DuckDB not initialized');
  }
  
  try {
    // Create dedicated connection for this client
    const connection = await db.connect();
    connectionPool.set(port, connection);
    
    // Wire up the message port for this client
    setupClientMessageHandling(port, connection);
    
    logger.info(`Client connected (${connectionPool.size} active connections)`);
  } catch (error) {
    logger.error('Failed to create client connection:', error);
    throw error;
  }
}

/**
 * Set up message handling for a client connection
 */
function setupClientMessageHandling(port: MessagePort, connection: DuckConnection): void {
  const pendingQueries = new Map<string, AbortController>();
  
  port.onmessage = async (event: MessageEvent<SqlRequest>) => {
    const request = event.data;
    
    try {
      if (request.type === 'cancel') {
        // Handle query cancellation
        const abortController = pendingQueries.get(request.id);
        if (abortController) {
          abortController.abort();
          pendingQueries.delete(request.id);
        }
        return;
      }
      
      // Handle SQL query
      if (request.type === 'sql') {
        const abortController = new AbortController();
        pendingQueries.set(request.id, abortController);
        
        try {
          const isWrite = request.mode === 'rw';
          const format = request.fmt ?? 'arrow';
          const chunkRows = request.chunkRows ?? DEFAULT_MULTITAB_CONFIG.defaultChunkRows;
          
          // Serialize writes to preserve order; reads can run concurrently
          if (isWrite) {
            await writeMutex(async () => {
              await executeAndStream(port, connection, request, format, chunkRows, abortController);
            });
          } else {
            await executeAndStream(port, connection, request, format, chunkRows, abortController);
          }
        } finally {
          pendingQueries.delete(request.id);
        }
      }
    } catch (error: unknown) {
      const response: SqlResponse = {
        id: request.id,
        ok: false,
        error: toErrorMessage(error)
      };
      port.postMessage(response);
    }
  };
  
  // Handle client disconnection
  port.onmessageerror = () => cleanupClientConnection(port);
  
  // Start the port
  port.start();
}

/**
 * Execute query and stream results back to client
 */
async function executeAndStream(
  port: MessagePort,
  connection: DuckConnection,
  request: Extract<SqlRequest, {type: 'sql'}>,
  format: 'arrow' | 'json',
  chunkRows: number,
  abortController: AbortController
): Promise<void> {
  // Send initial acknowledgment
  port.postMessage({ id: request.id, ok: true } as SqlResponse);
  
  try {
    if (format === 'arrow') {
      await streamArrowResults(port, connection, request, abortController);
    } else {
      await streamJsonResults(port, connection, request, chunkRows, abortController);
    }
    
    // Send completion signal
    port.postMessage({ id: request.id, ok: true, done: true } as any);
    
  } catch (error: unknown) {
    if (abortController.signal.aborted) {
      throw new QueryCancelledError();
    }
    throw error;
  }
}

/**
 * Stream query results as Arrow IPC buffers
 */
async function streamArrowResults(
  port: MessagePort,
  connection: DuckConnection,
  request: Extract<SqlRequest, {type: 'sql'}>,
  abortController: AbortController
): Promise<void> {
  try {
    // Execute query and get Arrow result
    let result;
    if (request.args && request.args.length > 0) {
      const stmt = await connection.prepare(request.sql);
      try {
        result = await stmt.query(...request.args);
      } finally {
        await stmt.close();
      }
    } else {
      result = await connection.query(request.sql);
    }
    
    if (abortController.signal.aborted) {
      throw new QueryCancelledError();
    }
    
    // Convert to Arrow table and serialize
    const arrowTable = result;
    let ipcBuffer: ArrayBuffer;
    
    if (typeof (arrowTable as any).serialize === 'function') {
      ipcBuffer = (arrowTable as any).serialize();
    } else {
      // Fallback for DuckDB tables that don't have serialize method
      const buffer = toIpc(arrowTable as any);
      ipcBuffer = buffer instanceof ArrayBuffer ? buffer : (buffer as any).buffer || buffer;
    }
    
    // Stream large buffers in chunks to avoid memory issues
    const maxChunkSize = DEFAULT_MULTITAB_CONFIG.maxChunkSize;
    const totalSize = ipcBuffer.byteLength;
    
    for (let offset = 0; offset < totalSize; offset += maxChunkSize) {
      if (abortController.signal.aborted) {
        throw new QueryCancelledError();
      }
      
      const chunkSize = Math.min(maxChunkSize, totalSize - offset);
      const chunk = ipcBuffer.slice(offset, offset + chunkSize);
      
      // Send chunk as transferable ArrayBuffer
      port.postMessage(
        { id: request.id, ok: true, chunk } as SqlResponse,
        [chunk]
      );
    }
  } catch (error: unknown) {
    // DuckDB-specific error handling
    const errorMsg = toErrorMessage(error);
    if (errorMsg.includes('cancelled')) {
      throw new QueryCancelledError();
    }
    throw error;
  }
}

/**
 * Stream query results as JSON row batches
 */
async function streamJsonResults(
  port: MessagePort,
  connection: DuckConnection,
  request: Extract<SqlRequest, {type: 'sql'}>,
  chunkRows: number,
  abortController: AbortController
): Promise<void> {
  try {
    // For large result sets, use pagination to avoid memory issues
    // Wrap the user query to enable stable pagination
    const baseQuery = `SELECT * FROM (${request.sql}) t`;
    
    let offset = 0;
    let hasMoreRows = true;
    
    while (hasMoreRows) {
      if (abortController.signal.aborted) {
        throw new QueryCancelledError();
      }
      
      // Get a page of results
      const pageQuery = `${baseQuery} LIMIT ${chunkRows} OFFSET ${offset}`;
      const pageArgs = request.args ?? [];
      
      let result;
      if (pageArgs.length > 0) {
        const stmt = await connection.prepare(pageQuery);
        try {
          result = await stmt.query(...pageArgs);
        } finally {
          await stmt.close();
        }
      } else {
        result = await connection.query(pageQuery);
      }
      
      const rows = result.toArray();
      
      if (rows.length === 0) {
        hasMoreRows = false;
        break;
      }
      
      // Send this batch of rows
      port.postMessage({
        id: request.id,
        ok: true,
        rows
      } as SqlResponse);
      
      offset += rows.length;
      hasMoreRows = rows.length === chunkRows; // More rows if we got a full page
    }
  } catch (error: unknown) {
    const errorMsg = toErrorMessage(error);
    if (errorMsg.includes('cancelled')) {
      throw new QueryCancelledError();
    }
    throw error;
  }
}

// =============================================================================
// WRITE SERIALIZATION
// =============================================================================

/**
 * Simple mutex to serialize write operations
 * This ensures writes are executed in order while allowing concurrent reads.
 * Do not nest calls: the inner one would wait for the outer one forever.
 * @param signal - Gives up waiting for the turn when it aborts; `fn` is not called then
 */
export async function writeMutex<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  const previous = writeQueue;
  let resolve!: () => void;
  
  writeQueue = new Promise(r => (resolve = r));
  
  try {
    await (signal ? untilAborted(previous, signal) : previous);
    return await fn();
  } finally {
    // Whoever gave up waiting still leaves those behind to wait for the ones in front
    void previous.then(resolve);
  }
}

// =============================================================================
// SCRIPTS
// =============================================================================

/**
 * Run a script on this tab's database. Scripts that write take turns with all
 * other writes.
 */
export function executeScript(statements: readonly string[], { mode, signal, onResult }: ScriptOptions): Promise<void> {
  const database = db;
  if (!database) return Promise.reject(new Error('Leader DuckDB not initialized'));

  // Aborted by the caller, or because this tab gives up the database
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal.aborted) abort();
  signal.addEventListener('abort', abort);

  const run = () => runScript(database, statements, { signal: controller.signal, onResult });
  const script = mode === 'rw' ? writeMutex(run, controller.signal) : run();
  return new Promise((resolve, reject) => {
    const entry = {
      settled: script.catch(() => {}),
      stop: () => {
        // A database that is being closed may never answer
        reject(new DatabaseHandedOverError());
        abort();
      }
    };
    activeScripts.add(entry);
    script.then(resolve, reject).finally(() => {
      activeScripts.delete(entry);
      signal.removeEventListener('abort', abort);
    });
  });
}

/** Stop all scripts and wait for other writes, so that closing the database cuts nothing off. */
export async function stopWork(): Promise<void> {
  const scripts = [...activeScripts];
  scripts.forEach(({ stop }) => stop());
  await Promise.race([
    Promise.all([writeQueue, ...scripts.map(({ settled }) => settled)]),
    new Promise((resolve) => setTimeout(resolve, STOP_TIMEOUT_MS))
  ]);
}

// =============================================================================
// CONNECTION CLEANUP
// =============================================================================

/**
 * Clean up a client connection when they disconnect
 */
function cleanupClientConnection(port: MessagePort): void {
  const connection = connectionPool.get(port);
  if (connection) {
    connection.close().catch(logger.warn);
    connectionPool.delete(port);
    
    logger.info(`Client disconnected (${connectionPool.size} active connections)`);
  }
  
  try {
    port.close();
  } catch {}
}

/**
 * Make a local file readable to queries under `name`
 */
export async function registerFile(name: string, file: File): Promise<void> {
  if (!db) {
    throw new Error('Leader DuckDB not initialized');
  }
  await db.registerFileHandle(name, file, duckdb.DuckDBDataProtocol.BROWSER_FILEREADER, true);
}

/**
 * Get a file that a query wrote, for example with COPY
 */
export async function readFile(name: string): Promise<Blob> {
  if (!db) {
    throw new Error('Leader DuckDB not initialized');
  }
  // The worker sends a copy, which is never in shared memory
  return new Blob([(await db.copyFileToBuffer(name)) as Uint8Array<ArrayBuffer>]);
}

/**
 * Release a registered or written file
 */
export async function dropFile(name: string): Promise<void> {
  await db?.dropFile(name);
}

/**
 * Run a client tab's script, sending each statement's result as it finishes
 */
async function handleBroadcastScript(
  request: Extract<SqlRequest, {type: 'script'}>,
  channel: BroadcastChannel
): Promise<void> {
  const controller = new AbortController();
  clientScripts.set(request.id, controller);
  try {
    await executeScript(request.statements, {
      mode: request.mode,
      signal: controller.signal,
      onResult: ({ table, duration, truncated }) => channel.postMessage({
        type: 'query_response',
        id: request.id,
        ok: true,
        statement: { ipc: toIpc(table), duration, truncated }
      })
    });
  } finally {
    clientScripts.delete(request.id);
  }
}

/**
 * Handle query messages coming via BroadcastChannel (instead of MessagePort)
 */
export async function handleBroadcastQuery(queryData: any, channel: BroadcastChannel): Promise<void> {
  logger.debug('Leader processing broadcast query:', queryData);
  
  if (!db) {
    throw new Error('Leader DuckDB not initialized');
  }

  const request = queryData as SqlRequest;
  
  try {
    if (request.type === 'cancel') {
      // Only scripts can be interrupted; other queries run to completion
      clientScripts.get(request.id)?.abort();
      return;
    }

    if (request.type !== 'sql') {
      if (request.type === 'script') {
        await handleBroadcastScript(request, channel);
      } else if (request.type === 'register_file') {
        await registerFile(request.name, request.file);
      } else if (request.type === 'read_file') {
        channel.postMessage({ type: 'query_response', id: request.id, ok: true, file: await readFile(request.name) });
      } else {
        await dropFile(request.name);
      }
      channel.postMessage({ type: 'query_response', id: request.id, ok: true, done: true });
      return;
    }
    
    if (request.type === 'sql') {
      // Create a temporary connection for this query
      const connection = await db.connect();
      
      try {
        const isWrite = request.mode === 'rw';
        const format = request.fmt ?? 'arrow';
        
        // Serialize writes to preserve order
        if (isWrite) {
          await writeMutex(async () => {
            await executeBroadcastQuery(connection, request, format, channel);
          });
        } else {
          await executeBroadcastQuery(connection, request, format, channel);
        }
      } finally {
        await connection.close();
      }
    }
  } catch (error: unknown) {
    const errorResponse = {
      type: 'query_response',
      id: request.id,
      ok: false,
      error: toErrorMessage(error)
    };
    channel.postMessage(errorResponse);
  }
}

/**
 * Execute a query and send results back via BroadcastChannel
 */
async function executeBroadcastQuery(
  connection: DuckConnection,
  request: Extract<SqlRequest, {type: 'sql'}>,
  format: 'arrow' | 'json',
  channel: BroadcastChannel
): Promise<void> {
  // Send initial acknowledgment
  channel.postMessage({
    type: 'query_response',
    id: request.id,
    ok: true
  });
  
  try {
    if (format === 'arrow') {
      await streamArrowResultsBroadcast(connection, request, channel);
    } else {
      await streamJsonResultsBroadcast(connection, request, channel);
    }
    
    // Send completion signal
    channel.postMessage({
      type: 'query_response',
      id: request.id,
      ok: true,
      done: true
    });
    
  } catch (error: unknown) {
    throw error;
  }
}

/**
 * Stream Arrow results via BroadcastChannel
 */
async function streamArrowResultsBroadcast(
  connection: DuckConnection,
  request: Extract<SqlRequest, {type: 'sql'}>,
  channel: BroadcastChannel
): Promise<void> {
  try {
    logger.debug('Leader executing SQL:', request.sql);
    
    // Execute query and get Arrow result
    let result;
    if (request.args && request.args.length > 0) {
      const stmt = await connection.prepare(request.sql);
      try {
        result = await stmt.query(...request.args);
      } finally {
        await stmt.close();
      }
    } else {
      result = await connection.query(request.sql);
    }
    
    logger.debug('Leader got result:', result, 'numRows:', result.numRows);
    
    // DuckDB-WASM query results are Arrow Tables
    // Get the Arrow IPC buffer using the table's serialize method or internal data
    let ipcBuffer: ArrayBuffer;
    
    try {
      // Try to use the serialize method if available
      if (typeof (result as any).serialize === 'function') {
        ipcBuffer = (result as any).serialize();
      } else {
        // Fallback for DuckDB tables that don't have serialize method
        const buffer = toIpc(result as any);
        ipcBuffer = buffer instanceof ArrayBuffer ? buffer : (buffer as any).buffer || buffer;
      }
      
      // Since BroadcastChannel can't transfer ArrayBuffers directly, 
      // we need to copy the data (it gets cloned automatically)
      channel.postMessage({
        type: 'query_response',
        id: request.id,
        ok: true,
        chunk: ipcBuffer
      });
      
    } catch (serializationError) {
      logger.warn('Failed to serialize as Arrow IPC, falling back to JSON:', serializationError);
      
      // Fallback to JSON if Arrow IPC serialization fails
      const jsonData = result.toArray().map((row: unknown) => {
        if (row && typeof row === 'object' && 'toJSON' in row && typeof row.toJSON === 'function') {
          return row.toJSON();
        }
        return row;
      });
      
      channel.postMessage({
        type: 'query_response',
        id: request.id,
        ok: true,
        rows: jsonData
      });
    }
  } catch (error: unknown) {
    throw error;
  }
}

/**
 * Stream JSON results via BroadcastChannel
 */
async function streamJsonResultsBroadcast(
  connection: DuckConnection,
  request: Extract<SqlRequest, {type: 'sql'}>,
  channel: BroadcastChannel
): Promise<void> {
  try {
    // Execute query
    let result;
    if (request.args && request.args.length > 0) {
      const stmt = await connection.prepare(request.sql);
      try {
        result = await stmt.query(...request.args);
      } finally {
        await stmt.close();
      }
    } else {
      result = await connection.query(request.sql);
    }
    
    const rows = result.toArray().map((row: unknown) => {
      if (row && typeof row === 'object' && 'toJSON' in row && typeof row.toJSON === 'function') {
        return row.toJSON();
      }
      return row;
    });
    
    // Send all rows in one batch for simplicity
    channel.postMessage({
      type: 'query_response',
      id: request.id,
      ok: true,
      rows: rows
    });
  } catch (error: unknown) {
    throw error;
  }
}

/**
 * Get leader statistics
 */
export function getLeaderStats() {
  return {
    isInitialized: !!db,
    activeConnections: connectionPool.size,
    isOpfsSupported,
    hasWriteAccess: isOpfsSupported,
  };
}

/**
 * @fileoverview DuckDB WASM with OPFS persistence for HomeBench
 * 
 * This module provides a functional interface for working with DuckDB WASM
 * in the browser with Origin Private File System (OPFS) persistence support
 * for the HomeBench SQL workbench application.
 * 
 * Key concepts:
 * - OPFS allows database to persist between browser sessions
 * - Falls back to in-memory storage if OPFS is not supported
 * - Uses DuckDB WASM with native OPFS support
 * - Supports full SQL workbench functionality with file uploads
 * 
 */

import * as duckdb from '@duckdb/duckdb-wasm';
import { logger } from '@/lib/logger';
import { EXTENSION_REPOSITORY, OWN_EXTENSIONS, selectBundle } from '@/lib/duckdbConfig';
import { hasThreadingCapabilities } from '@/lib/capabilities';
import {
  boot,
  cleanup as cleanupMultiTab,
  ensureLeader,
  getMultiTabState,
  requestLeadership as requestMultiTabLeadership,
} from './multitab/boot';
import {
  executeQuery as executeClientQuery,
  dropFile as dropClientFile,
  executeScript as executeClientScript,
  getClientState,
  queryStream,
  readFile as readClientFile,
  registerFile as registerClientFile,
} from './multitab/client';
import {
  dropFile as dropLeaderFile,
  executeScript as executeLeaderScript,
  getLeaderStats,
  readFile as readLeaderFile,
  registerFile as registerLeaderFile,
  setLeaderDatabase,
  stopWork,
} from './multitab/leader';
import { deleteOpfsFile } from './opfsUtils';
import type { ScriptOptions } from './scriptRunner';
import { quoteLiteral } from './sqlText';
import { toast } from './toast';
import { toErrorMessage } from './utils';

// =============================================================================
// TYPE DEFINITIONS
// =============================================================================

/**
 * Database connection state and metadata.
 * Contains the DuckDB instance and persistence information.
 * 
 * @interface DatabaseState
 */
export interface DatabaseState {
  /** The DuckDB WASM instance (null if not initialized) */
  db: duckdb.AsyncDuckDB | null;
  /** Whether OPFS persistence is being used (vs in-memory) */
  isOpfsSupported: boolean;
  /** Whether the database fell back to in-memory mode due to OPFS failure */
  isInMemoryFallback: boolean;
}

/**
 * Options for initializing the database connection.
 * 
 * @interface DatabaseOptions
 */
export interface DatabaseOptions {
  /** Path to the WASM module file */
  wasmModule?: string;
  /** Path to the worker script file */
  workerScript?: string;
  /** Database file path (use 'opfs://filename.db' for OPFS) */
  databasePath?: string;
}

// =============================================================================
// OPFS DETECTION
// =============================================================================

/**
 * Detects if Origin Private File System (OPFS) is supported in the current browser.
 * 
 * OPFS allows web applications to store files that persist between sessions
 * but are private to the origin (not accessible to other domains).
 * 
 * Requirements for OPFS support:
 * - Modern browser (Chrome 86+, Firefox 111+, Safari 15.2+)
 * - Secure context (HTTPS or localhost)
 * - Storage API with getDirectory method
 * 
 * @returns {boolean} True if OPFS is supported and available
 */
export function isOpfsSupported(): boolean {
  const hasNavigator = 'navigator' in globalThis;
  const hasStorage = hasNavigator && 'storage' in navigator;
  const hasGetDirectory = hasStorage && 'getDirectory' in navigator.storage;
  
  const supported = hasNavigator && hasStorage && hasGetDirectory;
  
  
  return supported;
}

// =============================================================================
// DATABASE INITIALIZATION
// =============================================================================

/** Workers resolve addresses relative to their own, so they get absolute ones. */
const toAbsolute = (path: string) => new URL(path, window.location.origin).href;

/** The addresses of the engine build this browser should run. */
function getDuckDbBundle(): duckdb.DuckDBBundle {
  // The threaded engine cannot use the saved database: browsers do not let threads share its file handle
  const { name, bundle } = selectBundle(hasThreadingCapabilities() && !isOpfsSupported());
  logger.info(`DuckDB bundle selected: ${name}`);
  return {
    mainModule: toAbsolute(bundle.mainModule),
    mainWorker: toAbsolute(bundle.mainWorker),
    pthreadWorker: bundle.pthreadWorker && toAbsolute(bundle.pthreadWorker),
  };
}

/** Make DuckDB load its extensions from this site, each when a query first needs it. */
async function setUpExtensions(db: duckdb.AsyncDuckDB): Promise<void> {
  const connection = await db.connect();
  const repository = quoteLiteral(toAbsolute(EXTENSION_REPOSITORY));
  await connection.query(OWN_EXTENSIONS.map((name) => `INSTALL ${name} FROM ${repository}`).join('; '));
  void loadTimeZones(connection);
}

/**
 * Load the extension for time zones. DuckDB does so by itself for most functions, but
 * not for operators: `now() - INTERVAL 7 DAY` would fail. Queries that come in
 * meanwhile wait, because the engine does one thing at a time.
 */
async function loadTimeZones(connection: duckdb.AsyncDuckDBConnection): Promise<void> {
  try {
    // Without a setting, DuckDB takes today's offset for the whole year. The app shows all times in UTC.
    await connection.query("LOAD icu; SET GLOBAL TimeZone = 'UTC'");
  } catch (error) {
    logger.warn('Could not load time zones, so some functions for dates are missing:', error);
  } finally {
    await connection.close();
  }
}

/**
 * Initializes DuckDB WASM with OPFS persistence support.
 * 
 * This function:
 * 1. Detects OPFS support in the browser
 * 2. Creates a DuckDB instance with a web worker
 * 3. Attempts to open a persistent database file via OPFS
 * 4. Falls back to in-memory storage if OPFS fails
 * 5. Sets up the database for SQL workbench usage
 * 
 * @param {DatabaseOptions} options - Configuration for database initialization
 * @returns {Promise<DatabaseState>} Database state with connection and metadata
 * 
 * @throws {Error} If DuckDB initialization fails completely
 */
export async function initializeDatabase(options: DatabaseOptions = {}): Promise<DatabaseState> {
  logger.debug('Initializing DuckDB...');
  
  // Step 1: Check OPFS support
  const opfsSupported = isOpfsSupported();
  logger.debug('OPFS supported:', opfsSupported);
  
  try {
    // Step 2: Get DuckDB bundle and create worker
    const bundle = getDuckDbBundle();
    
    // Helper function to create a fresh database instance
    const createDatabaseInstance = async (): Promise<duckdb.AsyncDuckDB> => {
      // Without a name for webpack, the folder of the project would have an effect on the built files
      const worker = new Worker(/* webpackEntryOptions: { runtime: "duckdb" } */ new URL('./duckdb.worker.ts', import.meta.url), { name: bundle.mainWorker! });
      const logger = new duckdb.ConsoleLogger();
      const dbInstance = new duckdb.AsyncDuckDB(logger, worker);
      
      // DuckDB-WASM handles streaming compilation internally when we pass the URL
      await dbInstance.instantiate(bundle.mainModule, bundle.pthreadWorker);
      
      return dbInstance;
    };

    // Step 3: Create initial database instance
    let db = await createDatabaseInstance();
    logger.debug('DuckDB instantiated');

    // DuckDB WASM will handle OPFS registration automatically when opening with opfs:// path
    
    // Step 4: Attempt to open database with OPFS or fallback
    let actuallyUsingOpfs = opfsSupported;
    let isInMemoryFallback = false;
    const dbPath = options.databasePath || 'opfs://homebench.db';
    
    try {
      if (opfsSupported && dbPath.startsWith('opfs://')) {
        logger.debug('Attempting to open OPFS database:', dbPath);
        
        const open = () => db.open({ path: dbPath, accessMode: duckdb.DuckDBAccessMode.READ_WRITE });
        try {
          await open();
        } catch (error) {
          if (!toErrorMessage(error).includes('replaying WAL file')) throw error;

          // The log contradicts the database file. Versions of this app without
          // duckdb.worker.ts could leave one behind whose changes had all been saved.
          logger.warn('Opening the database without its write-ahead log, which cannot be applied:', error);
          await db.terminate();
          await deleteOpfsFile(`${dbPath.slice('opfs://'.length)}.wal`);
          db = await createDatabaseInstance();
          await open();
          toast({
            title: 'Your saved data was restored',
            description: 'If the last visit ended unexpectedly, its latest changes may be missing.'
          });
        }

        // Test write access, and save what was only in the write-ahead log
        const testConn = await db.connect();
        try {
          await testConn.query('CHECKPOINT');
          logger.info('OPFS database opened successfully with write access');
        } catch (checkpointError) {
          logger.warn('OPFS database opened but checkpoint failed:', checkpointError);
        } finally {
          await testConn.close();
        }
      } else {
        logger.info('OPFS not supported or not requested, using in-memory database');
        actuallyUsingOpfs = false;
        await db.open({
          path: ':memory:',
          accessMode: duckdb.DuckDBAccessMode.READ_WRITE,
        });
      }
    } catch (error) {
      logger.warn('Failed to open OPFS database, falling back to in-memory:', error);
      actuallyUsingOpfs = false;
      isInMemoryFallback = true;
      
      // Make sure we have a clean database instance for in-memory fallback
      try {
        await db.terminate();
        db = await createDatabaseInstance();
      } catch (terminateError) {
        logger.warn('Failed to terminate database for fallback:', terminateError);
      }
      
      await db.open({
        path: ':memory:',
        accessMode: duckdb.DuckDBAccessMode.READ_WRITE,
      });
      
      // Trigger recovery state machine for fallback scenario
      try {
        const { getRecoveryMachine, classifyError } = await import('./recoveryStateMachine');
        const recoveryMachine = getRecoveryMachine();
        const errorType = classifyError(error);
        recoveryMachine.detectIssue(errorType, error instanceof Error ? error : new Error(String(error)));
        recoveryMachine.setInMemoryFallback(true);
      } catch (recoveryImportError) {
        logger.warn('Failed to trigger recovery state machine for fallback:', recoveryImportError);
      }
    }
    
    await setUpExtensions(db);
    logger.info('Database initialized successfully');
    
    return {
      db,
      isOpfsSupported: actuallyUsingOpfs,
      isInMemoryFallback
    };
    
  } catch (error) {
    logger.error('Failed to initialize database:', error);
    throw new Error(`Database initialization failed: ${error}`);
  }
}

// =============================================================================
// DATABASE LIFECYCLE
// =============================================================================

/**
 * Properly closes the database connection and flushes any pending writes.
 * 
 * This function should be called when the application is shutting down
 * or when you're done with the database. It ensures:
 * 1. All pending writes are flushed to disk
 * 2. Database connections are properly closed
 * 3. Worker threads are terminated
 * 
 * @param {DatabaseState} dbState - The database state object
 * @returns {Promise<void>}
 */
export async function closeDatabase(dbState: DatabaseState): Promise<void> {
  if (!dbState.db) {
    logger.debug('Database already closed or not initialized');
    return;
  }
  
  try {
    // Flush any pending writes before closing
    const conn = await dbState.db.connect();
    try {
      await conn.query('CHECKPOINT');
      logger.info('Database flushed');
    } catch (error) {
      console.warn('Failed to flush database:', error);
    } finally {
      await conn.close();
    }
    
    // Terminate the database and worker
    await dbState.db.terminate();
    dbState.db = null;
    logger.info('Database closed');
  } catch (error) {
    logger.error('Error closing database:', error);
    throw error;
  }
}

// =============================================================================
// SINGLETON MANAGER CLASS
// =============================================================================

/** Client tabs have no direct handle; they share the leader's OPFS database. */
const CLIENT_DATABASE_STATE: DatabaseState = { db: null, isOpfsSupported: true, isInMemoryFallback: false };

/**
 * Multi-tab aware database manager with leader-client coordination
 */
export class DuckDBManager {
  private static instance: DuckDBManager | null = null;
  /** This tab's open database while it leads. */
  private dbState: DatabaseState | null = null;
  private bootPromise: Promise<void> | null = null;
  /** Set while this tab leads, including while its database is still opening. */
  private leaderPromise: Promise<DatabaseState> | null = null;
  private multiTabInitialized = false;

  private constructor() {}

  public static getInstance(): DuckDBManager {
    if (!DuckDBManager.instance) {
      DuckDBManager.instance = new DuckDBManager();
    }
    return DuckDBManager.instance;
  }

  public async getDatabase(): Promise<duckdb.AsyncDuckDB> {
    const dbState = await this.getDatabaseState();
    if (!dbState.db) {
      throw new Error('Database not initialized');
    }
    return dbState.db;
  }

  /**
   * This tab's current database state: the open database while it leads, or a
   * handle-less client state. Leadership moves between tabs at runtime (leader
   * tab closed, Take Control), so callers should not cache the result. If the
   * leader is gone without telling, this tab may take its place first.
   */
  public async getDatabaseState(): Promise<DatabaseState> {
    if (!this.bootPromise) {
      this.bootPromise = this.bootMultiTab();
    }
    await this.bootPromise;
    if (!this.leaderPromise) await ensureLeader();
    return this.leaderPromise ?? CLIENT_DATABASE_STATE;
  }

  private async bootMultiTab(): Promise<void> {
    await boot({
      onBecomeLeader: async () => {
        await this.becomeLeader();
      },
      onStepDown: () => this.stepDown(),
    });
    this.multiTabInitialized = true;
    this.registerShutdownHandlers();
  }

  /**
   * Open this tab's database once it wins leadership. Idempotent; the promise
   * is published synchronously so queries issued meanwhile wait for it.
   */
  private becomeLeader(): Promise<DatabaseState> {
    if (!this.leaderPromise) {
      logger.info('Database manager initialized as LEADER');
      const opening: Promise<DatabaseState> = initializeDatabase({
        databasePath: 'opfs://homebench.db'
      }).then((state) => {
        // Stepped down while opening: stepDown() closes this database.
        if (this.leaderPromise === opening) {
          setLeaderDatabase(state.db, state.isOpfsSupported);
          this.dbState = state;
        }
        return state;
      });
      this.leaderPromise = opening;
    }
    return this.leaderPromise;
  }

  /**
   * Flush and close this tab's database so another tab can open the OPFS file.
   */
  private async stepDown(): Promise<void> {
    logger.info('Database manager stepping down to CLIENT');
    const opening = this.leaderPromise;
    this.leaderPromise = null;
    this.dbState = null;
    setLeaderDatabase(null, false);

    const state = await opening?.catch(() => null);
    if (state) {
      await stopWork();
      await closeDatabase(state);
    }
  }

  private registerShutdownHandlers(): void {
    const handleBeforeUnload = () => {
      if (this.dbState?.db) {
        // Fire-and-forget checkpoint and flush on page unload
        this.checkpointAndFlushDatabase().catch(logger.error);
      }
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden' && this.dbState?.db) {
        // Fire-and-forget flush when page becomes hidden
        this.flushDatabase().catch(logger.error);
      }
    };

    window.addEventListener('beforeunload', handleBeforeUnload);
    window.addEventListener('visibilitychange', handleVisibilityChange);
    
    // Periodic flush every 3 seconds as safety net
    setInterval(() => {
      if (this.dbState?.db) {
        this.flushDatabase().catch(logger.error);
      }
    }, 3000);
  }

  private async checkpointDatabase(): Promise<void> {
    if (!this.dbState?.db) return;
    
    const connection = await this.dbState.db.connect();
    try {
      await connection.query('CHECKPOINT');
      logger.info('Database checkpointed');
    } finally {
      await connection.close();
    }
  }

  private async flushDatabase(): Promise<void> {
    if (!this.dbState?.db) return;
    
    try {
      await this.dbState.db.flushFiles();
      logger.info('Database flushed to OPFS');
    } catch (error) {
      logger.warn('Failed to flush database:', error);
    }
  }

  private async checkpointAndFlushDatabase(): Promise<void> {
    if (!this.dbState?.db) return;
    
    const connection = await this.dbState.db.connect();
    try {
      await connection.query('CHECKPOINT');
      await this.dbState.db.flushFiles();
      logger.info('Database checkpointed and flushed to OPFS');
    } catch (error) {
      logger.warn('Failed to checkpoint and flush database:', error);
    } finally {
      await connection.close();
    }
  }

  public async reset(): Promise<void> {
    // Clean up multi-tab system
    if (this.multiTabInitialized) {
      cleanupMultiTab();
      this.multiTabInitialized = false;
    }

    const state = await this.leaderPromise?.catch(() => null);
    this.leaderPromise = null;
    this.dbState = null;
    this.bootPromise = null;
    if (state) {
      await stopWork();
      await closeDatabase(state);
    }
    DuckDBManager.instance = null;
  }

  /**
   * Ask the tab that owns the database to hand it to this tab ("Take Control").
   * Resolves once this tab's database is open.
   */
  public async requestLeadership(): Promise<void> {
    await this.getDatabaseState();
    await requestMultiTabLeadership();
  }

  /**
   * Execute a query through the multi-tab system
   * This provides a unified interface regardless of leader/client role
   */
  public async executeQuery(sql: string, args?: any[], mode: 'ro' | 'rw' = 'ro'): Promise<any> {
    const { db } = await this.getDatabaseState();

    if (!db) {
      // Client executes through multi-tab system
      return executeClientQuery(sql, args, mode);
    }

    // Leader executes directly
    const conn = await db.connect();
    try {
      let result;
      if (args && args.length > 0) {
        const stmt = await conn.prepare(sql);
        try {
          result = await stmt.query(...args);
        } finally {
          await stmt.close();
        }
      } else {
        result = await conn.query(sql);
      }
      return result;
    } finally {
      await conn.close();
    }
  }

  /**
   * Run statements in order on one connection, stopping at the first failure.
   * Aborting `options.signal` interrupts the running statement.
   */
  public async executeScript(statements: readonly string[], options: ScriptOptions): Promise<void> {
    const { db } = await this.getDatabaseState();
    return db ? executeLeaderScript(statements, options) : executeClientScript(statements, options);
  }

  /**
   * Make a local file readable to queries under `name`. Works in every tab:
   * client tabs hand the file to the leader.
   */
  public async registerFile(name: string, file: File): Promise<void> {
    const { db } = await this.getDatabaseState();
    return db ? registerLeaderFile(name, file) : registerClientFile(name, file);
  }

  /** Get a file that a query wrote, for example with `COPY`. Works in every tab. */
  public async readFile(name: string): Promise<Blob> {
    const { db } = await this.getDatabaseState();
    return db ? readLeaderFile(name) : readClientFile(name);
  }

  /** Release a file that was registered, or written by a query. */
  public async dropFile(name: string): Promise<void> {
    const { db } = await this.getDatabaseState();
    return db ? dropLeaderFile(name) : dropClientFile(name);
  }

  /**
   * Execute a streaming query through the multi-tab system
   */
  public async executeStreamingQuery(options: {
    sql: string;
    args?: any[];
    mode?: 'ro' | 'rw';
    fmt?: 'arrow' | 'json';
    chunkRows?: number;
    onArrowChunk?: (buf: ArrayBuffer) => void;
    onJsonChunk?: (rows: any[]) => void;
  }): Promise<void> {
    return queryStream(options);
  }

  /**
   * Get multi-tab system status
   */
  public async getMultiTabStatus() {
    if (!this.multiTabInitialized) {
      return { initialized: false };
    }

    const bootState = getMultiTabState();
    
    if (bootState.isLeader) {
      return {
        initialized: true,
        role: 'leader',
        ...bootState,
        ...getLeaderStats()
      };
    } else {
      return {
        initialized: true,
        role: 'client',
        ...bootState,
        ...getClientState()
      };
    }
  }
}

// Singleton instance getter for easy import
export const getDuckDB = async (): Promise<duckdb.AsyncDuckDB> => {
  const manager = DuckDBManager.getInstance();
  return manager.getDatabase();
};

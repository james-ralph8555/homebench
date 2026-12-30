import { logger } from '@/lib/logger';
import { saveBlob } from './saveFile';
import { formatBytes } from './utils';

export const DB_FILE_NAME = 'homebench.db';
export const DB_VFS_PATH = `opfs://${DB_FILE_NAME}`;

// Get database file size
export async function getDatabaseFileSize(): Promise<number | null> {
  const { isOpfsSupported } = await import('./duckdbManager');
  if (!isOpfsSupported()) return null;
  try {
    const opfsRoot = await navigator.storage.getDirectory();
    const fileHandle = await opfsRoot.getFileHandle(DB_FILE_NAME);
    const file = await fileHandle.getFile();
    return file.size;
  } catch (e) {
    return null;
  }
}

/** Save a copy of the database file. Every tab can read it, whichever one has the database open. */
export async function downloadDatabase(fileName = `homebench-${new Date().toISOString().slice(0, 10)}.duckdb`): Promise<void> {
  const { isOpfsSupported } = await import('./duckdbManager');
  if (!isOpfsSupported()) {
    throw new Error('This browser cannot store the database, so there is no file to download.');
  }
  try {
    const opfsRoot = await navigator.storage.getDirectory();
    const file = await (await opfsRoot.getFileHandle(DB_FILE_NAME)).getFile();
    saveBlob(file, fileName);
    logger.info(`Downloaded ${fileName} (${formatBytes(file.size)})`);
  } catch (error) {
    if (error instanceof DOMException && error.name === 'NotFoundError') throw new Error('There is no saved database yet. Import some data first.');
    throw error;
  }
}

// Wipe all OPFS data
export async function wipeOpfsData(): Promise<void> {
  const { isOpfsSupported, DuckDBManager } = await import('./duckdbManager');
  if (!isOpfsSupported()) {
    throw new Error('Origin Private File System is not supported in this browser');
  }
  
  try {
    // First, close the database connection to release any locks
    const manager = DuckDBManager.getInstance();
    await manager.reset();
    logger.info('Database connections closed');
    
    // Small delay to ensure database is fully closed
    await new Promise(resolve => setTimeout(resolve, 100));
    
    await deleteOpfsEntries();
  } catch (error: any) {
    logger.error('Failed to wipe OPFS:', error);
    throw new Error(`Failed to wipe OPFS: ${error.message || error}`);
  }
}

// Delete every OPFS entry. Callers must close the database first.
async function deleteOpfsEntries(): Promise<void> {
  const opfsRoot = await navigator.storage.getDirectory();
  
  // List all files and directories
  const itemsToDelete: string[] = [];
  for await (const [name, handle] of (opfsRoot as any).entries()) {
    itemsToDelete.push(name);
  }
  
  if (itemsToDelete.length === 0) {
    logger.info('OPFS already empty');
    return;
  }
  
  // Delete all files and directories
  let deletedCount = 0;
  for (const name of itemsToDelete) {
    try {
      await opfsRoot.removeEntry(name, { recursive: true });
      deletedCount++;
      logger.info(`Deleted OPFS item: ${name}`);
    } catch (error) {
      logger.warn(`Failed to delete OPFS item ${name}:`, error);
      // Don't throw on individual file failures
    }
  }
  
  logger.info(`OPFS wiped successfully (${deletedCount}/${itemsToDelete.length} items deleted)`);
}

/** Delete a file of a closed database. The browser refuses until the terminated worker has let go of it. */
export async function deleteOpfsFile(name: string): Promise<void> {
  const opfsRoot = await navigator.storage.getDirectory();
  for (let attempt = 1; ; attempt++) {
    try {
      await opfsRoot.removeEntry(name);
      return;
    } catch (error) {
      const isInUse = error instanceof DOMException && error.name === 'NoModificationAllowedError';
      if (!isInUse || attempt === 20) throw error;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
}

// List all files in OPFS
export async function listOpfsFiles(): Promise<Array<{name: string, size: number, type: 'file' | 'directory'}>> {
  const { isOpfsSupported } = await import('./duckdbManager');
  if (!isOpfsSupported()) {
    return [];
  }
  
  try {
    const opfsRoot = await navigator.storage.getDirectory();
    const files: Array<{name: string, size: number, type: 'file' | 'directory'}> = [];
    
    for await (const [name, handle] of (opfsRoot as any).entries()) {
      try {
        if (handle.kind === 'file') {
          const file = await handle.getFile();
          files.push({
            name,
            size: file.size,
            type: 'file'
          });
        } else if (handle.kind === 'directory') {
          files.push({
            name,
            size: 0,
            type: 'directory'
          });
        }
      } catch (error) {
        logger.warn(`Could not get info for ${name}:`, error);
        files.push({
          name,
          size: 0,
          type: 'file'
        });
      }
    }
    
    return files.sort((a, b) => a.name.localeCompare(b.name));
  } catch (error) {
    logger.warn('Could not list OPFS files:', error);
    return [];
  }
}

/**
 * DuckDB's worker script with a fix for its write-ahead log. Its address is
 * passed as the name of the worker.
 *
 * DuckDB writes changes to a log next to the database file. A checkpoint moves
 * them into the database file, after which DuckDB deletes the log. DuckDB-WASM
 * does not do that in the origin private file system (true for all releases up
 * to 1.32). The leftover log is applied again when the database is opened, on
 * top of newer data: that fails, and leaves the database inaccessible, or brings
 * old rows back. It also hides changes that are only in the log so far.
 */

interface SyncAccessHandle {
  getSize: () => number;
  truncate: (size: number) => void;
  flush: () => void;
}

/** What DuckDB calls to use files. Its functions refer to each other through this object. */
interface DuckDBRuntime {
  _files: Map<string, unknown> | null;
  getFileInfo: (module: unknown, fileId: number) => { fileName: string } | null;
  openFile: (module: unknown, fileId: number, flags: number) => number;
  writeFile: (module: unknown, fileId: number, buffer: number, bytes: number, location: number) => number;
}

// Not part of the types for windows, which this project uses
declare const FileSystemSyncAccessHandle: { new (): SyncAccessHandle };
declare function importScripts(address: string): void;

const FLAG_WRITE = 2;
const FILE_NOT_FOUND = 0;
const HEADER_BYTES = 4096;

function repairLog(runtime: DuckDBRuntime): DuckDBRuntime {
  const { openFile, writeFile } = runtime;
  const findHandle = (name: string): SyncAccessHandle | null => {
    const file = runtime._files?.get(name);
    return file instanceof FileSystemSyncAccessHandle ? file : null;
  };

  runtime.openFile = (module, fileId, flags) => {
    const name = runtime.getFileInfo(module, fileId)?.fileName ?? '';
    // DuckDB is unable to write to a log that it found empty while opening the database
    const isEmptyLog = name.endsWith('.wal') && findHandle(name)?.getSize() === 0;
    return isEmptyLog && !(flags & FLAG_WRITE) ? FILE_NOT_FOUND : openFile(module, fileId, flags);
  };

  runtime.writeFile = (module, fileId, buffer, bytes, location) => {
    const written = writeFile(module, fileId, buffer, bytes, location);
    // One of the two alternating headers is the last thing a checkpoint writes
    if (bytes === HEADER_BYTES && (location === HEADER_BYTES || location === 2 * HEADER_BYTES)) {
      const name = runtime.getFileInfo(module, fileId)?.fileName ?? '';
      const log = findHandle(`${name}.wal`);
      if (log && log.getSize() > 0) {
        findHandle(name)?.flush();
        log.truncate(0);
      }
    }
    return written;
  };
  return runtime;
}

let current: DuckDBRuntime | undefined;
Object.defineProperty(globalThis, 'DUCKDB_RUNTIME', {
  configurable: true,
  get: () => current,
  set: (runtime: DuckDBRuntime) => {
    current = repairLog(runtime);
  }
});

importScripts(self.name);

export {};

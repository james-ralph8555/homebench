/** Where the files of the database engine are, and which of its builds a browser can run. */

import packageJson from '@/package.json';
import extensions from './duckdbExtensions.json';

/** `scripts/copy-duckdb.js` puts the files there. The version in the path lets browsers keep them for good. */
const BASE_URL = `/duckdb/${packageJson.dependencies['@duckdb/duckdb-wasm']}`;

/**
 * The parts of DuckDB the app needs, and where they are: on this site, so that it
 * depends on no other server. Any others come from DuckDB's own one.
 */
export const OWN_EXTENSIONS: readonly string[] = extensions;
export const EXTENSION_REPOSITORY = `${BASE_URL}/extensions`;

interface Bundle {
  mainModule: string;
  mainWorker: string;
  pthreadWorker: string | null;
}

const BUNDLES = {
  /** Works everywhere */
  mvp: { mainModule: `${BASE_URL}/duckdb-mvp.wasm`, mainWorker: `${BASE_URL}/duckdb-browser-mvp.worker.js`, pthreadWorker: null },
  /** With SIMD, which all current browsers support */
  eh: { mainModule: `${BASE_URL}/duckdb-eh.wasm`, mainWorker: `${BASE_URL}/duckdb-browser-eh.worker.js`, pthreadWorker: null },
  /** With threads, which need the COOP and COEP headers */
  coi: {
    mainModule: `${BASE_URL}/duckdb-coi.wasm`,
    mainWorker: `${BASE_URL}/duckdb-browser-coi.worker.js`,
    pthreadWorker: `${BASE_URL}/duckdb-browser-coi.pthread.worker.js`,
  },
} satisfies Record<string, Bundle>;

/** The build nearly every browser runs, for the page to download ahead of time */
export const PRELOADED_BUNDLE = BUNDLES.eh;

/** A tiny module that only compiles where SIMD is supported */
const SIMD_MODULE = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]);

/** The fastest build this browser can run. */
export function selectBundle(canThread: boolean): { name: keyof typeof BUNDLES; bundle: Bundle } {
  const name = canThread ? 'coi' : typeof WebAssembly !== 'undefined' && WebAssembly.validate(SIMD_MODULE) ? 'eh' : 'mvp';
  return { name, bundle: BUNDLES[name] };
}

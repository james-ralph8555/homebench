const fs = require('fs');
const path = require('path');

const ver = require('../node_modules/@duckdb/duckdb-wasm/package.json').version;
const src = path.join('node_modules/@duckdb/duckdb-wasm/dist');

// Always write to public/. Next export will copy these into out/ for deploy.
const dst = path.join('public', 'duckdb', ver);

// All bundles: MVP (compatibility), EH (SIMD), COI (threading)
const files = [
  // MVP - basic compatibility
  'duckdb-browser-mvp.worker.js',
  'duckdb-mvp.wasm',
  // EH - SIMD enhanced (preferred for most cases)
  'duckdb-browser-eh.worker.js',
  'duckdb-eh.wasm',
  // COI - threading support (requires COOP/COEP headers)
  'duckdb-browser-coi.worker.js',
  'duckdb-browser-coi.pthread.worker.js',
  'duckdb-coi.wasm',
];

console.log(`Copying DuckDB assets to ${dst} (public dir)`);
fs.mkdirSync(dst, { recursive: true });
for (const filename of files) {
  fs.copyFileSync(path.join(src, filename), path.join(dst, filename));
  console.log(`Copied ${filename}`);
}
console.log(`Successfully copied ${files.length} DuckDB assets`);

// Puts the files of the database engine into public/, from where the build exports them:
// the engine itself, and the extensions the app needs, so that it depends on no other server.
// Usage: node scripts/copy-duckdb.js [--trust], after an upgrade of DuckDB with --trust

const { createHash } = require('crypto');
const fs = require('fs');
const path = require('path');
const extensions = require('../lib/duckdbExtensions.json');

const root = path.join(__dirname, '..');
const engine = path.join(root, 'node_modules/@duckdb/duckdb-wasm');
const { version } = require(path.join(engine, 'package.json'));
const publicFolder = path.join(root, 'public/duckdb');
const target = path.join(publicFolder, version);
const repository = path.join(target, 'extensions');
/** The same commit should always give the same site, whatever DuckDB's server has by then. */
const checksumFile = path.join(__dirname, 'duckdb-extensions.sha256');

// For old browsers, and for all current ones
const ENGINE_FILES = [
  'duckdb-mvp.wasm',
  'duckdb-browser-mvp.worker.js',
  'duckdb-eh.wasm',
  'duckdb-browser-eh.worker.js',
];
const PLATFORMS = ['wasm_mvp', 'wasm_eh'];

/** The version of DuckDB inside the engine, such as v1.4.3. The engine asks for its extensions under it. */
async function readDuckDBVersion() {
  const { createDuckDB, VoidLogger, NODE_RUNTIME } = require(path.join(engine, 'dist/duckdb-node-blocking.cjs'));
  const bundle = { mainModule: path.join(engine, 'dist/duckdb-eh.wasm'), mainWorker: '' };
  const db = await createDuckDB({ mvp: bundle, eh: bundle }, new VoidLogger(), NODE_RUNTIME);
  await db.instantiate();
  return db.connect().query('SELECT version() AS version').get(0).version;
}

async function download(address, file) {
  const response = await fetch(address);
  if (!response.ok) throw new Error(`${address} answered with status ${response.status}`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // Under another name first, so that a file under its own is always complete
  fs.writeFileSync(`${file}.part`, Buffer.from(await response.arrayBuffer()));
  fs.renameSync(`${file}.part`, file);
  console.log(`Downloaded ${path.relative(root, file)}`);
}

async function main() {
  // Files of another version would be exported and uploaded as well
  if (fs.existsSync(publicFolder)) {
    for (const other of fs.readdirSync(publicFolder)) if (other !== version) fs.rmSync(path.join(publicFolder, other), { recursive: true });
  }

  fs.mkdirSync(target, { recursive: true });
  for (const name of ENGINE_FILES) fs.copyFileSync(path.join(engine, 'dist', name), path.join(target, name));
  console.log(`Copied the engine to ${path.relative(root, target)}`);

  const [known] = fs.existsSync(repository) ? fs.readdirSync(repository) : [];
  const duckdbVersion = known ?? await readDuckDBVersion();
  const files = PLATFORMS.flatMap((platform) => extensions.map((name) => `${duckdbVersion}/${platform}/${name}.duckdb_extension.wasm`));
  // What an earlier version of this list left behind would be uploaded as well
  const wanted = new Set([...ENGINE_FILES.map((name) => path.join(target, name)), ...files.map((file) => path.join(repository, file))]);
  for (const entry of fs.readdirSync(target, { recursive: true, withFileTypes: true })) {
    const file = path.join(entry.parentPath, entry.name);
    if (entry.isFile() && !wanted.has(file)) fs.rmSync(file);
  }
  const missing = files.filter((file) => !fs.existsSync(path.join(repository, file)));
  await Promise.all(missing.map((file) => download(`https://extensions.duckdb.org/${file}`, path.join(repository, file))));

  const checksums = files.map((file) => `${createHash('sha256').update(fs.readFileSync(path.join(repository, file))).digest('hex')}  ${file}`);
  if (process.argv.includes('--trust')) fs.writeFileSync(checksumFile, `${checksums.join('\n')}\n`);
  const expected = fs.readFileSync(checksumFile, 'utf8').split('\n');
  const unexpected = checksums.filter((line) => !expected.includes(line));
  if (unexpected.length > 0) {
    throw new Error(`These extensions are not the ones listed in ${path.relative(root, checksumFile)}:\n${unexpected.join('\n')}\n`
      + 'If you upgraded DuckDB, run this script with --trust. If not, delete public/duckdb and try again.');
  }
}

main().catch((error) => {
  console.error('Could not prepare the files of the database engine:', error);
  process.exit(1);
});

// Usage: node compress.js <from> <to>
// Writes a Brotli-compressed copy of every file in <from> to <to>, under the same name.

const { statSync } = require('fs')
const { mkdir, readdir, readFile, writeFile } = require('fs/promises')
const path = require('path')
const { promisify } = require('util')
const { brotliCompress, constants } = require('zlib')

const [from, to] = process.argv.slice(2)

async function compress(file) {
  const content = await readFile(path.join(from, file))
  const compressed = await promisify(brotliCompress)(content, {
    params: {
      [constants.BROTLI_PARAM_QUALITY]: constants.BROTLI_MAX_QUALITY,
      [constants.BROTLI_PARAM_LGWIN]: constants.BROTLI_MAX_WINDOW_BITS,
      [constants.BROTLI_PARAM_SIZE_HINT]: content.length,
    },
  })
  await mkdir(path.dirname(path.join(to, file)), { recursive: true })
  await writeFile(path.join(to, file), compressed)
  console.log(`Compressed ${file}: ${content.length} to ${compressed.length} bytes`)
}

async function main() {
  const entries = await readdir(from, { recursive: true })
  const files = entries.filter((entry) => statSync(path.join(from, entry)).isFile())
  await Promise.all(files.map(compress))
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})

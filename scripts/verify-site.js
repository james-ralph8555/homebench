// Compares a site with the build in out/, for anyone who wants to know whether it runs the code on GitHub.
// Usage: node scripts/verify-site.js [address]

const fs = require('fs');
const path = require('path');

const site = process.argv[2] ?? 'https://homebench.james-ralph.com';
const folder = path.join(__dirname, '..', 'out');

/** Next.js puts the commit into every page. See `readVersion` in next.config.js. */
const versionOf = (page) => /<meta name="version" content="([^"]*)"/.exec(page)?.[1] ?? 'unknown';

async function download(file) {
  // People get the start page without giving its name
  const response = await fetch(new URL(file === 'index.html' ? '/' : `/${file}`, site));
  return Buffer.from(await response.arrayBuffer());
}

async function main() {
  const files = fs.readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(folder, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'))
    .sort();
  const isSame = await Promise.all(files.map(async (file) => (await download(file)).equals(fs.readFileSync(path.join(folder, file)))));
  const different = files.filter((_, index) => !isSame[index]);
  // Files of earlier versions may still be there. No page of this one names them.
  if (different.length === 0) {
    console.log(`${site} has exactly the ${files.length} files of this build.`);
    return;
  }

  console.log(`${different.length} of the ${files.length} files of this build are different on ${site}:\n  ${different.join('\n  ')}`);
  const live = versionOf(await download('index.html'));
  const own = versionOf(fs.readFileSync(path.join(folder, 'index.html'), 'utf8'));
  if (live !== own) console.log(`The site is version ${live}, but this build is ${own}. Check out the version of the site and build it again.`);
  process.exitCode = 1;
}

main().catch((error) => {
  console.error('Could not compare the files:', error);
  process.exit(1);
});

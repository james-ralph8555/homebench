import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { App, expect, test } from './app';

/** The backup of a version that ran DuckDB 1.3.2. See `test/samples/README.md`. */
const earlierBackup = () => gunzipSync(readFileSync(path.resolve(__dirname, '../samples/backup-duckdb-1.3.2.duckdb.gz')));

/** The table `every_type` in it holds one value of each kind. In two parts, because the grid only draws columns in view. */
async function expectEveryType(app: App): Promise<void> {
  await app.expectQuery('SELECT small, huge, price, ratio, word, yes, day, moment, zoned FROM every_type LIMIT 1', [
    ['1', '170141183460469231731687303715884105727', '12.34', '1.5', 'Zoë', 'true', '2025-02-28', '2025-02-28 13:14:15.123456', '2025-02-28 13:14:15+00'],
  ]);
  await app.expectQuery('SELECT clock, span, bytes, id, list, pair, lookup, size, missing FROM every_type LIMIT 1', [
    ['13:14:15', '3 days', '\\x61\\x62\\x63', '00000000-0000-0000-0000-000000000001', '[1, 2, NULL]', "{'a': 1, 'b': x}", '{k=1}', 'small', 'NULL'],
  ]);
}

test('shares the data between windows, and goes on when the first one closes', async ({ app, context }) => {
  await app.execute("CREATE TABLE first AS SELECT 'one' AS made_in");
  const other = await new App(await context.newPage()).open();
  await expect(other.storageStatus).toHaveText(/^Shared with another window/);
  await other.expectQuery('SELECT * FROM first', [['one']]);
  await other.execute("CREATE TABLE second AS SELECT 'two' AS made_in");
  await expect(app.table('second')).toBeVisible();

  await app.page.close();
  await expect(other.storageStatus).toHaveText(/^Stored in this browser/);
  await other.expectQuery('SELECT * FROM first UNION ALL SELECT * FROM second', [['one'], ['two']]);
});

test('starts without delay when the page before it still holds the database', async ({ context, page }) => {
  // Chromium keeps a page in memory after someone leaves it, until another one wants its lock. It answers nothing.
  const left = await context.newPage();
  await left.goto('/logo.png');
  await left.evaluate(() => new Promise<void>((hold) => {
    void navigator.locks.request('homebench:duckdb', () => {
      hold();
      return new Promise<void>((leave) => {
        new BroadcastChannel('homebench:duckdb').onmessage = ({ data }) => { if (data.type === 'connect') leave(); };
      });
    });
  }));
  // It logs a warning after waiting in vain, which fails the test
  const app = await new App(page).open();
  await expect(app.storageStatus).toHaveText(/^Stored in this browser/);
  await app.execute('CREATE TABLE kept AS SELECT 1 AS n');
  await page.reload();
  await app.expectQuery('SELECT * FROM kept', [['1']]);
});

test('moves the database to the window that asks for it', async ({ app, context }) => {
  await app.execute('CREATE TABLE numbers AS SELECT 1 AS n');
  const other = await new App(await context.newPage()).open();
  await other.page.getByRole('button', { name: 'Run queries here' }).click();
  await expect(other.storageStatus).toHaveText(/^Stored in this browser/);
  await expect(app.storageStatus).toHaveText(/^Shared with another window/);
  await other.execute('INSERT INTO numbers VALUES (2)');
  await app.expectQuery('SELECT * FROM numbers ORDER BY n', [['1'], ['2']]);
});

test('opens and changes the data an earlier version left in the browser', async ({ page }) => {
  // A file of the same site, so that the app is not running yet
  await page.goto('/logo.png');
  await page.evaluate(async (content) => {
    const folder = await navigator.storage.getDirectory();
    const writable = await (await folder.getFileHandle('homebench.db', { create: true })).createWritable();
    await writable.write(Uint8Array.from(atob(content), (character) => character.charCodeAt(0)));
    await writable.close();
  }, earlierBackup().toString('base64'));

  const app = await new App(page).open();
  await expectEveryType(app);
  await app.execute("INSERT INTO teams VALUES ('Support'); INSERT INTO rooms VALUES (200, 'Support')");
  await page.reload();
  await app.expectQuery('SELECT team, number FROM rooms JOIN teams ON team = name ORDER BY number DESC LIMIT 1', [['Support', '200']]);
  await app.run("INSERT INTO rooms VALUES (201, 'no such team')");
  await expect(app.alerts).toContainText('foreign key');
});

test('restores a backup of an earlier version', async ({ app, page }, testInfo) => {
  const file = testInfo.outputPath('backup.duckdb');
  writeFileSync(file, earlierBackup());
  await app.importFiles(file);
  await expect(app.imports).toContainText('with 1 saved query, 1 chart, 1 query tab');
  await expectEveryType(app);
  await app.show('Dashboard');
  await expect(page.locator('.barlayer .point')).toHaveCount(3);
});

test('brings everything back from a backup', async ({ app, page }, testInfo) => {
  await app.importFiles('employees.csv');
  await app.execute('CREATE VIEW salaries AS SELECT department, sum(salary) AS total FROM employees GROUP BY ALL');
  await app.expectQuery('SELECT * FROM salaries ORDER BY total DESC LIMIT 1', [['Engineering', '418000']]);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByLabel('Name', { exact: true }).fill('Highest salaries');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await app.chooseForTable('salaries', 'Chart');
  await page.getByRole('button', { name: 'Add to dashboard' }).click();
  await expect(page.getByText('Added to the dashboard').first()).toBeVisible();
  const file = testInfo.outputPath('backup.duckdb');
  await app.downloadBackup(file);

  await page.getByRole('button', { name: 'Open settings' }).click();
  await page.getByRole('button', { name: 'Everything' }).click();
  const isReloaded = page.waitForEvent('load');
  await page.getByRole('button', { name: 'Delete everything' }).click();
  await isReloaded;
  await expect(page.getByText('No tables yet')).toBeVisible();

  await app.importFiles(file);
  await expect(app.imports).toContainText('with 1 saved query, 1 chart, 1 query tab');
  await app.show('Dashboard');
  await expect(app.cards).toHaveCount(1);
  await expect(app.cards.getByRole('alert')).toHaveCount(0);
  await app.show('Query Editor');
  await page.getByRole('button', { name: 'Highest salaries', exact: true }).click();
  await page.keyboard.press('ControlOrMeta+Enter');
  await app.expectRows([['Engineering', '418000']]);
});

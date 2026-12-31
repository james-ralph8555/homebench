import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { App, expect, test as base } from './app';

const CONTENT = 'city,people\nBern,134000\n';

/** A server that lets other sites read its file, and what it was asked for */
const test = base.extend<{ otherServer: { address: string; requests: string[] } }>({
  otherServer: async ({}, use) => {
    const requests: string[] = [];
    const server = createServer((request, response) => {
      requests.push(`${request.method} ${request.url}`);
      const [, start, end] = /bytes=(\d+)-(\d*)/.exec(request.headers.range ?? '') ?? [];
      const last = end ? Math.min(Number(end), CONTENT.length - 1) : CONTENT.length - 1;
      const body = CONTENT.slice(Number(start ?? 0), last + 1);
      response.writeHead(request.method === 'OPTIONS' ? 204 : start ? 206 : 200, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Headers': '*, Range',
        'Access-Control-Allow-Methods': '*',
        'Access-Control-Expose-Headers': '*',
        'Accept-Ranges': 'bytes',
        'Content-Type': 'text/csv',
        ...(start ? { 'Content-Range': `bytes ${start}-${last}/${CONTENT.length}` } : {}),
        ...(request.method === 'OPTIONS' ? {} : { 'Content-Length': body.length }),
      }).end(request.method === 'GET' ? body : undefined);
    });
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
    await use({ address: `http://127.0.0.1:${(server.address() as AddressInfo).port}/cities.csv`, requests });
    server.closeAllConnections();
    server.close();
  },
});
// Requests to that server, and what browsers and DuckDB say about blocked ones
test.use({ expectedProblems: /127\.0\.0\.1|Content.Security.Policy|FAIL WITH: NetworkError/i });

async function setBlock(app: App, isOn: boolean): Promise<void> {
  await app.page.getByRole('button', { name: 'Open settings' }).click();
  const isReloaded = app.page.waitForEvent('load');
  await app.page.getByLabel('Block other servers').click();
  await isReloaded;
  await expect(app.storageStatus).toBeVisible({ timeout: 45_000 });
  await expect(blocked(app)).toHaveCount(isOn ? 1 : 0);
}

const blocked = (app: App) => app.page.getByText('Other servers blocked');

/** Everything that can contact a server: a query, an extension, and the page itself. */
async function expectNothingGetsOut(app: App, { address, requests }: { address: string; requests: string[] }): Promise<void> {
  requests.length = 0;
  await app.run(`SELECT * FROM read_csv('${address}')`);
  await expect(app.alerts).toContainText('Other servers are blocked');
  await app.run(`INSTALL spatial FROM '${new URL(address).origin}'; LOAD spatial`);
  await expect(app.alerts).toContainText('Statement 2 of 2 failed');
  expect(await app.page.evaluate((url) => fetch(url).then(() => 'answered', () => 'failed'), address)).toBe('failed');
  expect(requests).toEqual([]);
}

test('blocks other servers for the page and for queries, until it is turned off', async ({ app, page, otherServer }) => {
  const { address, requests } = otherServer;
  await app.show('Import Data');
  await page.getByLabel('Import from a URL').fill(address);
  await page.keyboard.press('Enter');
  await expect(app.imports).toContainText('1 row');
  await app.expectQuery(`SELECT * FROM read_csv('${address}')`, [['Bern', '134000']]);
  expect(requests.length).toBeGreaterThan(1);

  await setBlock(app, true);
  await expectNothingGetsOut(app, otherServer);
  await app.show('Import Data');
  await expect(page.getByLabel('Import from a URL')).toBeDisabled();
  await page.reload();
  await expectNothingGetsOut(app, otherServer);

  // Everything else works as before, also what loads more of DuckDB
  await app.importFiles('products.json', 'budget.xlsx');
  await app.expectQuery("SELECT (SELECT count(*) FROM cities), (SELECT count(*) FROM products), now() > now() - INTERVAL 7 DAY", [['1', '10', 'true']]);
  await app.chooseForTable('cities', 'Chart');
  await expect(page.locator('.js-plotly-plot:visible')).toBeVisible();

  await setBlock(app, false);
  await app.expectQuery(`SELECT * FROM read_csv('${address}')`, [['Bern', '134000']]);
});

test('blocks other servers in all windows', async ({ app, context, otherServer }) => {
  await app.execute('CREATE TABLE numbers AS SELECT 1 AS n');
  const other = await new App(await context.newPage()).open();
  // The first window runs the queries of both, so it has to follow
  await setBlock(other, true);
  await expect(blocked(app)).toBeVisible({ timeout: 45_000 });
  for (const window of [app, other]) {
    await expectNothingGetsOut(window, otherServer);
    await window.expectQuery('SELECT * FROM numbers', [['1']]);
  }
});

test('asks before a reload that loses the data, and blocks without storage as well', async ({ context, page, otherServer }) => {
  await context.addInitScript(() => { Reflect.deleteProperty(StorageManager.prototype, 'getDirectory'); });
  const app = await new App(page).open();
  await expect(app.storageStatus).toHaveText(/^Not stored/);
  await app.importFiles('products.json');
  await app.execute('CREATE TABLE numbers AS SELECT 1 AS n');

  await page.getByRole('button', { name: 'Open settings' }).click();
  await page.getByLabel('Block other servers').click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Cancel' }).click();
  await page.keyboard.press('Escape');
  await app.expectQuery('SELECT * FROM numbers', [['1']]);

  await page.getByRole('button', { name: 'Open settings' }).click();
  await page.getByLabel('Block other servers').click();
  const isReloaded = page.waitForEvent('load');
  await page.getByRole('alertdialog').getByRole('button', { name: 'Reload' }).click();
  await isReloaded;
  await expect(blocked(app)).toBeVisible({ timeout: 45_000 });
  await expectNothingGetsOut(app, otherServer);
});

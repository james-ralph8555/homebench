import { App, expect, test } from './app';

// Chromium keeps a page in memory after someone leaves it, for the way back. It holds its lock on
// the database but does nothing. Playwright turns this off by default, and headless shells cannot do it.
test.skip(({ browserName }) => browserName !== 'chromium', 'Other browsers do not keep such pages when they are tested');
test.use({ channel: 'chromium', launchOptions: { ignoreDefaultArgs: ['--disable-back-forward-cache'] } });

const ELSEWHERE = 'data:text/html,elsewhere';

test('starts without delay after visiting another site', async ({ app, page }) => {
  await app.execute('CREATE TABLE numbers AS SELECT 1 AS n');
  await page.goto(ELSEWHERE);
  // A warning about waiting in vain would fail the test
  await app.open();
  await expect(app.storageStatus).toHaveText(/^Stored in this browser/);
  await app.expectQuery('SELECT * FROM numbers', [['1']]);
});

test('comes back from another site with the current settings', async ({ app, context, page }) => {
  await page.goto(ELSEWHERE);
  const other = await context.newPage();
  await other.goto('/logo.png');
  await other.evaluate(() => localStorage.setItem('blockOtherServers', 'true'));
  await page.goBack();
  await expect(page.getByText('Other servers blocked')).toBeVisible({ timeout: 45_000 });
  await app.expectQuery('SELECT 1 AS n', [['1']]);
});

test('takes the database over from a window that visits another site', async ({ app, context, page }) => {
  await app.execute('CREATE TABLE numbers AS SELECT 1 AS n');
  const other = await new App(await context.newPage()).open();
  await expect(other.storageStatus).toHaveText(/^Shared with another window/);
  await other.startOver();

  // Nothing gets lost, however soon it follows
  await page.goto(ELSEWHERE);
  await other.execute('INSERT INTO numbers VALUES (2)');
  await expect(other.storageStatus).toHaveText(/^Stored in this browser/);

  await app.open();
  await expect(app.storageStatus).toHaveText(/^Shared with another window/);
  await app.expectQuery('SELECT * FROM numbers ORDER BY n', [['1'], ['2']]);

  // It notices without being used
  await other.page.goto(ELSEWHERE);
  await expect(app.storageStatus).toHaveText(/^Stored in this browser/);
  await app.expectQuery('SELECT * FROM numbers ORDER BY n', [['1'], ['2']]);
});

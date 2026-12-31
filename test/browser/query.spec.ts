import { expect, test } from './app';

test('filters by the last days as the first query', async ({ app }) => {
  await app.expectQuery(
    "SELECT now() - INTERVAL 7 DAY < now() AS older, now()::DATE = current_date AS today, strftime(now(), '%Y') = year(now())::VARCHAR AS year",
    [['true', 'true', 'true']]
  );
});

test('keeps the text and results of every query tab', async ({ app, page }) => {
  await app.expectQuery("SELECT 'first' AS tab", [['first']]);
  await page.getByRole('button', { name: 'Add new tab' }).click();
  await app.expectQuery("SELECT 'second' AS tab", [['second']]);

  const tabs = page.getByLabel('Query tabs').getByRole('tab');
  await tabs.first().click();
  await app.expectRows([['first']]);
  await expect(app.editor).toHaveText("SELECT 'first' AS tab");

  await page.reload();
  await expect(tabs).toHaveCount(2);
  await tabs.last().click();
  await expect(app.editor).toHaveText("SELECT 'second' AS tab");
});

test('says what is wrong with a query, and goes on', async ({ app, page }) => {
  await app.run('SELECT no_such_column FROM range(3)');
  await expect(app.alerts).toContainText('no_such_column');
  await app.expectQuery('SELECT * FROM range(3)', [['0'], ['1'], ['2']]);
  await app.run('SELECT 1 AS one, 2 AS two WHERE false');
  await expect(page.getByTestId('result-summary').filter({ visible: true })).toContainText('0 rows × 2 columns');
});

test('replaces a selection with text from an input method', async ({ app, page }) => {
  await app.startOver();
  await page.keyboard.type('SELECT 1;\nSELECT 2;\nSELECT 3;');
  await page.keyboard.press('ControlOrMeta+a');
  // Arrives in one piece, like text composed on a Japanese keyboard or with an accent key
  await page.keyboard.insertText("SELECT 'é' AS letter");
  await page.keyboard.press('ControlOrMeta+Enter');
  await app.expectRows([['é']]);
});

test('completes names while typing', async ({ app, page }) => {
  await app.execute('CREATE TABLE measurements AS SELECT 21.5 AS temperature');
  await app.startOver();
  await page.keyboard.type('SELECT temp');
  await expect(page.getByRole('option').first()).toBeVisible();
  await page.keyboard.press('Escape');
  await page.keyboard.type('erature FROM measure');
  await expect(page.getByRole('option', { name: 'measurements' })).toBeVisible();
  // The list ignores keys for a moment, so that nobody picks something unseen
  await page.waitForTimeout(200);
  await page.keyboard.press('Tab');
  await page.keyboard.press('ControlOrMeta+Enter');
  await app.expectRows([['21.5']]);
});

test('finds tables, columns and queries by name', async ({ app, page }) => {
  await app.execute("CREATE TABLE people AS SELECT 'Ann' AS first_name");
  const search = page.getByPlaceholder('Find tables, columns, queries and actions');
  await page.getByRole('button', { name: 'Search' }).click();
  await search.fill('first name');
  await page.keyboard.press('Enter');
  await app.expectRows([['Ann', '1']]);
  await expect(app.editor).toBeFocused();
});

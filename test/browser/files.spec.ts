import { expect, test } from './app';

test('imports every sheet of a workbook, and a JSON file', async ({ app }) => {
  await app.importFiles('budget.xlsx', 'products.json');
  await app.expectQuery('SELECT table_name, estimated_size FROM duckdb_tables() ORDER BY ALL', [
    ['budget_Actuals', '3'],
    ['budget_Plan_Budget', '3'],
    ['budget_Report', '2'],
    ['products', '10'],
  ]);
  await app.expectQuery('SELECT name, price FROM products WHERE stock < 15 ORDER BY stock', [['Bookshelf', '249'], ['Standing Desk', '599']]);
});

test('reads numbers and dates the way people write them', async ({ app }) => {
  await app.importFiles({ name: 'umsatz.csv', text: 'Datum;Filiale;Umsatz\n01.02.2025;München;1.168,38\n13.02.2025;Köln;3.503,62\n' });
  await app.expectQuery('SELECT Datum, Filiale, Umsatz + 1 AS plus_one FROM umsatz ORDER BY ALL', [
    ['2025-02-01', 'München', '1169.38'],
    ['2025-02-13', 'Köln', '3504.62'],
  ]);
});

test('combines files with the same columns, and keeps them after a reload', async ({ app, page }) => {
  await app.importFiles({ name: 'orders_2025-01.csv', text: 'id,amount\n1,10\n2,20\n' }, { name: 'orders_2025-02.csv', text: 'id,amount\n3,30\n' });
  await page.getByRole('button', { name: 'Combine' }).click();
  await expect(app.imports).toHaveText([/orders_2025.*from.*2 files/]);
  await page.reload();
  await app.expectQuery('SELECT source_file, sum(amount) AS total FROM orders_2025 GROUP BY ALL ORDER BY 1', [['orders_2025-01.csv', '30'], ['orders_2025-02.csv', '30']]);
});

test('copies a result, and imports pasted cells', async ({ app, page }) => {
  await app.expectQuery("SELECT * FROM (VALUES ('Bern', 134000), ('Basel', 173000)) t(city, people)", [['Bern', '134000'], ['Basel', '173000']]);
  await page.getByRole('button', { name: 'Copy' }).click();
  await expect(page.getByText('Copied 2 rows').first()).toBeVisible();
  await app.show('Import Data');
  await page.getByText('No data at hand?').click();
  await page.keyboard.press('ControlOrMeta+v');
  await expect(app.imports).toContainText('2 rows');
});

for (const [format, extension] of [['CSV', 'csv'], ['Excel', 'xlsx'], ['Parquet', 'parquet'], ['JSON', 'json']]) {
  test(`exports ${format} and reads it back`, async ({ app, page }, testInfo) => {
    const rows = [['1', 'Zoë, "quoted"', '2025-02-28', '1234.5', 'true'], ['2', 'NULL', 'NULL', '-0.25', 'false']];
    await app.expectQuery(`SELECT * FROM (VALUES (1, 'Zoë, "quoted"', DATE '2025-02-28', 1234.5::DOUBLE, true), (2, NULL, NULL, -0.25, false)) t(id, name, day, amount, ok)`, rows);
    const download = await app.download(async () => {
      await page.getByRole('button', { name: 'Export' }).click();
      await page.getByRole('menuitem', { name: format }).click();
    });
    const file = testInfo.outputPath(`result.${extension}`);
    await download.saveAs(file);
    await app.importFiles(file);
    await app.expectQuery('SELECT * FROM result ORDER BY id', rows);
  });
}

import { expect, test } from './app';

/** What Plotly draws for each type */
const MARKS = {
  Bar: '.barlayer .point',
  Line: '.scatterlayer .trace',
  Area: '.scatterlayer .trace',
  Scatter: '.scatterlayer .point, .gl-canvas',
  Pie: '.pielayer .slice',
  Histogram: '.barlayer .point',
  Box: '.boxlayer .trace',
  Heatmap: '.heatmaplayer image',
};

test.beforeEach(async ({ app, page }) => {
  await app.show('Import Data');
  await page.getByRole('button', { name: 'Load sample data' }).click();
  await expect(app.imports).toContainText('5,000 rows');
});

test('draws every type of chart', async ({ app, page }) => {
  await app.imports.getByRole('button', { name: 'Chart' }).click();
  const types = page.getByRole('group', { name: 'Chart type' });
  for (const [type, marks] of Object.entries(MARKS)) {
    await types.getByRole('button', { name: type }).click();
    await expect(page.locator(marks).first(), type).toBeAttached();
    await expect(app.alerts).toHaveCount(0);
  }
  await expect(page.locator('.no-webgl')).toHaveCount(0);
  await types.getByRole('button', { name: 'Number' }).click();
  await expect(page.locator('.annotation-text')).toHaveText(/^[\d,.]+[MBT]?$/);
});

test('keeps a dashboard that follows the data', async ({ app, page }) => {
  await app.show('Dashboard');
  await page.getByRole('button', { name: 'Add charts for sample_sales' }).click();
  await expect(app.cards).toHaveCount(9);
  await expect(app.card('Count of rows')).toContainText('5,000');

  await app.execute("DELETE FROM sample_sales WHERE region <> 'North'; ALTER TABLE sample_sales ADD COLUMN extra INTEGER");
  await app.chooseForTable('sample_sales', 'Edit names and types');
  await page.getByLabel('Name of region').fill('area');
  await page.getByRole('button', { name: 'Save', exact: true }).last().click();
  await app.show('Dashboard');
  await expect(app.card('Sum of revenue by area').locator('.barlayer .point')).toHaveCount(1);

  await page.reload();
  await app.show('Dashboard');
  await expect(app.cards).toHaveCount(9);
  await expect(app.cards.getByRole('alert')).toHaveCount(0);
  await expect(app.card('Count of rows')).not.toContainText('5,000');
});

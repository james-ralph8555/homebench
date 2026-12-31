import type { Locator, Page } from '@playwright/test';
import { expect, test, type App } from './app';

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

/** South sells nothing on the second day */
const SALES = `day,region,units
2025-03-03,North,10
2025-03-03,South,5
2025-03-04,North,20
2025-03-05,North,30
2025-03-05,South,15
2025-03-06,North,40`;

async function loadSampleData({ app, page }: { app: App; page: Page }): Promise<void> {
  await app.show('Import Data');
  await page.getByRole('button', { name: 'Load sample data' }).click();
  await expect(app.imports).toContainText('5,000 rows');
}

test('draws every type of chart', async ({ app, page }) => {
  await loadSampleData({ app, page });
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
  await loadSampleData({ app, page });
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

test('keeps what is changed while a chart is being added to the dashboard', async ({ app, page }) => {
  await app.importFiles({ name: 'sales.csv', text: SALES });
  await app.imports.getByRole('button', { name: 'Chart' }).click();
  await expect(page.getByRole('button', { name: 'Add to dashboard' })).toBeEnabled();
  // Both at once, because no browser stores a chart that fast
  await page.evaluate(() => {
    for (const label of ['Add to dashboard', 'Box']) {
      [...document.querySelectorAll('button')].find((button) => button.textContent?.trim() === label)!.click();
    }
  });
  // The first one, because there is a copy for screen readers for a moment
  await expect(page.getByText('Added to the dashboard').first()).toBeVisible();
  await expect(page.getByRole('group', { name: 'Chart type' }).getByRole('button', { name: 'Box' })).toHaveAttribute('aria-pressed', 'true');
});

test('filters all charts by what is clicked in one', async ({ app, page }) => {
  await app.importFiles({ name: 'sales.csv', text: SALES });
  await app.show('Dashboard');
  await page.getByRole('button', { name: 'Add charts for sales' }).click();
  // These two are not among the suggested ones
  await app.show('Visualization');
  for (const [type, field] of [['Pie', 'Slices'], ['Box', 'Group by (optional)']]) {
    await page.getByRole('group', { name: 'Chart type' }).getByRole('button', { name: type }).click();
    await page.getByRole('combobox', { name: field }).click();
    await page.getByRole('option', { name: 'region' }).click();
    await page.getByRole('button', { name: 'Add to dashboard' }).click();
  }
  await app.show('Dashboard');

  const expectFilters = async (filters: string[], rows: number) => {
    await expect(app.filters).toHaveText(filters);
    await expect(app.card('Count of rows').getByText(String(rows), { exact: true })).toBeVisible();
  };
  await expectFilters([], 6);

  const bars = app.card('Sum of units by region').locator('.barlayer .point');
  await app.clickChart(bars.nth(1));
  await expectFilters(['region South'], 2);
  // The clicked chart still shows both
  await expect(bars).toHaveCount(2);
  await page.keyboard.down('ControlOrMeta');
  await app.clickChart(bars.nth(0));
  await page.keyboard.up('ControlOrMeta');
  await expectFilters(['region South, North'], 6);
  await app.clickChart(bars.nth(1));
  await expectFilters(['region South'], 2);
  await page.reload();
  await app.show('Dashboard');
  await expectFilters(['region South'], 2);
  await page.getByRole('button', { name: 'Remove the filter for region' }).click();
  await expectFilters([], 6);

  const byDayAndRegion = (layer: string) => app.card('Sum of units by day and region').filter({ has: page.locator(layer) }).locator('.nsewdrag');
  const clicks: [mark: Locator, position: { x: number; y: number } | undefined, filters: string[], rows: number][] = [
    // The second of four days, on which one region has no value
    [byDayAndRegion('.scatterlayer .trace'), { x: 1 / 3, y: 0.5 }, ['day Mar 4, 2025'], 1],
    [byDayAndRegion('.heatmaplayer image'), { x: 2.5 / 4, y: 1.5 / 2 }, ['day Mar 5, 2025', 'region South'], 1],
    [app.card('Sum of units by region').locator('.pielayer .slice path.surface').nth(1), undefined, ['region South'], 2],
    [app.card('units by region').locator('.boxlayer path.box').nth(0), undefined, ['region North'], 4],
  ];
  for (const [mark, position, filters, rows] of clicks) {
    await app.clickChart(mark, position);
    await expectFilters(filters, rows);
    // The same again brings the rest back
    await app.clickChart(mark, position);
    await expectFilters([], 6);
  }
});

test('filters all charts by dates, values and numbers', async ({ app, page }) => {
  await app.importFiles({ name: 'sales.csv', text: `${SALES}\n2024-06-01,North,50` });
  await app.show('Dashboard');
  await page.getByRole('button', { name: 'Add charts for sales' }).click();
  const rows = app.card('Count of rows');
  const addFilter = async (column: string) => {
    await page.getByRole('button', { name: 'Filter', exact: true }).click();
    await page.getByRole('option', { name: column }).click();
  };

  await addFilter('day');
  await page.getByRole('button', { name: 'Last 7 days' }).click();
  await expect(app.filters).toHaveText(['day last 7 days']);
  await expect(rows).toContainText('6');
  await page.getByLabel('From', { exact: true }).fill('2025-03-04');
  await page.getByLabel('To', { exact: true }).fill('2025-03-05');
  await expect(app.filters).toHaveText(['day Mar 4, 2025 – Mar 5, 2025']);
  await expect(rows).toContainText('3');

  // Clicks narrow it down further
  await page.keyboard.press('Escape');
  await app.clickChart(app.card('Sum of units by day').locator('.scatterlayer .point').first());
  await expect(app.filters).toHaveText(['day Mar 4, 2025 – Mar 5, 2025', 'day Mar 4, 2025']);
  await expect(rows).toContainText('1');
  await page.getByRole('button', { name: 'Remove the filter for day' }).last().click();

  await addFilter('region');
  await page.getByRole('checkbox', { name: 'South' }).check();
  await expect(app.filters.last()).toHaveText('region South');
  await expect(rows).toContainText('1');
  await page.getByTitle('Choose another column').click();
  await page.getByRole('option', { name: 'units' }).click();
  await page.getByLabel('To', { exact: true }).fill('10');
  await expect(app.filters.last()).toHaveText('units up to 10');
  await expect(app.card('Sum of units')).toContainText('Nothing passes the filters');

  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Clear all' }).click();
  await expect(app.filters).toHaveCount(0);
  await expect(rows).toContainText('7');
});

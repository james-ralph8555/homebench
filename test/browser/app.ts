import path from 'node:path';
import { expect, test as base, type Download, type Locator, type Page } from '@playwright/test';

export { expect };

/** A file of `test/samples` or an absolute path, or a file made up by a test */
type ImportedFile = string | { name: string; text: string };

/** The app in one window, used the way people do. */
export class App {
  constructor(readonly page: Page) {}

  /** Load the page and wait for the database. */
  async open(): Promise<this> {
    await this.page.goto('/');
    await expect(this.storageStatus).toBeVisible({ timeout: 45_000 });
    return this;
  }

  /** Says where the data is once the database is open */
  get storageStatus(): Locator {
    return this.page.getByText(/^(Stored in this browser|Shared with another window|Not stored)/);
  }

  async show(name: 'Import Data' | 'Query Editor' | 'Visualization' | 'Dashboard'): Promise<void> {
    await this.page.getByRole('tab', { name, exact: true }).click();
  }

  /** Import files and wait until all of them are tables. */
  async importFiles(...files: ImportedFile[]): Promise<void> {
    await this.show('Import Data');
    const input = this.page.locator('input[type=file]');
    const [first] = files;
    if (typeof first === 'string') await input.setInputFiles(files.map((file) => path.resolve(__dirname, '../samples', String(file))));
    else await input.setInputFiles(files.flatMap((file) => (typeof file === 'string' ? [] : [{ name: file.name, mimeType: 'text/plain', buffer: Buffer.from(file.text) }])));
    await expect(this.imports.first()).toBeVisible();
    await expect(this.imports.getByText(/^(Waiting|Importing)/)).toHaveCount(0, { timeout: 45_000 });
  }

  get imports(): Locator {
    return this.page.getByRole('list', { name: 'Imports' }).getByRole('listitem');
  }

  get editor(): Locator {
    return this.page.locator('.cm-content:visible');
  }

  /** Empty the editor and put the cursor there. */
  async startOver(): Promise<void> {
    await this.show('Query Editor');
    await this.editor.click();
    await this.page.keyboard.press('ControlOrMeta+a');
    await this.page.keyboard.press('Delete');
  }

  async run(sql: string): Promise<void> {
    await this.startOver();
    await this.page.keyboard.insertText(sql);
    await this.page.keyboard.press('ControlOrMeta+Enter');
  }

  /** Run a statement that returns no rows, and wait for it. */
  async execute(sql: string): Promise<void> {
    await this.run(sql);
    await expect(this.page.getByText(/(done|affected) · /).filter({ visible: true })).toBeVisible();
  }

  /** The cells of the visible result, as text */
  async rows(): Promise<string[][]> {
    return this.page.locator('.ag-center-cols-container .ag-row:visible').evaluateAll((rows) => {
      const inOrder = (elements: Iterable<Element>, attribute: string) =>
        Array.from(elements).sort((a, b) => Number(a.getAttribute(attribute)) - Number(b.getAttribute(attribute)));
      return inOrder(rows, 'row-index').map((row) => inOrder(row.children, 'aria-colindex').map((cell) => cell.textContent ?? ''));
    });
  }

  async expectRows(rows: string[][]): Promise<void> {
    await expect.poll(() => this.rows()).toEqual(rows);
  }

  async expectQuery(sql: string, rows: string[][]): Promise<void> {
    await this.run(sql);
    await this.expectRows(rows);
  }

  /** The menu of a table or view in the sidebar */
  table(name: string): Locator {
    return this.page.getByRole('button', { name: `Actions for ${name}`, exact: true });
  }

  async chooseForTable(name: string, action: string): Promise<void> {
    await this.show('Query Editor');
    await this.table(name).click();
    await this.page.getByRole('menuitem', { name: action }).click();
  }

  /** Errors on the page. Next.js has an empty alert of its own for screen readers. */
  get alerts(): Locator {
    return this.page.locator('[role=alert]:not(#__next-route-announcer__):visible');
  }

  get cards(): Locator {
    return this.page.getByTestId('dashboard-card');
  }

  card(title: string): Locator {
    return this.cards.filter({ has: this.page.getByRole('heading', { name: title, exact: true }) });
  }

  /** What the dashboard is filtered by, like `region North` */
  get filters(): Locator {
    return this.page.getByRole('group', { name: 'Filters' }).getByTitle('Click to change');
  }

  /** Click somewhere in a chart, by default in the middle of one of its marks. Plotly handles the mouse in a layer above them. */
  async clickChart(mark: Locator, { x, y } = { x: 0.5, y: 0.5 }): Promise<void> {
    // Charts move for as long as others are loading
    await expect(this.page.locator('.animate-pulse:visible')).toHaveCount(0);
    // Firefox would be content with seeing a part of it
    await mark.evaluate((element) => element.scrollIntoView({ block: 'center' }));
    const box = (await mark.boundingBox())!;
    await this.page.mouse.click(box.x + box.width * x, box.y + box.height * y);
  }

  /** Get the file that something makes the app save. */
  async download(action: () => Promise<void>): Promise<Download> {
    const [download] = await Promise.all([this.page.waitForEvent('download'), action()]);
    return download;
  }

  async downloadBackup(file: string): Promise<void> {
    await this.page.getByRole('button', { name: 'Open settings' }).click();
    const download = await this.download(() => this.page.getByRole('dialog').getByRole('button', { name: 'Download' }).click());
    await download.saveAs(file);
    await this.page.keyboard.press('Escape');
  }
}

/** What browsers say about things that work as intended */
const KNOWN_WARNINGS = [
  // DuckDB, about the file an export creates. For any other file it would mean that data is not saved.
  /^Buffering missing file: export_/,
  // Firefox, about how DuckDB is compiled, and about messages to its worker
  /WebAssembly exception handling 'try' instruction is deprecated/,
  /The execution of microtasks on this page was reordered/,
  // Firefox and Safari, whose workers take preloaded files from the cache at best
  /preload.* not used within a few seconds/,
  // Both, on machines without a graphics card
  /GL Driver Message|Failed to create WebGL context/,
];

interface Fixtures {
  app: App;
  /** Problems a test causes on purpose */
  expectedProblems: RegExp | null;
}

/** Every test starts with an empty browser, and fails if a problem is logged or anything is loaded from elsewhere. */
export const test = base.extend<Fixtures>({
  expectedProblems: [null, { option: true }],
  context: async ({ browser, browserName, playwright, baseURL, expectedProblems }, use, testInfo) => {
    const context = browserName === 'webkit'
      // Its private windows, which tests use by default, cannot store files
      ? await playwright.webkit.launchPersistentContext(testInfo.outputPath('profile'))
      : await browser.newContext();
    // Other browsers allow copying after a click and have no such permission
    if (browserName === 'chromium') await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    const problems: string[] = [];
    context.on('console', (message) => {
      const isProblem = message.type() === 'error' || message.type() === 'warning';
      if (isProblem && !KNOWN_WARNINGS.some((known) => known.test(message.text()))) problems.push(`${message.type()}: ${message.text()}`);
    });
    context.on('weberror', (error) => problems.push(`uncaught: ${error.error().stack ?? error.error()}`));
    context.on('request', (request) => {
      if (!/^(blob|data):/.test(request.url()) && !request.url().startsWith(baseURL!)) problems.push(`request to ${request.url()}`);
    });
    context.on('response', (response) => {
      if (response.status() >= 400) problems.push(`${response.status()} for ${response.url()}`);
    });
    await use(context);
    await context.close();
    expect(problems.filter((problem) => !expectedProblems?.test(problem))).toEqual([]);
  },
  app: async ({ page }, use) => {
    await use(await new App(page).open());
  },
});

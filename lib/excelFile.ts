/**
 * Finds the tables in an Excel workbook: its sheets, where the data starts, and
 * which columns hold dates.
 *
 * DuckDB reads the cells, but takes the width of a sheet from its first row and
 * the type of a column from its first value. A title above the data or an empty
 * cell in the first row is enough to lose columns or make an import fail. Dates
 * are plain numbers that only their format tells apart.
 */

export type CellKind = 'text' | 'number' | 'boolean' | 'date' | 'timestamp' | 'time' | 'duration';

/** A row of a sheet: the kind of value in each column that has one */
export interface SheetRow {
  /** Counted from 1 */
  number: number;
  cells: Map<number, CellKind>;
}

export interface Sheet {
  name: string;
  /** What to call it in a query; see `withPlainSheetNames` */
  key: string;
  /** The first rows */
  rows: SheetRow[];
  lastRow: number;
  /** Whether day 0 is in 1904, as in files from old Macs, rather than in 1899 */
  isDate1904: boolean;
}

/** Where the table in a sheet is */
export interface TableLayout {
  /** The row with the column names, or with the first data if it has none */
  firstRow: number;
  hasHeader: boolean;
  /** Counted from 0 */
  firstColumn: number;
  /** Kinds of values in each column, as far as the first rows tell */
  columns: ReadonlySet<CellKind>[];
}

/** Rows to look at. Later ones can still hold something else, which the import checks. */
const MAX_SAMPLED_ROWS = 1000;
const MAX_HEAD_CHARACTERS = 4_000_000;
/** Enough to contain the start of the last row */
const TAIL_BYTES = 1_000_000;

const WORKBOOK = 'xl/workbook.xml';

/** The names of all sheets, with others for those DuckDB cannot find by name. */
function sheetKeys(workbook: string): string[] {
  const names = elements(workbook, 'sheet').map((sheet) => attribute(sheet, 'name') ?? '');
  return names.map((name, i) => {
    if (!/[&<>"']/.test(name)) return name;
    let key = `sheet_${i + 1}`;
    while (names.includes(key)) key += '_';
    return key;
  });
}

/**
 * The workbook with the sheet names that DuckDB can find. It escapes the name it
 * is given like XML and compares that to the plain one, so `P&L` never matches.
 */
export async function withPlainSheetNames(file: File): Promise<File> {
  const archive = await openZip(file);
  const stream = await archive.open(WORKBOOK);
  const workbook = stream ? await new Response(stream).text() : '';
  const keys = sheetKeys(workbook);
  let position = 0;
  const renamed = workbook.replace(/<(?:\w+:)?sheet\b[^>]*>/g, (tag) => {
    const key = keys[position++];
    return attribute(tag, 'name') === key ? tag : tag.replace(/(\sname=")[^"]*"/, `$1${key}"`);
  });
  return renamed === workbook ? file : new File([archive.replace(WORKBOOK, new TextEncoder().encode(renamed))], file.name);
}

/** The visible sheets that contain something, in order. */
export async function readWorkbook(file: Blob): Promise<Sheet[]> {
  const archive = await openZip(file);
  const readText = async (path: string) => {
    const stream = await archive.open(path);
    return stream ? new Response(stream).text() : '';
  };
  const workbook = await readText(WORKBOOK);
  const targets = new Map(elements(await readText('xl/_rels/workbook.xml.rels'), 'Relationship').map((link) => [attribute(link, 'Id'), attribute(link, 'Target') ?? '']));
  const formats = cellFormats(await readText('xl/styles.xml'));
  const isDate1904 = elements(workbook, 'workbookPr').some((properties) => /^(1|true)$/.test(attribute(properties, 'date1904') ?? ''));

  const sheets: Sheet[] = [];
  const keys = sheetKeys(workbook);
  for (const [position, sheet] of elements(workbook, 'sheet').entries()) {
    if ((attribute(sheet, 'state') ?? 'visible') !== 'visible') continue;
    const target = targets.get(attribute(sheet, 'r:id') ?? attribute(sheet, 'id')) ?? '';
    const stream = await archive.open(target.startsWith('/') ? target.slice(1) : `xl/${target}`);
    if (!stream) continue;
    const { rows, lastRow } = await scanSheet(stream, formats);
    if (rows.some(({ cells }) => cells.size > 0)) sheets.push({ name: attribute(sheet, 'name') ?? '', key: keys[position], rows, lastRow, isDate1904 });
  }
  return sheets;
}

/**
 * Where the table in a sheet starts, and what is in its columns. Titles and
 * notes above it fill fewer columns than the table does.
 * @param chosen - What someone decided for this sheet
 */
export function findTable(
  rows: readonly SheetRow[],
  chosen: { firstRow?: number; hasHeader?: boolean } = {}
): TableLayout | null {
  const { firstRow = 0 } = chosen;
  const filled = rows.filter(({ number, cells }) => number >= firstRow && cells.size > 0);
  const widest = Math.max(0, ...filled.map(({ cells }) => cells.size));
  const start = chosen.firstRow === undefined ? filled.findIndex(({ cells }) => cells.size >= widest * 0.6) : 0;
  const table = filled.slice(start);
  if (table.length === 0) return null;
  const [header, ...data] = table;
  const hasHeader = chosen.hasHeader ?? (data.length > 0 && [...header.cells.values()].includes('text'));

  const indexes = table.flatMap(({ cells }) => [...cells.keys()]);
  const firstColumn = indexes.reduce((a, b) => Math.min(a, b));
  const columnCount = indexes.reduce((a, b) => Math.max(a, b)) - firstColumn + 1;
  const columns = Array.from({ length: columnCount }, () => new Set<CellKind>());
  for (const { cells } of hasHeader ? data : table) {
    for (const [index, kind] of cells) columns[index - firstColumn].add(kind);
  }
  return { firstRow: header.number, hasHeader, firstColumn, columns };
}

/** The first rows of a sheet and the number of the last one. */
async function scanSheet(stream: ReadableStream<Uint8Array>, formats: readonly CellKind[]): Promise<{ rows: SheetRow[]; lastRow: number }> {
  const decoder = new TextDecoder();
  let head = '';
  let tail: Uint8Array[] = [];
  let tailBytes = 0;
  const reader = stream.getReader();
  for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
    if (head.length < MAX_HEAD_CHARACTERS) head += decoder.decode(chunk.value, { stream: true });
    tail.push(chunk.value);
    tailBytes += chunk.value.length;
    while (tailBytes - tail[0].length > TAIL_BYTES) tailBytes -= tail.shift()!.length;
  }
  const rows = parseRows(head, formats);
  const end = await new Blob(tail as BlobPart[]).text();
  const lastRow = Number(/[\s\S]*<(?:\w+:)?row\b[^>]*?\sr="(\d+)"/.exec(end)?.[1] ?? 0);
  tail = [];
  return { rows, lastRow: Math.max(lastRow, rows[rows.length - 1]?.number ?? 0) };
}

export function parseRows(xml: string, formats: readonly CellKind[]): SheetRow[] {
  const rows: SheetRow[] = [];
  // The last row may have been cut off, and then does not match
  for (const [, attributes, content = ''] of xml.matchAll(/<(?:\w+:)?row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?row>)/g)) {
    const number = Number(attribute(attributes, 'r')) || (rows[rows.length - 1]?.number ?? 0) + 1;
    const cells = new Map<number, CellKind>();
    let next = 0;
    for (const [, cell, value = ''] of content.matchAll(/<(?:\w+:)?c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g)) {
      const index = columnIndex(attribute(cell, 'r')) ?? next;
      next = index + 1;
      const kind = cellKind(attribute(cell, 't'), formats[Number(attribute(cell, 's') ?? 0)] ?? 'number', value);
      if (kind) cells.set(index, kind);
    }
    rows.push({ number, cells });
    if (rows.length >= MAX_SAMPLED_ROWS) break;
  }
  return rows;
}

function cellKind(type: string | null, format: CellKind, content: string): CellKind | null {
  // Text outside of tags, so that neither an empty cell nor a formula without a result counts
  const value = content.replace(/<(?:\w+:)?f\b[\s\S]*?(?:\/>|<\/(?:\w+:)?f>)/g, '').replace(/<[^>]*>/g, '');
  if (value === '') return null;
  if (type === 'b') return 'boolean';
  if (type === 'd') return 'timestamp';
  return type === null || type === 'n' ? format : 'text';
}

/** `C12` → 2 */
function columnIndex(reference: string | null): number | null {
  const letters = /^[A-Z]+/.exec(reference ?? '')?.[0];
  return letters ? [...letters].reduce((index, letter) => index * 26 + letter.charCodeAt(0) - 64, 0) - 1 : null;
}

/** 2 → `C` */
export function columnLetters(index: number): string {
  const rest = Math.floor(index / 26);
  return (rest > 0 ? columnLetters(rest - 1) : '') + String.fromCharCode(65 + (index % 26));
}

/** What numbers with each of the workbook's cell styles mean. */
export function cellFormats(styles: string): CellKind[] {
  const codes = new Map(elements(styles, 'numFmt').map((format) => [Number(attribute(format, 'numFmtId')), attribute(format, 'formatCode') ?? '']));
  const cellStyles = /<(?:\w+:)?cellXfs\b[\s\S]*?<\/(?:\w+:)?cellXfs>/.exec(styles)?.[0] ?? '';
  return elements(cellStyles, 'xf').map((style) => {
    const id = Number(attribute(style, 'numFmtId') ?? 0);
    return formatKind(codes.get(id) ?? BUILT_IN_FORMATS[id] ?? '');
  });
}

/** Formats that files refer to by number only */
const BUILT_IN_FORMATS: Record<number, string | undefined> = {
  14: 'm/d/yy', 15: 'd-mmm-yy', 16: 'd-mmm', 17: 'mmm-yy', 18: 'h:mm AM/PM', 19: 'h:mm:ss AM/PM', 20: 'h:mm', 21: 'h:mm:ss', 22: 'm/d/yy h:mm',
  45: 'mm:ss', 46: '[h]:mm:ss', 47: 'mm:ss.0',
};

function formatKind(code: string): CellKind {
  if (/\[(h+|m+|s+)\]/i.test(code)) return 'duration';
  // Without literal text, colors and conditions; only the format for positive numbers matters
  const symbols = code.replace(/"[^"]*"|\\.|\[[^\]]*\]|_./g, '').split(';')[0].replace(/general/i, '');
  const hasDate = /[dy]/i.test(symbols) || /m/i.test(symbols.replace(/am\/pm/i, '')) && !/[hs]/i.test(symbols);
  const hasTime = /[hs]/i.test(symbols);
  return hasDate ? (hasTime ? 'timestamp' : 'date') : hasTime ? 'time' : 'number';
}

/** The attributes of every element with this name, whatever its namespace prefix. */
const elements = (xml: string, name: string): string[] =>
  [...xml.matchAll(new RegExp(`<(?:\\w+:)?${name}\\b([^>]*?)/?>`, 'g'))].map(([, attributes]) => attributes);

function attribute(attributes: string, name: string): string | null {
  const value = new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(attributes)?.[1];
  if (value === undefined) return null;
  const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
  return value.replace(/&(?:#x([\da-f]+)|#(\d+)|(\w+));/gi, (all, hex?: string, decimal?: string, entity?: string) =>
    hex ? String.fromCodePoint(parseInt(hex, 16)) : decimal ? String.fromCodePoint(Number(decimal)) : entities[entity ?? ''] ?? all);
}

/**
 * The archive without anything in front of it. DuckDB's Excel files start with an
 * extra byte in the browser, which strict readers take for damage.
 */
export async function trimArchive(file: Blob): Promise<Blob> {
  const { offset } = await openZip(file);
  return offset > 0 ? file.slice(offset) : file;
}

interface ZipArchive {
  /** Where the archive starts */
  offset: number;
  /** The content of a file, or null if there is none at this path */
  open: (path: string) => Promise<ReadableStream<Uint8Array> | null>;
  /** The archive with other content for one of its files */
  replace: (path: string, content: Uint8Array) => Blob;
}

/** Open a ZIP archive, which Excel workbooks are. */
async function openZip(whole: Blob): Promise<ZipArchive> {
  // The directory is at the end, followed by a record that may carry a comment
  const endStart = Math.max(0, whole.size - 65_557);
  const end = new DataView(await whole.slice(endStart).arrayBuffer());
  let record = end.byteLength - 22;
  while (record >= 0 && end.getUint32(record, true) !== 0x06054b50) record--;
  if (record < 0) throw new Error('This is not an Excel workbook in the .xlsx format.');

  // Positions count from the start of the archive, which may not be that of the file
  const [directoryLength, directoryStart] = [end.getUint32(record + 12, true), end.getUint32(record + 16, true)];
  const offset = Math.max(0, endStart + record - directoryLength - directoryStart);
  const file = whole.slice(offset);
  const view = async (start: number, stop: number) => new DataView(await file.slice(start, stop).arrayBuffer());
  const directory = await view(directoryStart, directoryStart + directoryLength);
  /** Where in the directory each file is listed */
  const entries = new Map<string, number>();
  for (let at = 0; at + 46 <= directory.byteLength && directory.getUint32(at, true) === 0x02014b50;) {
    const nameLength = directory.getUint16(at + 28, true);
    entries.set(new TextDecoder().decode(new Uint8Array(directory.buffer, at + 46, nameLength)), at);
    at += 46 + nameLength + directory.getUint16(at + 30, true) + directory.getUint16(at + 32, true);
  }

  return {
    offset,
    open: async (path) => {
      const entry = entries.get(path);
      if (entry === undefined) return null;
      const headerStart = directory.getUint32(entry + 42, true);
      const header = await view(headerStart, headerStart + 30);
      const start = headerStart + 30 + header.getUint16(26, true) + header.getUint16(28, true);
      const content = file.slice(start, start + directory.getUint32(entry + 20, true)).stream();
      // 8 is deflate, the only compression these files use
      return directory.getUint16(entry + 10, true) === 8 ? content.pipeThrough(new DecompressionStream('deflate-raw')) : content;
    },

    // The new content goes where the directory was, uncompressed, and the directory after it.
    // The old one gets another name, because DuckDB takes the first file of a name it comes across.
    replace: (path, content) => {
      const name = new TextEncoder().encode(path);
      const oldName = new TextEncoder().encode(path.replace(/.$/, '_'));
      const checksum = crc32(content);
      const header = new DataView(new ArrayBuffer(30));
      header.setUint32(0, 0x04034b50, true);
      header.setUint16(4, 20, true);
      header.setUint16(12, 0x21, true); // 1980-01-01
      header.setUint32(14, checksum, true);
      header.setUint32(18, content.length, true);
      header.setUint32(22, content.length, true);
      header.setUint16(26, name.length, true);

      const newDirectory = new DataView(directory.buffer.slice(0));
      const entry = entries.get(path)!;
      const oldNameStart = directory.getUint32(entry + 42, true) + 30;
      newDirectory.setUint16(entry + 8, 0, true);
      newDirectory.setUint16(entry + 10, 0, true);
      newDirectory.setUint32(entry + 16, checksum, true);
      newDirectory.setUint32(entry + 20, content.length, true);
      newDirectory.setUint32(entry + 24, content.length, true);
      newDirectory.setUint32(entry + 42, directoryStart, true);
      const newEnd = new DataView(end.buffer.slice(record));
      newEnd.setUint32(16, directoryStart + 30 + name.length + content.length, true);
      return new Blob([
        file.slice(0, oldNameStart), oldName, file.slice(oldNameStart + oldName.length, directoryStart),
        header, name, content as BlobPart, newDirectory, newEnd,
      ]);
    },
  };
}

function crc32(bytes: Uint8Array): number {
  let checksum = ~0;
  for (const byte of bytes) {
    checksum ^= byte;
    for (let bit = 0; bit < 8; bit++) checksum = (checksum >>> 1) ^ (checksum & 1 ? 0xedb88320 : 0);
  }
  return ~checksum >>> 0;
}

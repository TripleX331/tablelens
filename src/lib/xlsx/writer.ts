// Streaming XLSX writer — owned by xlsx agent.
// Builds a valid OOXML workbook on the fly with fflate's streaming ZIP:
// only the current XML chunk, the already-compressed output chunks and a small
// sample of rows (used for column widths) live in memory at once.
import { Zip, ZipDeflate, strToU8 } from 'fflate';

export interface XlsxColumn {
  name: string;
  type?: string;
}

export interface WriteXlsxOptions {
  sheetName: string;
  columns: XlsxColumn[];
  /** Row-by-row stream: each yielded item is ONE row (an array of cells). */
  stream: AsyncIterable<unknown[]>;
  maxRows?: number;
  onProgress?: (rowsWritten: number) => void;
}

export interface WriteXlsxResult {
  blob: Blob;
  rowsWritten: number;
  truncated: boolean;
}

export const XLSX_MIME_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
/** Hard Excel limit for rows in a single worksheet. */
export const MAX_XLSX_ROWS = 1_048_576;
/** Hard Excel limit for columns in a single worksheet. */
export const MAX_XLSX_COLUMNS = 16_384;

const MAX_CELL_TEXT_LENGTH = 32_767;
const SAMPLE_ROW_LIMIT = 200;
const PROGRESS_ROW_STEP = 2000;
const XML_FLUSH_THRESHOLD = 192 * 1024;
const SHEET_COMPRESSION_LEVEL = 5 as const;
const STYLE_HEADER = 1;
const STYLE_DATE = 2;
const STYLE_DATETIME = 3;
const XML_DECLARATION = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const NS_MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const NS_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const NS_PKG_RELS = 'http://schemas.openxmlformats.org/package/2006/relationships';

// ── Text / XML helpers ───────────────────────────────────────────────────────

const XML_ILLEGAL_BMP = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\uFFFE\uFFFF]/g;
const SURROGATE_PAIR_OR_LONE = /[\uD800-\uDBFF][\uDC00-\uDFFF]|[\uD800-\uDFFF]/g;
const XML_ESCAPE_RE = /[&<>"'\r]/g;
const XML_ESCAPE_MAP: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&apos;',
  '\r': '&#13;',
};

/**
 * Drop characters that are illegal in XML 1.0 (most C0 controls, C1 controls,
 * U+FFFE/U+FFFF and unpaired surrogates) while keeping tabs, newlines and CR.
 */
function sanitizeXmlText(value: string): string {
  return value
    .replace(XML_ILLEGAL_BMP, '')
    .replace(SURROGATE_PAIR_OR_LONE, (match) => (match.length === 2 ? match : ''));
}

/** XML-escape text and attribute values; CR is encoded numerically so parsers do not normalize it. */
function escapeXml(text: string): string {
  return text.replace(XML_ESCAPE_RE, (ch) => XML_ESCAPE_MAP[ch]);
}

/** Truncate by UTF-16 code units without splitting a surrogate pair. */
function truncateUtf16(value: string, maxUnits: number): string {
  if (value.length <= maxUnits) return value;
  let end = maxUnits;
  const last = value.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return value.slice(0, end);
}

/**
 * Make a sheet name acceptable to Excel: strip []:*?/\ and XML-illegal chars,
 * replace line breaks with spaces, drop leading/trailing apostrophes and
 * whitespace, truncate to 31 UTF-16 units and fall back to "Data".
 */
export function sanitizeSheetName(input: string): string {
  let name = sanitizeXmlText(typeof input === 'string' ? input : input == null ? '' : String(input));
  name = name.replace(/[\[\]:*?\/\\]/g, '');
  name = name.replace(/[\r\n\t]+/g, ' ');
  name = name.replace(/^['\s]+|['\s]+$/g, '');
  name = truncateUtf16(name, 31);
  name = name.replace(/^['\s]+|['\s]+$/g, '');
  return name || 'Data';
}

/**
 * Column headers are cell text, so []:*?/\ are kept (they are legal in cells);
 * only XML-illegal characters are removed, plus whitespace-only names become
 * "Column N". Very long names are capped at Excel's 32,767-char cell limit.
 */
function sanitizeColumnName(raw: unknown, index: number): string {
  let name = sanitizeXmlText(typeof raw === 'string' ? raw : raw == null ? '' : String(raw));
  if (name.length > MAX_CELL_TEXT_LENGTH) name = truncateUtf16(name, MAX_CELL_TEXT_LENGTH);
  if (name.trim() === '') return 'Column ' + (index + 1);
  return name;
}

function readColumnName(column: unknown): unknown {
  if (typeof column === 'string') return column;
  if (column && typeof column === 'object' && 'name' in column) {
    return (column as { name?: unknown }).name;
  }
  return undefined;
}

function columnIndexToLetters(index: number): string {
  let n = index + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function buildColumnLetters(count: number): string[] {
  const letters: string[] = [];
  for (let i = 0; i < count; i++) letters.push(columnIndexToLetters(i));
  return letters;
}

// ── Dates / numbers ──────────────────────────────────────────────────────────

const EXCEL_EPOCH_MS = Date.UTC(1899, 11, 30);
const MS_PER_DAY = 86_400_000;

/**
 * Convert a JS Date using its LOCAL wall-clock fields to an Excel 1900-system
 * serial number (1899-12-30 epoch, which compensates for Excel's fake 1900-02-29).
 * Midnight dates are marked dateOnly so they can use the yyyy-mm-dd format.
 */
function excelDateSerial(date: Date): { serial: number; dateOnly: boolean } {
  const year = date.getFullYear();
  const month = date.getMonth();
  const day = date.getDate();
  const hours = date.getHours();
  const minutes = date.getMinutes();
  const seconds = date.getSeconds();
  const milliseconds = date.getMilliseconds();
  const dayMs = Date.UTC(year, month, day) - EXCEL_EPOCH_MS;
  const timeMs = ((hours * 60 + minutes) * 60 + seconds) * 1000 + milliseconds;
  const raw = (dayMs + timeMs) / MS_PER_DAY;
  return {
    serial: Math.round(raw * 1e10) / 1e10,
    dateOnly: hours === 0 && minutes === 0 && seconds === 0 && milliseconds === 0,
  };
}

// ── Column width estimation ──────────────────────────────────────────────────

function isWideCodePoint(cp: number): boolean {
  if (cp < 0x1100) return false;
  return (
    cp <= 0x115f ||
    cp === 0x2329 ||
    cp === 0x232a ||
    (cp >= 0x2e80 && cp <= 0x303e) ||
    (cp >= 0x3040 && cp <= 0xa4cf) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe10 && cp <= 0xfe19) ||
    (cp >= 0xfe30 && cp <= 0xfe6f) ||
    (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x1f000 && cp <= 0x1faff) ||
    (cp >= 0x20000 && cp <= 0x3fffd)
  );
}

function charDisplayWidth(cp: number): number {
  if (cp === 0 || cp === 0x200b || cp === 0xfeff) return 0;
  if (cp < 0x20 || (cp >= 0x7f && cp <= 0x9f)) return 0;
  if (
    (cp >= 0x0300 && cp <= 0x036f) ||
    (cp >= 0x1ab0 && cp <= 0x1aff) ||
    (cp >= 0x1dc0 && cp <= 0x1dff) ||
    (cp >= 0x20d0 && cp <= 0x20ff) ||
    (cp >= 0xfe20 && cp <= 0xfe2f)
  ) {
    return 0;
  }
  return isWideCodePoint(cp) ? 2 : 1;
}

/** Display width in Excel character units: CJK / emoji count as 2, combining marks as 0. */
function textDisplayWidth(text: string): number {
  let widest = 0;
  let current = 0;
  for (let i = 0; i < text.length; ) {
    const cp = text.codePointAt(i) as number;
    i += cp > 0xffff ? 2 : 1;
    if (cp === 0x0a || cp === 0x0d) {
      if (current > widest) widest = current;
      current = 0;
      continue;
    }
    current += charDisplayWidth(cp);
  }
  return Math.max(widest, current);
}

/** Approximate the on-screen text of a cell for width estimation. */
function cellDisplayText(value: unknown): string {
  if (value == null) return '';
  switch (typeof value) {
    case 'string':
      return sanitizeXmlText(value);
    case 'number':
      return String(value);
    case 'boolean':
      return value ? 'TRUE' : 'FALSE';
    case 'bigint':
      return String(value);
    case 'object': {
      if (value instanceof Date) {
        if (!Number.isFinite(value.getTime())) return '';
        return excelDateSerial(value).dateOnly ? 'YYYY-MM-DD' : 'YYYY-MM-DD HH:MM:SS';
      }
      try {
        return sanitizeXmlText(String(value));
      } catch {
        return '';
      }
    }
    default:
      try {
        return sanitizeXmlText(String(value));
      } catch {
        return '';
      }
  }
}

function computeColumnWidths(headerNames: string[], sampleRows: unknown[][], columnCount: number): number[] {
  const maxUnits: number[] = [];
  for (let c = 0; c < columnCount; c++) maxUnits.push(textDisplayWidth(headerNames[c] ?? ''));
  for (const row of sampleRows) {
    const limit = Math.min(columnCount, row.length);
    for (let c = 0; c < limit; c++) {
      const width = textDisplayWidth(cellDisplayText(row[c]));
      if (width > maxUnits[c]) maxUnits[c] = width;
    }
  }
  const widths: number[] = [];
  for (let c = 0; c < columnCount; c++) {
    const raw = Math.ceil(maxUnits[c] + 2);
    widths.push(Math.min(45, Math.max(10, raw)));
  }
  return widths;
}

// ── Cell XML ─────────────────────────────────────────────────────────────────

function inlineTextNode(rawText: string): string {
  let text = sanitizeXmlText(rawText);
  if (text.length > MAX_CELL_TEXT_LENGTH) text = truncateUtf16(text, MAX_CELL_TEXT_LENGTH);
  let preserve = text.length === 0 || /^\s|\s$/.test(text);
  if (!preserve && (text.indexOf('\n') !== -1 || text.indexOf('\r') !== -1 || text.indexOf('\t') !== -1)) {
    preserve = true;
  }
  return '<is><t' + (preserve ? ' xml:space="preserve"' : '') + '>' + escapeXml(text) + '</t></is>';
}

function inlineStringCell(ref: string, value: string, styleAttr: string): string {
  return '<c r="' + ref + '"' + styleAttr + ' t="inlineStr">' + inlineTextNode(value) + '</c>';
}

function buildDataCell(ref: string, value: unknown): string {
  if (value == null) return '';
  if (typeof value === 'number') {
    if (Number.isFinite(value)) return '<c r="' + ref + '"><v>' + String(value) + '</v></c>';
    return inlineStringCell(ref, String(value), '');
  }
  if (typeof value === 'boolean') {
    return '<c r="' + ref + '" t="b"><v>' + (value ? '1' : '0') + '</v></c>';
  }
  if (typeof value === 'string') {
    return inlineStringCell(ref, value, '');
  }
  if (typeof value === 'bigint') {
    return inlineStringCell(ref, String(value), '');
  }
  if (value instanceof Date) {
    if (!Number.isFinite(value.getTime())) return '';
    const date = excelDateSerial(value);
    const style = date.dateOnly ? STYLE_DATE : STYLE_DATETIME;
    return '<c r="' + ref + '" s="' + style + '"><v>' + String(date.serial) + '</v></c>';
  }
  return inlineStringCell(ref, String(value), '');
}

// ── Static package parts ─────────────────────────────────────────────────────

const STYLES_XML = [
  XML_DECLARATION,
  '<styleSheet xmlns="' + NS_MAIN + '">',
  '<numFmts count="2"><numFmt numFmtId="164" formatCode="yyyy-mm-dd"/><numFmt numFmtId="165" formatCode="yyyy-mm-dd hh:mm:ss"/></numFmts>',
  '<fonts count="2">',
  '<font><sz val="11"/><color rgb="FF1F2937"/><name val="Microsoft YaHei"/><family val="2"/></font>',
  '<font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Microsoft YaHei"/><family val="2"/></font>',
  '</fonts>',
  '<fills count="3">',
  '<fill><patternFill patternType="none"/></fill>',
  '<fill><patternFill patternType="gray125"/></fill>',
  '<fill><patternFill patternType="solid"><fgColor rgb="FF143A2E"/><bgColor indexed="64"/></patternFill></fill>',
  '</fills>',
  '<borders count="2">',
  '<border><left/><right/><top/><bottom/><diagonal/></border>',
  '<border><left/><right/><top/><bottom style="thin"><color rgb="FF143A2E"/></bottom><diagonal/></border>',
  '</borders>',
  '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>',
  '<cellXfs count="4">',
  '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="center"/></xf>',
  '<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>',
  '<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment vertical="center"/></xf>',
  '<xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment vertical="center"/></xf>',
  '</cellXfs>',
  '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>',
  '<dxfs count="0"/>',
  '<tableStyles count="0" defaultTableStyle="TableStyleMedium2" defaultPivotStyle="PivotStyleLight16"/>',
  '</styleSheet>',
].join('\n');

function buildContentTypesXml(): string {
  return (
    XML_DECLARATION +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
    '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
    '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
    '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>' +
    '<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>' +
    '</Types>'
  );
}

function buildRootRelsXml(): string {
  return (
    XML_DECLARATION +
    '<Relationships xmlns="' + NS_PKG_RELS + '">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
    '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>' +
    '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>' +
    '</Relationships>'
  );
}

function buildWorkbookXml(sheetName: string): string {
  return (
    XML_DECLARATION +
    '<workbook xmlns="' + NS_MAIN + '" xmlns:r="' + NS_REL + '">' +
    '<bookViews><workbookView xWindow="0" yWindow="0" windowWidth="24000" windowHeight="12000"/></bookViews>' +
    '<sheets><sheet name="' + escapeXml(sheetName) + '" sheetId="1" r:id="rId1"/></sheets>' +
    '<calcPr calcId="191029"/>' +
    '</workbook>'
  );
}

function buildWorkbookRelsXml(): string {
  return (
    XML_DECLARATION +
    '<Relationships xmlns="' + NS_PKG_RELS + '">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
    '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
    '</Relationships>'
  );
}

function buildCorePropsXml(timestamp: string): string {
  return (
    XML_DECLARATION +
    '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" ' +
    'xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" ' +
    'xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">' +
    '<dc:creator>TableLens</dc:creator>' +
    '<cp:lastModifiedBy>TableLens</cp:lastModifiedBy>' +
    '<dcterms:created xsi:type="dcterms:W3CDTF">' + timestamp + '</dcterms:created>' +
    '<dcterms:modified xsi:type="dcterms:W3CDTF">' + timestamp + '</dcterms:modified>' +
    '</cp:coreProperties>'
  );
}

function buildAppPropsXml(): string {
  return (
    XML_DECLARATION +
    '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" ' +
    'xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">' +
    '<Application>TableLens</Application>' +
    '<AppVersion>16.0300</AppVersion>' +
    '</Properties>'
  );
}

function buildSheetHeadXml(columnCount: number, widths: number[]): string {
  let xml =
    XML_DECLARATION +
    '<worksheet xmlns="' + NS_MAIN + '" xmlns:r="' + NS_REL + '">' +
    '<sheetPr><tabColor rgb="FF143A2E"/></sheetPr>' +
    '<sheetViews><sheetView workbookViewId="0" tabSelected="1" showGridLines="1">' +
    '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>' +
    '<selection pane="bottomLeft" activeCell="A2" sqref="A2"/>' +
    '</sheetView></sheetViews>' +
    '<sheetFormatPr defaultRowHeight="20"/>';
  if (columnCount > 0) {
    xml += '<cols>';
    for (let c = 0; c < columnCount; c++) {
      xml += '<col min="' + (c + 1) + '" max="' + (c + 1) + '" width="' + widths[c] + '" customWidth="1"/>';
    }
    xml += '</cols>';
  }
  xml += '<sheetData>';
  return xml;
}

const PAGE_MARGINS_XML =
  '<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/>';

function buildEmptySheetXml(): string {
  return buildSheetHeadXml(0, []) + '</sheetData>' + PAGE_MARGINS_XML + '</worksheet>';
}

// ── Streaming helpers ────────────────────────────────────────────────────────

/** Yield to the main thread between chunks so rendering and input stay responsive. */
async function yieldToMainThread(): Promise<void> {
  const schedulerLike = (globalThis as { scheduler?: { yield?: () => Promise<void> } }).scheduler;
  if (schedulerLike && typeof schedulerLike.yield === 'function') {
    try {
      await schedulerLike.yield();
      return;
    } catch {
      // fall through to a timer yield
    }
  }
  await new Promise<void>((resolve) => {
    setTimeout(resolve, 0);
  });
}

function addSmallFile(archive: Zip, filename: string, content: string): void {
  const entry = new ZipDeflate(filename, { level: 6 });
  archive.add(entry);
  entry.push(strToU8(content), true);
}

function hasIterator(source: unknown): boolean {
  if (source == null) return false;
  const record = source as Record<PropertyKey, unknown>;
  return typeof record[Symbol.asyncIterator] === 'function' || typeof record[Symbol.iterator] === 'function';
}

function getAsyncIterator(source: AsyncIterable<unknown[]>): AsyncIterator<unknown[]> {
  const maybe = source as unknown as {
    [Symbol.asyncIterator]?: () => AsyncIterator<unknown[]>;
    [Symbol.iterator]?: () => Iterator<unknown[]>;
  };
  if (typeof maybe[Symbol.asyncIterator] === 'function') return maybe[Symbol.asyncIterator]!();
  if (typeof maybe[Symbol.iterator] === 'function') {
    const sync = maybe[Symbol.iterator]!();
    return {
      next: async () => sync.next(),
      return: async (value?: unknown) => {
        if (typeof sync.return === 'function') return sync.return(value);
        return { done: true as const, value: undefined };
      },
    };
  }
  throw new Error('XLSX export failed: stream is not iterable');
}

// ── Public API ───────────────────────────────────────────────────────────────

/**
 * Stream rows into a valid .xlsx workbook (inline strings, header styling,
 * frozen header, auto filter, column widths, date formats).
 *
 * - The stream is row-by-row: every yielded value is one row (unknown[]). Rows
 *   are pulled lazily; only a small initial sample is buffered to estimate
 *   column widths.
 * - maxRows limits DATA rows (header excluded); when the stream has more rows,
 *   at most one extra row is pulled to detect truncation, then the iterator is
 *   closed via return() and the rest of the stream is left untouched.
 * - Empty streams (or maxRows = 0) still produce a valid header-only workbook.
 * - onProgress receives 0, then roughly every 2000 rows and a final count.
 */
export async function writeXlsx(options: WriteXlsxOptions): Promise<WriteXlsxResult> {
  if (!options || typeof options !== 'object') {
    throw new Error('XLSX export failed: missing configuration');
  }
  const rawColumns: unknown[] = Array.isArray(options.columns) ? options.columns : [];
  if (rawColumns.length > MAX_XLSX_COLUMNS) {
    throw new Error('XLSX export failed: column count exceeds the Excel limit (' + MAX_XLSX_COLUMNS + ' columns)');
  }
  const columnNames: string[] = rawColumns.map((column, index) => sanitizeColumnName(readColumnName(column), index));
  const columnCount = columnNames.length;
  const sheetName = sanitizeSheetName(options.sheetName);
  const letters = buildColumnLetters(columnCount);
  const requestedMaxRows = typeof options.maxRows === 'number' ? options.maxRows : MAX_XLSX_ROWS;
  const maxRows = Number.isFinite(requestedMaxRows)
    ? Math.min(MAX_XLSX_ROWS, Math.max(0, Math.floor(requestedMaxRows)))
    : MAX_XLSX_ROWS;
  const onProgress = typeof options.onProgress === 'function' ? options.onProgress : undefined;
  const source = options.stream;
  if (!hasIterator(source)) {
    throw new Error('XLSX export failed: missing iterable data stream');
  }

  let iterator: AsyncIterator<unknown[]> | null = null;
  let exhausted = false;
  let iteratorClosed = false;
  let zip: Zip | null = null;
  let zipFinalized = false;

  try {
    const chunks: BlobPart[] = [];
    let resolveZip: () => void = () => {};
    let rejectZip: (reason?: unknown) => void = () => {};
    const zipDone = new Promise<void>((resolve, reject) => {
      resolveZip = resolve;
      rejectZip = reject;
    });
    const archive = new Zip((error, data, final) => {
      if (error) {
        rejectZip(error);
        return;
      }
      if (data && data.length > 0) chunks.push(data as unknown as BlobPart);
      if (final) resolveZip();
    });
    zip = archive;

    const nowIso = new Date().toISOString();
    addSmallFile(archive, '[Content_Types].xml', buildContentTypesXml());
    addSmallFile(archive, '_rels/.rels', buildRootRelsXml());
    addSmallFile(archive, 'docProps/core.xml', buildCorePropsXml(nowIso));
    addSmallFile(archive, 'docProps/app.xml', buildAppPropsXml());
    addSmallFile(archive, 'xl/workbook.xml', buildWorkbookXml(sheetName));
    addSmallFile(archive, 'xl/_rels/workbook.xml.rels', buildWorkbookRelsXml());
    addSmallFile(archive, 'xl/styles.xml', STYLES_XML);

    const worksheetEntry = new ZipDeflate('xl/worksheets/sheet1.xml', { level: SHEET_COMPRESSION_LEVEL });
    archive.add(worksheetEntry);

    if (onProgress) onProgress(0);

    // No columns: a valid empty worksheet, without touching the stream.
    if (columnCount === 0) {
      worksheetEntry.push(strToU8(buildEmptySheetXml()), true);
      archive.end();
      await zipDone;
      zipFinalized = true;
      const emptyBlob = new Blob(chunks, { type: XLSX_MIME_TYPE });
      return { blob: emptyBlob, rowsWritten: 0, truncated: false };
    }

    iterator = getAsyncIterator(source);

    let rowsWritten = 0;
    let truncated = false;
    let lastProgress = 0;

    const closeIterator = async (): Promise<void> => {
      if (exhausted || iteratorClosed || !iterator) return;
      iteratorClosed = true;
      try {
        await iterator.return?.();
      } catch {
        // best-effort cleanup — never mask the original failure or result
      }
    };

    const pullRow = async (): Promise<unknown[] | null> => {
      if (!iterator) return null;
      const result = await iterator.next();
      if (result.done) {
        exhausted = true;
        return null;
      }
      const value: unknown = result.value;
      if (!Array.isArray(value)) {
        throw new Error('XLSX export failed: every row in the data stream must be an array');
      }
      return value as unknown[];
    };

    // 1. Pull a small sample (bounded by maxRows) for column widths.
    const sampleRows: unknown[][] = [];
    const sampleLimit = Math.min(SAMPLE_ROW_LIMIT, maxRows);
    while (sampleRows.length < sampleLimit) {
      const row = await pullRow();
      if (row === null) break;
      sampleRows.push(row);
    }
    // Reached the row limit while sampling (also covers maxRows = 0): probe once
    // to know whether the stream actually holds more rows than allowed.
    if (!exhausted && sampleRows.length >= maxRows) {
      const extra = await pullRow();
      if (extra !== null) {
        truncated = true;
        await closeIterator();
      }
    }

    // 2. Stream XML: buffer a limited chunk, compress it, yield, repeat.
    let xmlBuffer = '';
    let flushCount = 0;
    const flushBuffer = (): void => {
      if (!xmlBuffer) return;
      worksheetEntry.push(strToU8(xmlBuffer), false);
      xmlBuffer = '';
      flushCount += 1;
    };
    const writeChunk = (xml: string): void => {
      if (!xml) return;
      xmlBuffer += xml;
      if (xmlBuffer.length >= XML_FLUSH_THRESHOLD) flushBuffer();
    };
    const emitProgress = (force: boolean): void => {
      if (!onProgress) return;
      if (force) {
        if (lastProgress === rowsWritten) return;
      } else if (rowsWritten === 0 || rowsWritten % PROGRESS_ROW_STEP !== 0 || lastProgress === rowsWritten) {
        return;
      }
      lastProgress = rowsWritten;
      onProgress(rowsWritten);
    };
    const appendDataRow = (row: unknown[], rowNumber: number): void => {
      let xml = '<row r="' + rowNumber + '">';
      const limit = Math.min(columnCount, row.length);
      for (let c = 0; c < limit; c++) {
        const cell = buildDataCell(letters[c] + rowNumber, row[c]);
        if (!cell) continue;
        xml += cell;
        if (xmlBuffer.length + xml.length >= XML_FLUSH_THRESHOLD) {
          xmlBuffer += xml;
          xml = '';
          flushBuffer();
        }
      }
      xml += '</row>';
      writeChunk(xml);
    };
    const emitDataRow = async (row: unknown[]): Promise<void> => {
      const rowNumber = rowsWritten + 2;
      const flushBefore = flushCount;
      appendDataRow(row, rowNumber);
      rowsWritten += 1;
      emitProgress(false);
      if (flushCount !== flushBefore) await yieldToMainThread();
    };

    // 3. Header metadata: cols (from sample widths), frozen first row, header row.
    const widths = computeColumnWidths(columnNames, sampleRows, columnCount);
    const headFlushBefore = flushCount;
    writeChunk(buildSheetHeadXml(columnCount, widths));
    let headerXml = '<row r="1" ht="30" customHeight="1">';
    for (let c = 0; c < columnCount; c++) {
      const cell =
        '<c r="' + letters[c] + '1" s="' + STYLE_HEADER + '" t="inlineStr">' + inlineTextNode(columnNames[c] ?? '') + '</c>';
      headerXml += cell;
      if (xmlBuffer.length + headerXml.length >= XML_FLUSH_THRESHOLD) {
        xmlBuffer += headerXml;
        headerXml = '';
        flushBuffer();
      }
    }
    headerXml += '</row>';
    writeChunk(headerXml);
    if (flushCount !== headFlushBefore) await yieldToMainThread();

    // 4. Emit the buffered sample rows, then keep streaming lazily.
    const bufferedRows = sampleRows;
    for (let i = 0; i < bufferedRows.length; i++) {
      await emitDataRow(bufferedRows[i]);
    }
    bufferedRows.length = 0;

    while (!exhausted && !iteratorClosed && rowsWritten < maxRows) {
      const row = await pullRow();
      if (row === null) break;
      await emitDataRow(row);
    }
    if (!exhausted && !iteratorClosed && rowsWritten >= maxRows) {
      const extra = await pullRow();
      if (extra !== null) {
        truncated = true;
        await closeIterator();
      }
    }

    // 5. Tail: auto filter spans the header plus all written rows, then finalize.
    flushBuffer();
    const lastRowNumber = rowsWritten + 1;
    const lastColumnLetter = letters[columnCount - 1];
    const tail =
      '</sheetData>' +
      '<autoFilter ref="A1:' + lastColumnLetter + lastRowNumber + '"/>' +
      PAGE_MARGINS_XML +
      '</worksheet>';
    worksheetEntry.push(strToU8(tail), true);
    archive.end();
    await zipDone;
    zipFinalized = true;
    emitProgress(true);

    const blob = new Blob(chunks, { type: XLSX_MIME_TYPE });
    return { blob, rowsWritten, truncated };
  } catch (error) {
    if (!zipFinalized) {
      try {
        zip?.terminate();
      } catch {
        // ignore cleanup errors
      }
    }
    throw error;
  } finally {
    if (iterator && !exhausted && !iteratorClosed) {
      iteratorClosed = true;
      try {
        await iterator.return?.();
      } catch {
        // ignore cleanup errors
      }
    }
  }
}

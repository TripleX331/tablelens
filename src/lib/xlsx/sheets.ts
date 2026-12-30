// XLSX workbook metadata reader — owned by xlsx agent.
// Reads only the small workbook/relationship parts of a ZIP archive, so listing
// sheets stays cheap even when the workbook contains very large worksheets.
import { strFromU8, unzipSync } from 'fflate';

export interface XlsxSheetInfo {
  name: string;
  index: number;
}

const XML_PREFIX = '(?:[A-Za-z_][\\w.-]*:)?';
const SHEETS_BLOCK_RE = new RegExp('<' + XML_PREFIX + 'sheets\\b(?:"[^"]*"|\'[^\']*\'|[^>"\'])*>([\\s\\S]*?)<\\/' + XML_PREFIX + 'sheets\\s*>', 'i');
const SHEET_TAG_RE = new RegExp('<' + XML_PREFIX + 'sheet\\b(?:"[^"]*"|\'[^\']*\'|[^>"\'])*\\/?>', 'gi');
const REL_TAG_RE = new RegExp('<' + XML_PREFIX + 'Relationship\\b(?:"[^"]*"|\'[^\']*\'|[^>"\'])*\\/?>', 'gi');
const OVERRIDE_TAG_RE = new RegExp('<' + XML_PREFIX + 'Override\\b(?:"[^"]*"|\'[^\']*\'|[^>"\'])*\\/?>', 'gi');
const OLE_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};

/** Decode the five predefined XML entities plus decimal / hex numeric references in one pass. */
function decodeXmlEntities(value: string): string {
  if (value.indexOf('&') === -1) return value;
  return value.replace(/&(#(?:[xX][0-9a-fA-F]+|\d+)|amp|lt|gt|quot|apos);/g, (match: string, token: string) => {
    if (token.charCodeAt(0) !== 35) {
      return NAMED_ENTITIES[token] ?? match;
    }
    const isHex = token.charAt(1) === 'x' || token.charAt(1) === 'X';
    const code = parseInt(isHex ? token.slice(2) : token.slice(1), isHex ? 16 : 10);
    if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return match;
    // XML 1.0 forbids most C0 controls, surrogates and the two non-characters.
    if (
      code === 0 ||
      (code >= 0x01 && code <= 0x08) ||
      code === 0x0b ||
      code === 0x0c ||
      (code >= 0x0e && code <= 0x1f) ||
      (code >= 0xd800 && code <= 0xdfff) ||
      code === 0xfffe ||
      code === 0xffff
    ) {
      return match;
    }
    try {
      return String.fromCodePoint(code);
    } catch {
      return match;
    }
  });
}

/** Read an attribute (exact name) from an XML start tag and decode its entities. */
function readAttribute(tag: string, name: string): string | null {
  const escaped = name.replace(/[.*+?^$\{\}()|[\]\\]/g, '\\$&');
  const re = new RegExp('(?:^|\\s)' + escaped + '\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\')');
  const match = re.exec(tag);
  if (!match) return null;
  return decodeXmlEntities(match[1] ?? match[2] ?? '');
}

/** Read a relationship id such as r:id (any namespace prefix, or a bare id attribute). */
function readRelationshipId(tag: string): string | null {
  const match = /(?:^|\s)(?:[A-Za-z_][\w.-]*:)?id\s*=\s*(?:"([^"]*)"|'([^']*)')/.exec(tag);
  if (!match) return null;
  return decodeXmlEntities(match[1] ?? match[2] ?? '');
}

function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/** Decode a small XML part (UTF-8 by default, UTF-16 when a BOM asks for it). */
function decodeXmlBytes(bytes: Uint8Array): string {
  if (bytes.length >= 2) {
    const b0 = bytes[0];
    const b1 = bytes[1];
    if ((b0 === 0xff && b1 === 0xfe) || (b0 === 0xfe && b1 === 0xff)) {
      if (typeof TextDecoder !== 'undefined') {
        const encoding = b0 === 0xff ? 'utf-16le' : 'utf-16be';
        try {
          return stripBom(new TextDecoder(encoding).decode(bytes.subarray(2)));
        } catch {
          // fall through to the UTF-8 decoder
        }
      }
    }
  }
  return stripBom(strFromU8(bytes));
}

function normalizeZipPath(rawName: string): string {
  const raw = rawName.replace(/\\/g, '/').replace(/^\/+/, '');
  const parts: string[] = [];
  for (const part of raw.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      parts.pop();
      continue;
    }
    parts.push(part);
  }
  return parts.join('/');
}

function assertZip(buffer: Uint8Array): void {
  if (!(buffer instanceof Uint8Array) || buffer.length === 0) {
    throw new Error('Could not read the XLSX file: it is empty or not a valid ZIP archive');
  }
  if (buffer.length >= 8 && OLE_MAGIC.every((byte, i) => buffer[i] === byte)) {
    throw new Error('Could not read the XLSX file: it is a legacy .xls or an encrypted Excel file. Re-save it as an unencrypted .xlsx in Excel and try again.');
  }
  const b0 = buffer[0];
  const b1 = buffer[1];
  const b2 = buffer[2];
  const b3 = buffer[3];
  const isZip =
    buffer.length >= 4 &&
    b0 === 0x50 &&
    b1 === 0x4b &&
    ((b2 === 0x03 && b3 === 0x04) || (b2 === 0x05 && b3 === 0x06) || (b2 === 0x07 && b3 === 0x08));
  if (!isZip) {
    throw new Error('Could not read the XLSX file: not a valid ZIP archive');
  }
}

/**
 * Decompress only the central-directory entries accepted by the predicate.
 * fflate's unzipSync filter skips inflation for all other entries, so a huge
 * worksheet inside the archive is never decoded just to list sheet names.
 */
function extractEntries(buffer: Uint8Array, accept: (lowerPath: string) => boolean): Map<string, Uint8Array> {
  let raw: Record<string, Uint8Array>;
  try {
    raw = unzipSync(buffer, {
      filter: (file) => accept(normalizeZipPath(file.name).toLowerCase()),
    });
  } catch (cause) {
    throw new Error('Could not read the XLSX file: the ZIP archive is corrupt or uses an unsupported compression method', { cause });
  }
  const files = new Map<string, Uint8Array>();
  for (const [name, data] of Object.entries(raw)) {
    const key = normalizeZipPath(name).toLowerCase();
    if (key && !files.has(key)) files.set(key, data);
  }
  return files;
}

/** Metadata parts that are small enough to read eagerly: workbook, its rels, root rels, content types. */
function isMetadataEntry(lowerPath: string): boolean {
  if (!lowerPath) return false;
  if (lowerPath === '_rels/.rels' || lowerPath === '[content_types].xml') return true;
  if (lowerPath === 'xl/workbook.xml' || lowerPath === 'xl/_rels/workbook.xml.rels') return true;
  if (/(^|\/)workbook\.xml$/.test(lowerPath)) return true;
  if (/(^|\/)_rels\/workbook\.xml\.rels$/.test(lowerPath)) return true;
  return false;
}

function workbookRelsPath(workbookPath: string): string {
  const slash = workbookPath.lastIndexOf('/');
  const dir = slash >= 0 ? workbookPath.slice(0, slash + 1) : '';
  const base = slash >= 0 ? workbookPath.slice(slash + 1) : workbookPath;
  return dir + '_rels/' + base + '.rels';
}

function findOfficeDocumentTarget(xml: string): string | null {
  for (const tag of xml.match(REL_TAG_RE) ?? []) {
    const type = readAttribute(tag, 'Type') ?? '';
    if (!/\/officeDocument$/i.test(type)) continue;
    const target = readAttribute(tag, 'Target');
    if (!target) continue;
    const normalized = normalizeZipPath(target);
    if (normalized) return normalized;
  }
  return null;
}

function findWorkbookPathFromContentTypes(bytes: Uint8Array | undefined): string | null {
  if (!bytes) return null;
  const xml = decodeXmlBytes(bytes);
  let fallback: string | null = null;
  for (const tag of xml.match(OVERRIDE_TAG_RE) ?? []) {
    const part = readAttribute(tag, 'PartName');
    const contentType = (readAttribute(tag, 'ContentType') ?? '').toLowerCase();
    if (!part) continue;
    const normalized = normalizeZipPath(part);
    if (!normalized) continue;
    if (
      /spreadsheetml\.(sheet|template)\.main\+xml$/.test(contentType) ||
      /ms-excel\.(sheet|template)\.macroenabled\.main\+xml$/.test(contentType)
    ) {
      return normalized;
    }
    if (!fallback && /(^|\/)workbook\.xml$/i.test(normalized)) fallback = normalized;
  }
  return fallback;
}

function isSheetRelationshipType(type: string): boolean {
  const lower = type.toLowerCase();
  return (
    lower.endsWith('/worksheet') ||
    lower.endsWith('/chartsheet') ||
    lower.endsWith('/dialogsheet') ||
    lower.endsWith('/macrosheet') ||
    lower.endsWith('/xlmacrosheet')
  );
}

/**
 * List the sheets of an .xlsx workbook in workbook (tab) order.
 * Only reads xl/workbook.xml, its relationships and the tiny routing parts.
 * Throws a Chinese-message Error for non-ZIP input, legacy/encrypted files,
 * missing workbook parts or workbooks without any sheet.
 */
export async function listXlsxSheets(buffer: Uint8Array): Promise<XlsxSheetInfo[]> {
  assertZip(buffer);

  const files = extractEntries(buffer, isMetadataEntry);

  // 1. Locate the workbook part: root rels target, then the conventional path,
  //    then any workbook.xml entry, then [Content_Types].xml as a last resort.
  let workbookPath: string | null = null;
  const rootRels = files.get('_rels/.rels');
  if (rootRels) {
    const target = findOfficeDocumentTarget(decodeXmlBytes(rootRels));
    if (target) workbookPath = target.toLowerCase();
  }
  if (!workbookPath) {
    if (files.has('xl/workbook.xml')) {
      workbookPath = 'xl/workbook.xml';
    } else {
      const candidate = Array.from(files.keys()).find((key) => /(^|\/)workbook\.xml$/.test(key));
      workbookPath = candidate ?? findWorkbookPathFromContentTypes(files.get('[content_types].xml'))?.toLowerCase() ?? null;
    }
  }

  // 2. Fetch workbook and its rels if the eager pass missed them (custom part names).
  if (workbookPath) {
    const relsPath = workbookRelsPath(workbookPath);
    const missing = new Set<string>();
    if (!files.has(workbookPath)) missing.add(workbookPath);
    if (!files.has(relsPath)) missing.add(relsPath);
    if (missing.size > 0) {
      const extra = extractEntries(buffer, (lower) => missing.has(lower));
      for (const [key, value] of extra) {
        if (!files.has(key)) files.set(key, value);
      }
    }
  }

  let workbookKey: string | null = workbookPath && files.has(workbookPath) ? workbookPath : null;
  if (!workbookKey) {
    if (files.has('xl/workbook.xml')) {
      workbookKey = 'xl/workbook.xml';
    } else {
      const candidate = Array.from(files.keys()).find((key) => /(^|\/)workbook\.xml$/.test(key));
      if (candidate) workbookKey = candidate;
    }
  }
  const workbookBytes = workbookKey ? files.get(workbookKey) : undefined;
  if (!workbookKey || !workbookBytes) {
    throw new Error('Invalid XLSX file: workbook.xml not found (missing xl/workbook.xml)');
  }

  // 3. Parse workbook relationships (used to ignore bogus entries that do not
  //    point at a sheet part; tolerated when missing in hand-made archives).
  const relationships = new Map<string, { type: string; target: string }>();
  const relsBytes = files.get(workbookRelsPath(workbookKey)) ?? files.get('xl/_rels/workbook.xml.rels');
  if (relsBytes) {
    const relsXml = decodeXmlBytes(relsBytes);
    for (const tag of relsXml.match(REL_TAG_RE) ?? []) {
      const id = readAttribute(tag, 'Id');
      if (!id) continue;
      relationships.set(id, {
        type: readAttribute(tag, 'Type') ?? '',
        target: readAttribute(tag, 'Target') ?? '',
      });
    }
  }

  // 4. Parse <sheets><sheet name="..." r:id="..."/></sheets> in workbook order.
  const workbookXml = decodeXmlBytes(workbookBytes);
  const blockMatch = SHEETS_BLOCK_RE.exec(workbookXml);
  if (!blockMatch) {
    throw new Error('Invalid XLSX file: no sheet list (<sheets>) found in workbook.xml');
  }
  const sheets: XlsxSheetInfo[] = [];
  for (const tag of blockMatch[1].match(SHEET_TAG_RE) ?? []) {
    const name = readAttribute(tag, 'name');
    if (name == null || name === '') continue;
    const relationshipId = readRelationshipId(tag);
    if (relationshipId && relationships.size > 0) {
      const relationship = relationships.get(relationshipId);
      if (relationship && relationship.type && !isSheetRelationshipType(relationship.type)) continue;
    }
    sheets.push({ name, index: sheets.length });
  }
  if (sheets.length === 0) {
    throw new Error('No worksheets found in the XLSX file');
  }
  return sheets;
}

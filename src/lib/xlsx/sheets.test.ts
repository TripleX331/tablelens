import { describe, expect, it } from 'vitest';
import { Zip, ZipDeflate, ZipPassThrough, strToU8, zipSync } from 'fflate';
import { listXlsxSheets } from './sheets';
import { writeXlsx } from './writer';

type EntryMap = Record<string, string | Uint8Array>;

const REL_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const MAIN_NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL_ID_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const WORKSHEET_REL_TYPE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet';
const STYLES_REL_TYPE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles';
const XML_DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';

function zipOf(entries: EntryMap): Uint8Array {
  const payload: Record<string, Uint8Array> = {};
  for (const [name, content] of Object.entries(entries)) {
    payload[name] = typeof content === 'string' ? strToU8(content) : content;
  }
  return zipSync(payload);
}

function workbookXml(sheetTags: string): string {
  return (
    XML_DECL +
    '<workbook xmlns="' + MAIN_NS + '" xmlns:r="' + REL_ID_NS + '"><sheets>' +
    sheetTags +
    '</sheets></workbook>'
  );
}

function relsXml(rels: Array<{ id: string; type: string; target: string }>): string {
  let out = XML_DECL + '<Relationships xmlns="' + REL_NS + '">';
  for (const rel of rels) {
    out += '<Relationship Id="' + rel.id + '" Type="' + rel.type + '" Target="' + rel.target + '"/>';
  }
  return out + '</Relationships>';
}

function sheetRels(count: number): Array<{ id: string; type: string; target: string }> {
  const out: Array<{ id: string; type: string; target: string }> = [];
  for (let i = 1; i <= count; i++) {
    out.push({ id: 'rId' + i, type: WORKSHEET_REL_TYPE, target: 'worksheets/sheet' + i + '.xml' });
  }
  return out;
}

function rootRelsXml(target: string): string {
  return relsXml([
    {
      id: 'rId1',
      type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument',
      target,
    },
  ]);
}

const DEFAULT_CONTENT_TYPES =
  XML_DECL +
  '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
  '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
  '<Default Extension="xml" ContentType="application/xml"/>' +
  '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
  '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
  '</Types>';

interface PackageOverrides {
  workbook?: string | Uint8Array | null;
  rels?: string | null;
  workbookPath?: string;
  relsPath?: string;
  rootRelsTarget?: string | null;
  extra?: EntryMap;
}

function packageWith(overrides: PackageOverrides = {}): Uint8Array {
  const workbookPath = overrides.workbookPath ?? 'xl/workbook.xml';
  const relsPath = overrides.relsPath ?? 'xl/_rels/workbook.xml.rels';
  const entries: EntryMap = {};
  entries['[Content_Types].xml'] = DEFAULT_CONTENT_TYPES;
  const rootTarget = overrides.rootRelsTarget === undefined ? workbookPath : overrides.rootRelsTarget;
  if (rootTarget !== null) entries['_rels/.rels'] = rootRelsXml(rootTarget);
  const workbook = overrides.workbook === undefined
    ? workbookXml('<sheet name="Sheet1" sheetId="1" r:id="rId1"/>')
    : overrides.workbook;
  if (workbook !== null) entries[workbookPath] = workbook;
  const rels = overrides.rels === undefined ? relsXml(sheetRels(1)) : overrides.rels;
  if (rels !== null) entries[relsPath] = rels;
  if (overrides.extra) {
    for (const [name, content] of Object.entries(overrides.extra)) entries[name] = content;
  }
  return zipOf(entries);
}

function utf16leWithBom(text: string): Uint8Array {
  const out = new Uint8Array(2 + text.length * 2);
  out[0] = 0xff;
  out[1] = 0xfe;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    out[2 + i * 2] = code & 0xff;
    out[3 + i * 2] = code >> 8;
  }
  return out;
}

async function zipWithUnsupportedWorksheet(): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let resolveDone: () => void = () => {};
  let rejectDone: (reason?: unknown) => void = () => {};
  const done = new Promise<void>((resolve, reject) => {
    resolveDone = resolve;
    rejectDone = reject;
  });
  const zip = new Zip((error, data, final) => {
    if (error) {
      rejectDone(error);
      return;
    }
    if (data && data.length > 0) chunks.push(data);
    if (final) resolveDone();
  });
  const addText = (name: string, text: string) => {
    const entry = new ZipDeflate(name, { level: 6 });
    zip.add(entry);
    entry.push(strToU8(text), true);
  };
  addText('xl/workbook.xml', workbookXml('<sheet name="跳过巨大表" sheetId="1" r:id="rId1"/>'));
  addText('xl/_rels/workbook.xml.rels', relsXml(sheetRels(1)));
  // An entry with an unsupported compression method: unzipSync throws if it ever
  // tries to extract it, so success proves listXlsxSheets only reads metadata parts.
  const broken = new ZipPassThrough('xl/worksheets/sheet1.xml');
  (broken as unknown as { compression: number }).compression = 99;
  zip.add(broken);
  broken.push(strToU8('this worksheet payload must never be inflated'), true);
  zip.end();
  await done;
  let total = 0;
  for (const chunk of chunks) total += chunk.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

describe('listXlsxSheets', () => {
  it('lists sheets in workbook order, decoding Chinese, spaces, quotes and entities', async () => {
    const sheetTags = [
      '<sheet name="销售 数据" sheetId="1" r:id="rId1"/>',
      '<sheet name="Orders &amp; Returns" sheetId="2" r:id="rId2"/>',
      '<sheet name="Quote &quot;Q1&quot; &apos;ok&apos;" sheetId="3" r:id="rId3"/>',
      '<sheet name="A &lt; B &gt; C" sheetId="4" r:id="rId4"/>',
      '<sheet name="&#x1F600; &#20013;&#25991; &amp; &lt;tag&gt; &quot;q&quot; &apos;s&apos;" sheetId="5" r:id="rId5"/>',
      '<sheet name="A &amp;lt; B" sheetId="6" r:id="rId6"/>',
    ].join('');
    const bytes = packageWith({
      workbook: workbookXml(sheetTags),
      rels: relsXml(sheetRels(6)),
      extra: {
        // Large worksheet payloads are never touched while listing sheets.
        'xl/worksheets/sheet1.xml': '<worksheet>' + 'x'.repeat(50_000) + '</worksheet>',
      },
    });
    const sheets = await listXlsxSheets(bytes);
    expect(sheets).toEqual([
      { name: '销售 数据', index: 0 },
      { name: 'Orders & Returns', index: 1 },
      { name: 'Quote "Q1" \'ok\'', index: 2 },
      { name: 'A < B > C', index: 3 },
      { name: '😀 中文 & <tag> "q" \'s\'', index: 4 },
      { name: 'A &lt; B', index: 5 },
    ]);
    expect(sheets.map((sheet) => sheet.index)).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it('handles attribute order, single quotes, loose whitespace, raw > in values and self-closing tags', async () => {
    const sheetTags = [
      "<sheet r:id='rId1' sheetId='1' name='单引号 名称'/>",
      '<sheet  sheetId="2"  name = "空格 = 等号"  r:id = "rId2" />',
      '<sheet name="A > B &amp; &quot;C&quot;" sheetId="3" r:id="rId3" />',
    ].join('');
    const sheets = await listXlsxSheets(
      packageWith({ workbook: workbookXml(sheetTags), rels: relsXml(sheetRels(3)) }),
    );
    expect(sheets).toEqual([
      { name: '单引号 名称', index: 0 },
      { name: '空格 = 等号', index: 1 },
      { name: 'A > B & "C"', index: 2 },
    ]);
  });

  it('skips workbook entries whose relationship is not a sheet and tolerates missing rels', async () => {
    const sheetTags = [
      '<sheet name="真实表" sheetId="1" r:id="rId1"/>',
      '<sheet name="样式误引用" sheetId="2" r:id="rId2"/>',
    ].join('');
    const rels = relsXml([
      { id: 'rId1', type: WORKSHEET_REL_TYPE, target: 'worksheets/sheet1.xml' },
      { id: 'rId2', type: STYLES_REL_TYPE, target: 'styles.xml' },
    ]);
    const withRels = await listXlsxSheets(packageWith({ workbook: workbookXml(sheetTags), rels }));
    expect(withRels).toEqual([{ name: '真实表', index: 0 }]);

    // No .rels part at all: names still come from workbook.xml in order.
    const withoutRels = await listXlsxSheets(packageWith({ workbook: workbookXml(sheetTags), rels: null }));
    expect(withoutRels).toEqual([
      { name: '真实表', index: 0 },
      { name: '样式误引用', index: 1 },
    ]);

    // Relationship id not present in rels: tolerate and keep the sheet.
    const partialRels = relsXml(sheetRels(1));
    const withPartial = await listXlsxSheets(packageWith({ workbook: workbookXml(sheetTags), rels: partialRels }));
    expect(withPartial.map((sheet) => sheet.name)).toEqual(['真实表', '样式误引用']);
  });

  it('supports namespace-prefixed workbook and sheet tags', async () => {
    const prefixed =
      XML_DECL +
      '<x:workbook xmlns:x="' + MAIN_NS + '" xmlns:r="' + REL_ID_NS + '">' +
      '<x:sheets><x:sheet name="带前缀" sheetId="1" r:id="rId1"/><x:sheet name="第二张" sheetId="2" r:id="rId2"/></x:sheets>' +
      '</x:workbook>';
    const sheets = await listXlsxSheets(packageWith({ workbook: prefixed, rels: relsXml(sheetRels(2)) }));
    expect(sheets).toEqual([
      { name: '带前缀', index: 0 },
      { name: '第二张', index: 1 },
    ]);
  });

  it('decodes a UTF-16LE workbook part with a BOM', async () => {
    const xml = workbookXml('<sheet name="UTF16 中文" sheetId="1" r:id="rId1"/><sheet name="第二张" sheetId="2" r:id="rId2"/>');
    const sheets = await listXlsxSheets(
      packageWith({ workbook: utf16leWithBom(xml), rels: relsXml(sheetRels(2)) }),
    );
    expect(sheets).toEqual([
      { name: 'UTF16 中文', index: 0 },
      { name: '第二张', index: 1 },
    ]);
  });

  it('finds a workbook at a custom path via _rels/.rels and via [Content_Types].xml', async () => {
    const rels = relsXml(sheetRels(1));
    const viaRootRels = packageWith({
      workbookPath: 'xl/custom-book.xml',
      relsPath: 'xl/_rels/custom-book.xml.rels',
      workbook: workbookXml('<sheet name="根关系定位" sheetId="1" r:id="rId1"/>'),
      rels,
    });
    expect(await listXlsxSheets(viaRootRels)).toEqual([{ name: '根关系定位', index: 0 }]);

    const contentTypesWithOverride =
      XML_DECL +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/book2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      '</Types>';
    const viaContentTypes = packageWith({
      workbookPath: 'xl/book2.xml',
      relsPath: 'xl/_rels/book2.xml.rels',
      rootRelsTarget: null,
      workbook: workbookXml('<sheet name="内容类型定位" sheetId="1" r:id="rId1"/>'),
      rels,
      extra: { '[Content_Types].xml': contentTypesWithOverride },
    });
    expect(await listXlsxSheets(viaContentTypes)).toEqual([{ name: '内容类型定位', index: 0 }]);
  });

  it('only inflates metadata parts and never touches a huge/unsupported worksheet entry', async () => {
    const bytes = await zipWithUnsupportedWorksheet();
    const sheets = await listXlsxSheets(bytes);
    expect(sheets).toEqual([{ name: '跳过巨大表', index: 0 }]);
  });

  it('round-trips a sheet name written by writeXlsx, including Chinese, quotes and markup chars', async () => {
    const sheetName = '销售 "A&B" <2025> O\'Brien';
    const result = await writeXlsx({
      sheetName,
      columns: [{ name: '列A' }],
      stream: (async function* () {
        yield [1];
        yield [2];
      })(),
    });
    const bytes = new Uint8Array(await result.blob.arrayBuffer());
    expect(await listXlsxSheets(bytes)).toEqual([{ name: sheetName, index: 0 }]);

    const sanitized = await writeXlsx({
      sheetName: '销售/数据[2025]:*?\\',
      columns: [{ name: '列A' }],
      stream: (async function* () {})(),
    });
    expect(await listXlsxSheets(new Uint8Array(await sanitized.blob.arrayBuffer()))).toEqual([
      { name: '销售数据2025', index: 0 },
    ]);
  });

  it('throws clear errors for non-ZIP, empty, legacy/encrypted and corrupt input', async () => {
    const capture = async (input: Uint8Array): Promise<Error> => {
      try {
        await listXlsxSheets(input);
      } catch (error) {
        return error as Error;
      }
      throw new Error('expected listXlsxSheets to reject');
    };
    const assertClearError = (error: Error, pattern: RegExp) => {
      expect(error).toBeInstanceOf(Error);
      expect(error.message).toMatch(pattern);
      expect(error.message).toContain('XLSX');
    };

    assertClearError(await capture(strToU8('definitely not a zip file')), /Could not read the XLSX file/);
    assertClearError(await capture(new Uint8Array(0)), /XLSX/);

    const emptyZip = zipSync({});
    assertClearError(await capture(emptyZip), /workbook\.xml|XLSX/);

    const ole = new Uint8Array(64);
    ole.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
    assertClearError(await capture(ole), /legacy \.xls/);

    const good = packageWith();
    const truncated = good.slice(0, Math.floor(good.length / 2));
    assertClearError(await capture(truncated), /ZIP/);
  });

  it('throws clear errors for a missing workbook, missing sheets and unnamed sheets', async () => {
    const capture = async (input: Uint8Array): Promise<Error> => {
      try {
        await listXlsxSheets(input);
      } catch (error) {
        return error as Error;
      }
      throw new Error('expected listXlsxSheets to reject');
    };

    const missing = await capture(packageWith({ workbook: null }));
    expect(missing.message).toMatch(/workbook\.xml not found/);

    const emptySheets = await capture(packageWith({ workbook: workbookXml('') }));
    expect(emptySheets.message).toMatch(/No worksheets found/);

    const selfClosingSheets = await capture(
      packageWith({
        workbook: XML_DECL + '<workbook xmlns="' + MAIN_NS + '"><sheets/></workbook>',
      }),
    );
    expect(selfClosingSheets.message).toMatch(/sheet list|No worksheets/);

    const noSheetsBlock = await capture(packageWith({ workbook: XML_DECL + '<workbook><foo/></workbook>' }));
    expect(noSheetsBlock.message).toMatch(/sheet list/);

    const unnamed = await capture(
      packageWith({ workbook: workbookXml('<sheet sheetId="1" r:id="rId1"/>') }),
    );
    expect(unnamed.message).toMatch(/No worksheets found/);
  });
});

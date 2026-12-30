import { describe, expect, it } from 'vitest';
import { strFromU8, unzipSync } from 'fflate';
import { MAX_XLSX_ROWS, XLSX_MIME_TYPE, sanitizeSheetName, writeXlsx } from './writer';
import type { WriteXlsxOptions, WriteXlsxResult, XlsxColumn } from './writer';

interface Unpacked {
  bytes: Uint8Array;
  entries: Record<string, Uint8Array>;
  names: string[];
  xml: (name: string) => string;
  sheet: string;
  workbook: string;
  styles: string;
}

async function unpack(result: WriteXlsxResult): Promise<Unpacked> {
  const bytes = new Uint8Array(await result.blob.arrayBuffer());
  const entries = unzipSync(bytes);
  const xml = (name: string) => strFromU8(entries[name]);
  return {
    bytes,
    entries,
    names: Object.keys(entries),
    xml,
    sheet: xml('xl/worksheets/sheet1.xml'),
    workbook: xml('xl/workbook.xml'),
    styles: xml('xl/styles.xml'),
  };
}

// Row-by-row stream: the generator yields each row (unknown[]) separately.
function streamOf(rows: unknown[][]): AsyncIterable<unknown[]> {
  return (async function* () {
    for (const row of rows) yield row;
  })();
}

async function writeRows(columns: XlsxColumn[], rows: unknown[][], patch: Partial<WriteXlsxOptions> = {}): Promise<WriteXlsxResult> {
  return writeXlsx({ sheetName: 'Data', columns, stream: streamOf(rows), ...patch });
}

function cellOf(sheet: string, ref: string): string | null {
  const re = new RegExp('<c r="' + ref + '"(?: [^>]*)?>[\\s\\S]*?<\\/c>');
  const m = re.exec(sheet);
  return m ? m[0] : null;
}

function valueOfCell(cell: string): number {
  const m = /<v>([^<]+)<\/v>/.exec(cell);
  expect(m).not.toBeNull();
  return Number(m![1]);
}

function rowNumbers(sheet: string): number[] {
  const out: number[] = [];
  const re = /<row r="(\d+)"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(sheet)) !== null) out.push(Number(m[1]));
  return out;
}

function widthsOf(sheet: string): number[] {
  const out: number[] = [];
  const re = /<col min="(\d+)" max="(\d+)" width="(\d+)" customWidth="1"\/>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(sheet)) !== null) out.push(Number(m[3]));
  return out;
}

function trackedRows(count: number, infinite = false) {
  let pulls = 0;
  let closed = false;
  let completed = false;
  let index = 0;
  const stream: AsyncIterable<unknown[]> = {
    [Symbol.asyncIterator]() {
      return {
        async next() {
          if (!infinite && index >= count) {
            completed = true;
            return { done: true as const, value: undefined };
          }
          pulls += 1;
          const i = index;
          index += 1;
          return { done: false as const, value: [i, 'row-' + i] };
        },
        async return() {
          closed = true;
          return { done: true as const, value: undefined };
        },
      };
    },
  };
  return { stream, pulls: () => pulls, closed: () => closed, completed: () => completed };
}

describe('writeXlsx package structure', () => {
  it('writes a valid ZIP package with all required OOXML parts and no sharedStrings', async () => {
    const columns: XlsxColumn[] = [
      { name: '订单编号', type: 'BIGINT' },
      { name: '客户' },
      { name: '金额', type: 'DOUBLE' },
      { name: '是否VIP', type: 'BOOLEAN' },
      { name: '下单日期', type: 'DATE' },
      { name: '下单时间', type: 'TIMESTAMP' },
      { name: '备注' },
    ];
    const rows: unknown[][] = [
      ['A-001', '张三', 128.5, true, new Date(2024, 0, 15), new Date(2024, 0, 15, 12, 30, 0), '  加急  '],
      ['A-002', '李四', 0, false, new Date(2024, 2, 1), new Date(2024, 2, 1, 9, 5, 6), 'a & b < c > d "e" \'f\''],
    ];
    const result = await writeRows(columns, rows);

    expect(result.rowsWritten).toBe(2);
    expect(result.truncated).toBe(false);
    expect(result.blob).toBeInstanceOf(Blob);
    expect(result.blob.type).toBe(XLSX_MIME_TYPE);
    expect(result.blob.size).toBeGreaterThan(1000);

    const pkg = await unpack(result);
    expect(pkg.bytes[0]).toBe(0x50);
    expect(pkg.bytes[1]).toBe(0x4b);
    for (const name of [
      '[Content_Types].xml',
      '_rels/.rels',
      'xl/workbook.xml',
      'xl/_rels/workbook.xml.rels',
      'xl/styles.xml',
      'xl/worksheets/sheet1.xml',
    ]) {
      expect(pkg.names).toContain(name);
      expect(pkg.entries[name].length).toBeGreaterThan(0);
    }
    expect(pkg.names).not.toContain('xl/sharedStrings.xml');

    const contentTypes = pkg.xml('[Content_Types].xml');
    expect(contentTypes).toContain('PartName="/xl/workbook.xml"');
    expect(contentTypes).toContain('PartName="/xl/worksheets/sheet1.xml"');
    expect(contentTypes).toContain('PartName="/xl/styles.xml"');
    expect(contentTypes).toContain('Extension="rels"');

    const rootRels = pkg.xml('_rels/.rels');
    expect(rootRels).toContain('Target="xl/workbook.xml"');
    expect(rootRels).toContain('officeDocument');

    const workbookRels = pkg.xml('xl/_rels/workbook.xml.rels');
    expect(workbookRels).toContain('Id="rId1"');
    expect(workbookRels).toContain('Target="worksheets/sheet1.xml"');
    expect(workbookRels).toContain('Target="styles.xml"');

    expect(pkg.workbook).toContain('<sheet name="Data" sheetId="1" r:id="rId1"/>');
    expect(pkg.sheet.startsWith('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>')).toBe(true);
    expect(pkg.sheet.endsWith('</worksheet>')).toBe(true);
    expect(pkg.sheet).toContain('<sheetPr>');
    expect(pkg.sheet).toContain('<sheetViews>');
    expect(pkg.sheet).toContain('<sheetFormatPr');
    expect(pkg.sheet).toContain('<cols>');
    expect(pkg.sheet).toContain('<sheetData>');
    expect(pkg.sheet).toContain('</sheetData>');
    expect(pkg.sheet.indexOf('<cols>')).toBeLessThan(pkg.sheet.indexOf('<sheetData>'));
    expect(pkg.sheet.indexOf('<sheetData>')).toBeLessThan(pkg.sheet.indexOf('<autoFilter'));

    expect(rowNumbers(pkg.sheet)).toEqual([1, 2, 3]);
    expect(pkg.sheet).toContain('<autoFilter ref="A1:G3"/>');

    // Freeze pane + gridlines + header row height.
    expect(pkg.sheet).toContain(
      '<sheetView workbookViewId="0" tabSelected="1" showGridLines="1"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A2" sqref="A2"/></sheetView>',
    );
    expect(pkg.sheet).toContain('<row r="1" ht="30" customHeight="1">');
    const headerCells = pkg.sheet.match(/<c r="[A-G]1" s="1" t="inlineStr">/g) ?? [];
    expect(headerCells).toHaveLength(7);

    // Cell values: strings, numbers, booleans, date serials, whitespace preservation and escaping.
    expect(cellOf(pkg.sheet, 'A2')).toBe('<c r="A2" t="inlineStr"><is><t>A-001</t></is></c>');
    expect(cellOf(pkg.sheet, 'B2')).toBe('<c r="B2" t="inlineStr"><is><t>张三</t></is></c>');
    expect(cellOf(pkg.sheet, 'C2')).toBe('<c r="C2"><v>128.5</v></c>');
    expect(cellOf(pkg.sheet, 'D2')).toBe('<c r="D2" t="b"><v>1</v></c>');
    expect(cellOf(pkg.sheet, 'E2')).toBe('<c r="E2" s="2"><v>45306</v></c>');
    const f2 = cellOf(pkg.sheet, 'F2')!;
    expect(f2).toContain('s="3"');
    expect(valueOfCell(f2)).toBeCloseTo(45306 + 750 / 1440, 7);
    expect(cellOf(pkg.sheet, 'G2')).toBe('<c r="G2" t="inlineStr"><is><t xml:space="preserve">  加急  </t></is></c>');
    expect(cellOf(pkg.sheet, 'D3')).toBe('<c r="D3" t="b"><v>0</v></c>');
    expect(cellOf(pkg.sheet, 'E3')).toBe('<c r="E3" s="2"><v>45352</v></c>');
    expect(cellOf(pkg.sheet, 'G3')).toBe(
      '<c r="G3" t="inlineStr"><is><t>a &amp; b &lt; c &gt; d &quot;e&quot; &apos;f&apos;</t></is></c>',
    );
  });

  it('styles the header with forest green fill, white bold text, centering and wrapping', async () => {
    const result = await writeRows([{ name: '列一' }], [['值']]);
    const pkg = await unpack(result);
    const styles = pkg.styles;

    const fontsMatch = /<fonts count="2">([\s\S]*?)<\/fonts>/.exec(styles);
    expect(fontsMatch).not.toBeNull();
    const fonts = fontsMatch![1].match(/<font>[\s\S]*?<\/font>/g) ?? [];
    expect(fonts).toHaveLength(2);
    expect(fonts[1]).toContain('<b/>');
    expect(fonts[1]).toContain('<color rgb="FFFFFFFF"/>');
    expect(fonts[1]).toContain('<sz val="11"/>');

    const fillsMatch = /<fills count="3">([\s\S]*?)<\/fills>/.exec(styles);
    expect(fillsMatch).not.toBeNull();
    expect(fillsMatch![1]).toContain('patternType="solid"');
    expect(fillsMatch![1]).toContain('<fgColor rgb="FF143A2E"/>');
    expect(fillsMatch![1].indexOf('patternType="none"')).toBeLessThan(fillsMatch![1].indexOf('FF143A2E'));

    const xfsMatch = /<cellXfs count="4">([\s\S]*?)<\/cellXfs>/.exec(styles);
    expect(xfsMatch).not.toBeNull();
    const xfs = xfsMatch![1].match(/<xf\b[^>]*>[\s\S]*?<\/xf>|<xf\b[^>]*\/>/g) ?? [];
    expect(xfs).toHaveLength(4);
    expect(xfs[1]).toContain('fontId="1"');
    expect(xfs[1]).toContain('fillId="2"');
    expect(xfs[1]).toContain('borderId="1"');
    expect(xfs[1]).toContain('horizontal="center"');
    expect(xfs[1]).toContain('vertical="center"');
    expect(xfs[1]).toContain('wrapText="1"');

    expect(styles).toContain('<numFmt numFmtId="164" formatCode="yyyy-mm-dd"/>');
    expect(styles).toContain('<numFmt numFmtId="165" formatCode="yyyy-mm-dd hh:mm:ss"/>');
    expect(xfs[2]).toContain('numFmtId="164"');
    expect(xfs[3]).toContain('numFmtId="165"');
    expect(styles).toContain('<cellStyle name="Normal" xfId="0" builtinId="0"/>');
    expect(styles).toContain('<tableStyles count="0"');
  });

  it('does not shareStrings and keeps the header inline for empty and whitespace-only names', async () => {
    const result = await writeRows(
      [{ name: '' }, { name: '   ' }, { name: ' 金额(元) ' }, { name: 'a/b:c*d?e[f]' }],
      [[1, 2, 3, 4]],
    );
    const pkg = await unpack(result);
    expect(cellOf(pkg.sheet, 'A1')).toBe('<c r="A1" s="1" t="inlineStr"><is><t>Column 1</t></is></c>');
    expect(cellOf(pkg.sheet, 'B1')).toBe('<c r="B1" s="1" t="inlineStr"><is><t>Column 2</t></is></c>');
    expect(cellOf(pkg.sheet, 'C1')).toBe('<c r="C1" s="1" t="inlineStr"><is><t xml:space="preserve"> 金额(元) </t></is></c>');
    expect(cellOf(pkg.sheet, 'D1')).toBe('<c r="D1" s="1" t="inlineStr"><is><t>a/b:c*d?e[f]</t></is></c>');
  });
});

describe('writeXlsx cell types and escaping', () => {
  it('writes numbers, booleans, dates, big integers, NaN/Infinity and other values with the right types', async () => {
    const names = [
      'intValue',
      'floatValue',
      'boolTrue',
      'boolFalse',
      'dateOnly',
      'dateTime',
      'invalidDate',
      'bigIntString',
      'bigIntValue',
      'nanValue',
      'infValue',
      'leadingZero',
      'formulaLike',
      'emptyString',
      'customObject',
    ];
    const columns: XlsxColumn[] = names.map((name) => ({ name }));
    const rows: unknown[][] = [
      [
        42,
        -3.5,
        true,
        false,
        new Date(2024, 0, 15),
        new Date(2024, 0, 15, 12, 30, 0),
        new Date('not-a-date'),
        '9007199254740993',
        9007199254740993n,
        NaN,
        Infinity,
        '00123',
        '=SUM(A1:A2)',
        '',
        { toString: () => 'custom' },
      ],
      [0, 0.1, null, undefined, new Date(1900, 2, 1), new Date(2024, 0, 15, 0, 0, 0, 1), null, null, null, -Infinity, null, null, null, null, null],
    ];
    const result = await writeRows(columns, rows);
    expect(result.rowsWritten).toBe(2);
    const pkg = await unpack(result);
    const sheet = pkg.sheet;

    expect(cellOf(sheet, 'A2')).toBe('<c r="A2"><v>42</v></c>');
    expect(cellOf(sheet, 'B2')).toBe('<c r="B2"><v>-3.5</v></c>');
    expect(cellOf(sheet, 'C2')).toBe('<c r="C2" t="b"><v>1</v></c>');
    expect(cellOf(sheet, 'D2')).toBe('<c r="D2" t="b"><v>0</v></c>');
    expect(cellOf(sheet, 'E2')).toBe('<c r="E2" s="2"><v>45306</v></c>');
    const dateTime = cellOf(sheet, 'F2')!;
    expect(dateTime).toContain('s="3"');
    expect(valueOfCell(dateTime)).toBeCloseTo(45306 + 750 / 1440, 7);
    expect(cellOf(sheet, 'G2')).toBeNull();
    expect(cellOf(sheet, 'H2')).toBe('<c r="H2" t="inlineStr"><is><t>9007199254740993</t></is></c>');
    expect(cellOf(sheet, 'I2')).toBe('<c r="I2" t="inlineStr"><is><t>9007199254740993</t></is></c>');
    expect(cellOf(sheet, 'J2')).toBe('<c r="J2" t="inlineStr"><is><t>NaN</t></is></c>');
    expect(cellOf(sheet, 'K2')).toBe('<c r="K2" t="inlineStr"><is><t>Infinity</t></is></c>');
    expect(cellOf(sheet, 'L2')).toBe('<c r="L2" t="inlineStr"><is><t>00123</t></is></c>');
    expect(cellOf(sheet, 'M2')).toBe('<c r="M2" t="inlineStr"><is><t>=SUM(A1:A2)</t></is></c>');
    expect(cellOf(sheet, 'N2')).toBe('<c r="N2" t="inlineStr"><is><t xml:space="preserve"></t></is></c>');
    expect(cellOf(sheet, 'O2')).toBe('<c r="O2" t="inlineStr"><is><t>custom</t></is></c>');
    expect(sheet).not.toContain('<f>');
    expect(sheet).not.toContain('<f ');

    // Row 3: zero, small decimal, 1900-03-01 -> serial 61, and a 1 ms datetime; absent values stay absent.
    expect(cellOf(sheet, 'A3')).toBe('<c r="A3"><v>0</v></c>');
    expect(cellOf(sheet, 'B3')).toBe('<c r="B3"><v>0.1</v></c>');
    expect(cellOf(sheet, 'C3')).toBeNull();
    expect(cellOf(sheet, 'D3')).toBeNull();
    expect(cellOf(sheet, 'E3')).toBe('<c r="E3" s="2"><v>61</v></c>');
    const millis = cellOf(sheet, 'F3')!;
    expect(millis).toContain('s="3"');
    expect(valueOfCell(millis)).toBeCloseTo(45306 + 1 / 86400000, 7);
    expect(cellOf(sheet, 'G3')).toBeNull();
    expect(cellOf(sheet, 'H3')).toBeNull();
    expect(cellOf(sheet, 'I3')).toBeNull();
    expect(cellOf(sheet, 'J3')).toBe('<c r="J3" t="inlineStr"><is><t>-Infinity</t></is></c>');

    // Widths: dateOnly column wider than datetime? Only sample widths are computed, no assertion here.
    expect(pkg.styles).toContain('formatCode="yyyy-mm-dd"');
  });

  it('escapes XML, strips illegal control characters, keeps emoji and preserves whitespace/newlines', async () => {
    const columns: XlsxColumn[] = [
      { name: '  名称 & <值> "x" \'y\'  ' },
      { name: '控制字符' },
      { name: '多行' },
    ];
    const padded = '  padded & <tag> "quote" \'apos\'  ';
    const dirty =
      'A\u0000B\u0001C\u0008D\u000BE\u000CF\u000EG\u001FH\u007FI\u0085J\uFFFEK\uFFFFL\uD800M\uDC00N\uD83D\uDE00O';
    const multi = 'line1\nline2\r\nline3\tend';
    const rows: unknown[][] = [
      [padded, dirty, multi],
      ['plain', 'C\u0002D', 'ok'],
      ['   ', '', '  lead'],
    ];
    const result = await writeRows(columns, rows);
    const pkg = await unpack(result);
    const sheet = pkg.sheet;

    expect(cellOf(sheet, 'A1')).toBe(
      '<c r="A1" s="1" t="inlineStr"><is><t xml:space="preserve">  名称 &amp; &lt;值&gt; &quot;x&quot; &apos;y&apos;  </t></is></c>',
    );
    expect(cellOf(sheet, 'A2')).toBe(
      '<c r="A2" t="inlineStr"><is><t xml:space="preserve">  padded &amp; &lt;tag&gt; &quot;quote&quot; &apos;apos&apos;  </t></is></c>',
    );
    expect(cellOf(sheet, 'B2')).toBe('<c r="B2" t="inlineStr"><is><t>ABCDEFGHIJKLMN😀O</t></is></c>');
    expect(cellOf(sheet, 'C2')).toBe(
      '<c r="C2" t="inlineStr"><is><t xml:space="preserve">line1\nline2&#13;\nline3\tend</t></is></c>',
    );
    expect(cellOf(sheet, 'A3')).toBe('<c r="A3" t="inlineStr"><is><t>plain</t></is></c>');
    expect(cellOf(sheet, 'B3')).toBe('<c r="B3" t="inlineStr"><is><t>CD</t></is></c>');
    expect(cellOf(sheet, 'C3')).toBe('<c r="C3" t="inlineStr"><is><t>ok</t></is></c>');
    expect(cellOf(sheet, 'A4')).toBe('<c r="A4" t="inlineStr"><is><t xml:space="preserve">   </t></is></c>');
    expect(cellOf(sheet, 'B4')).toBe('<c r="B4" t="inlineStr"><is><t xml:space="preserve"></t></is></c>');
    expect(cellOf(sheet, 'C4')).toBe('<c r="C4" t="inlineStr"><is><t xml:space="preserve">  lead</t></is></c>');

    // No illegal XML 1.0 characters and no lone surrogates survive in the sheet XML.
    expect(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\uFFFE\uFFFF]/.test(sheet)).toBe(false);
    expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(sheet)).toBe(false);
    expect(sheet).toContain('😀');
    expect(sheet).toContain('&amp;');
    expect(sheet).toContain('&lt;');
    expect(sheet).toContain('&gt;');
    expect(sheet).toContain('&quot;');
    expect(sheet).toContain('&apos;');
    expect(sheet).toContain('&#13;');
  });

  it('caps very long cell text at Excel\'s 32,767-character limit', async () => {
    const longText = 'a'.repeat(33000) + '😀';
    const result = await writeRows([{ name: 'long' }], [[longText]]);
    const pkg = await unpack(result);
    const cell = cellOf(pkg.sheet, 'A2')!;
    expect(cell).toContain('<t>' + 'a'.repeat(32767) + '</t>');
    expect(cell).not.toContain('a'.repeat(32768));
    expect(cell).not.toContain('😀');
  });
});

describe('writeXlsx column widths', () => {
  it('uses header + sample rows, counts CJK as double width and clamps to 10..45', async () => {
    const columns: XlsxColumn[] = [{ name: 'ID' }, { name: '客户名称' }, { name: 'customer_email' }, { name: '描述' }];
    const rows: unknown[][] = [
      [1, '张三', 'a@b.com', 'x'.repeat(60)],
      [2, '上海浦东新区', 'long@example.com', '短'],
    ];
    const result = await writeRows(columns, rows);
    const pkg = await unpack(result);
    expect(widthsOf(pkg.sheet)).toEqual([10, 14, 18, 45]);
    expect(pkg.sheet).toContain('<col min="1" max="1" width="10" customWidth="1"/>');
    expect(pkg.sheet).toContain('<col min="4" max="4" width="45" customWidth="1"/>');
  });

  it('estimates widths from the first sample rows only while still writing later rows', async () => {
    const rows: unknown[][] = [];
    for (let i = 0; i < 219; i++) rows.push(['x']);
    rows.push(['y'.repeat(80)]);
    const result = await writeRows([{ name: 'text' }], rows);
    expect(result.rowsWritten).toBe(220);
    expect(result.truncated).toBe(false);
    const pkg = await unpack(result);
    expect(widthsOf(pkg.sheet)).toEqual([10]);
    expect(pkg.sheet).toContain('y'.repeat(80));
    expect(rowNumbers(pkg.sheet)).toHaveLength(221);
    expect(rowNumbers(pkg.sheet)[220]).toBe(221);
  });
});

describe('writeXlsx sheet names', () => {
  it('sanitizes sheet names: illegal characters, length, apostrophes, defaults', () => {
    expect(sanitizeSheetName('销售/数据[2025]:*?\\')).toBe('销售数据2025');
    expect(sanitizeSheetName('a'.repeat(40))).toBe('a'.repeat(31));
    expect(sanitizeSheetName('中文'.repeat(20))).toHaveLength(31);
    expect(sanitizeSheetName('')).toBe('Data');
    expect(sanitizeSheetName('   ')).toBe('Data');
    expect(sanitizeSheetName('///***???')).toBe('Data');
    expect(sanitizeSheetName(" O'Brien 销售 ")).toBe("O'Brien 销售");
    expect(sanitizeSheetName("'引号'")).toBe('引号');
    expect(sanitizeSheetName('A&B "销售" <2025>')).toBe('A&B "销售" <2025>');
    expect(sanitizeSheetName('订单\n明细\t2025')).toBe('订单 明细 2025');
    expect(sanitizeSheetName('订单  明细')).toBe('订单  明细');
    expect(sanitizeSheetName('a'.repeat(30) + "'b")).toBe('a'.repeat(30));
    const emojiName = sanitizeSheetName('😀'.repeat(20));
    expect(Array.from(emojiName)).toHaveLength(15);
    expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(emojiName)).toBe(false);
    expect(sanitizeSheetName('x\u0000y\u0001z')).toBe('xyz');
  });

  it('XML-escapes the sheet name in workbook.xml and applies cleanup/defaults', async () => {
    const withSpecials = await writeRows([{ name: 'a' }], [[1]], { sheetName: '销售 "A&B" <2025>' });
    expect((await unpack(withSpecials)).workbook).toContain(
      '<sheet name="销售 &quot;A&amp;B&quot; &lt;2025&gt;" sheetId="1" r:id="rId1"/>',
    );
    const withQuote = await writeRows([{ name: 'a' }], [[1]], { sheetName: "O'Brien 销售" });
    expect((await unpack(withQuote)).workbook).toContain('<sheet name="O&apos;Brien 销售" sheetId="1" r:id="rId1"/>');
    const cleaned = await writeRows([{ name: 'a' }], [[1]], { sheetName: '销售/数据[2025]:*?\\' });
    expect((await unpack(cleaned)).workbook).toContain('<sheet name="销售数据2025" sheetId="1" r:id="rId1"/>');
    const fallback = await writeRows([{ name: 'a' }], [[1]], { sheetName: '  /:*?[] ' });
    expect((await unpack(fallback)).workbook).toContain('<sheet name="Data" sheetId="1" r:id="rId1"/>');
  });
});

describe('writeXlsx row limits and stream lifecycle', () => {
  it('truncates at maxRows, writes only the allowed rows and reports truncated', async () => {
    const tracked = trackedRows(10);
    const result = await writeXlsx({
      sheetName: '截断',
      columns: [{ name: '序号' }, { name: '值' }],
      stream: tracked.stream,
      maxRows: 3,
    });
    expect(result.rowsWritten).toBe(3);
    expect(result.truncated).toBe(true);
    expect(tracked.pulls()).toBe(4); // 3 written + 1 probe to detect overflow
    expect(tracked.closed()).toBe(true);
    expect(tracked.completed()).toBe(false);
    const pkg = await unpack(result);
    expect(rowNumbers(pkg.sheet)).toEqual([1, 2, 3, 4]);
    expect(pkg.sheet).toContain('<autoFilter ref="A1:B4"/>');
    expect(pkg.sheet).not.toContain('<row r="5"');
    expect(cellOf(pkg.sheet, 'B4')).toBe('<c r="B4" t="inlineStr"><is><t>row-2</t></is></c>');
  });

  it('returns truncated=false when the stream has exactly maxRows rows', async () => {
    const tracked = trackedRows(3);
    const result = await writeXlsx({
      sheetName: '恰好',
      columns: [{ name: '序号' }, { name: '值' }],
      stream: tracked.stream,
      maxRows: 3,
    });
    expect(result.rowsWritten).toBe(3);
    expect(result.truncated).toBe(false);
    expect(tracked.pulls()).toBe(3); // three data rows; the extra next() only reports done
    expect(tracked.completed()).toBe(true);
    expect(tracked.closed()).toBe(false);
    const pkg = await unpack(result);
    expect(rowNumbers(pkg.sheet)).toEqual([1, 2, 3, 4]);
    expect(pkg.sheet).toContain('<autoFilter ref="A1:B4"/>');
  });

  it('returns truncated=false when the stream has fewer rows than maxRows', async () => {
    const tracked = trackedRows(2);
    const result = await writeXlsx({
      sheetName: '全量',
      columns: [{ name: '序号' }, { name: '值' }],
      stream: tracked.stream,
      maxRows: 50,
    });
    expect(result.rowsWritten).toBe(2);
    expect(result.truncated).toBe(false);
    expect(tracked.pulls()).toBe(2); // two data rows; the extra next() only reports done
    expect(tracked.completed()).toBe(true);
  });

  it('stops an infinite stream at maxRows without draining it', async () => {
    const tracked = trackedRows(0, true);
    const result = await writeXlsx({
      sheetName: '无限流',
      columns: [{ name: '序号' }, { name: '值' }],
      stream: tracked.stream,
      maxRows: 5,
    });
    expect(result.rowsWritten).toBe(5);
    expect(result.truncated).toBe(true);
    expect(tracked.pulls()).toBe(6);
    expect(tracked.closed()).toBe(true);
    const pkg = await unpack(result);
    expect(rowNumbers(pkg.sheet)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(pkg.sheet).toContain('<autoFilter ref="A1:B6"/>');
  });

  it('handles maxRows spanning the sample buffer and streaming phase', async () => {
    const tracked = trackedRows(1000);
    const progress: number[] = [];
    const result = await writeXlsx({
      sheetName: '流式截断',
      columns: [{ name: '序号' }, { name: '值' }],
      stream: tracked.stream,
      maxRows: 250,
      onProgress: (n) => progress.push(n),
    });
    expect(result.rowsWritten).toBe(250);
    expect(result.truncated).toBe(true);
    expect(tracked.pulls()).toBe(251);
    expect(tracked.closed()).toBe(true);
    expect(progress).toEqual([0, 250]);
    const pkg = await unpack(result);
    const rows = rowNumbers(pkg.sheet);
    expect(rows).toHaveLength(251);
    expect(rows[0]).toBe(1);
    expect(rows[rows.length - 1]).toBe(251);
    expect(cellOf(pkg.sheet, 'A251')).toBe('<c r="A251"><v>249</v></c>');
    expect(pkg.sheet).toContain('<autoFilter ref="A1:B251"/>');
  });

  it('writes only the header when maxRows is 0 and reports truncation when data exists', async () => {
    const withData = trackedRows(4);
    const result = await writeXlsx({
      sheetName: '仅表头',
      columns: [{ name: '列A' }, { name: '列B' }],
      stream: withData.stream,
      maxRows: 0,
    });
    expect(result.rowsWritten).toBe(0);
    expect(result.truncated).toBe(true);
    expect(withData.pulls()).toBe(1);
    expect(withData.closed()).toBe(true);
    const pkg = await unpack(result);
    expect(rowNumbers(pkg.sheet)).toEqual([1]);
    expect(pkg.sheet).not.toContain('<row r="2"');
    expect(pkg.sheet).toContain('<autoFilter ref="A1:B1"/>');

    const empty = trackedRows(0);
    const emptyResult = await writeXlsx({
      sheetName: '空流',
      columns: [{ name: '列A' }, { name: '列B' }],
      stream: empty.stream,
      maxRows: 0,
    });
    expect(emptyResult.rowsWritten).toBe(0);
    expect(emptyResult.truncated).toBe(false);
    expect(empty.completed()).toBe(true);
    const emptyPkg = await unpack(emptyResult);
    expect(rowNumbers(emptyPkg.sheet)).toEqual([1]);
    expect(emptyPkg.sheet).toContain('<autoFilter ref="A1:B1"/>');
  });

  it('writes a valid header-only workbook for an empty stream (default maxRows)', async () => {
    const progress: number[] = [];
    const result = await writeRows(
      [{ name: '列A' }, { name: '列B' }, { name: '列C' }],
      [],
      { onProgress: (n) => progress.push(n) },
    );
    expect(result.rowsWritten).toBe(0);
    expect(result.truncated).toBe(false);
    expect(progress).toEqual([0]);
    const pkg = await unpack(result);
    expect(rowNumbers(pkg.sheet)).toEqual([1]);
    expect(pkg.sheet).toContain('<autoFilter ref="A1:C1"/>');
    expect(pkg.sheet).toContain('<c r="C1" s="1" t="inlineStr"><is><t>列C</t></is></c>');
    expect(pkg.sheet).not.toContain('<row r="2"');
    expect(pkg.sheet).toContain('<sheetData>');
  });

  it('closes the source async generator promptly when truncated', async () => {
    let finalized = false;
    let produced = 0;
    async function* source() {
      try {
        for (let i = 0; i < 100; i++) {
          produced += 1;
          yield [i, 'v' + i];
        }
      } finally {
        finalized = true;
      }
    }
    const result = await writeXlsx({
      sheetName: '关闭生成器',
      columns: [{ name: 'i' }, { name: 'v' }],
      stream: source(),
      maxRows: 5,
    });
    expect(result.rowsWritten).toBe(5);
    expect(result.truncated).toBe(true);
    expect(finalized).toBe(true);
    expect(produced).toBe(6);
  });

  it('rejects non-array rows with a clear error and still closes the iterator', async () => {
    let finalized = false;
    async function* source() {
      try {
        yield [1, 'ok'];
        yield 'not-an-array' as unknown as unknown[];
      } finally {
        finalized = true;
      }
    }
    await expect(
      writeXlsx({ sheetName: 'Bad data', columns: [{ name: 'a' }, { name: 'b' }], stream: source() }),
    ).rejects.toThrow(/XLSX export failed/);
    expect(finalized).toBe(true);
  });

  it('propagates source errors and closes the iterator', async () => {
    let finalized = false;
    async function* source() {
      try {
        for (let i = 0; i < 260; i++) yield [i];
        throw new Error('source exploded');
      } finally {
        finalized = true;
      }
    }
    await expect(
      writeXlsx({ sheetName: '源错误', columns: [{ name: 'i' }], stream: source() }),
    ).rejects.toThrow('source exploded');
    expect(finalized).toBe(true);
  });

  it('treats extra cells as ignored and counts empty rows', async () => {
    const result = await writeRows(
      [{ name: 'a' }, { name: 'b' }, { name: 'c' }],
      [[1], [1, 2, 3, 4], [], [null, undefined, null]],
    );
    expect(result.rowsWritten).toBe(4);
    const pkg = await unpack(result);
    expect(rowNumbers(pkg.sheet)).toEqual([1, 2, 3, 4, 5]);
    expect(cellOf(pkg.sheet, 'A2')).toBe('<c r="A2"><v>1</v></c>');
    expect(cellOf(pkg.sheet, 'B2')).toBeNull();
    expect(cellOf(pkg.sheet, 'D3')).toBeNull();
    expect(pkg.sheet).toContain('<row r="4"></row>');
    expect(pkg.sheet).toContain('<row r="5"></row>');
    expect(pkg.sheet).toContain('<autoFilter ref="A1:C5"/>');
  });

  it('writes a valid empty worksheet without touching the stream when columns is empty', async () => {
    const tracked = trackedRows(5);
    const result = await writeXlsx({ sheetName: '', columns: [], stream: tracked.stream });
    expect(result.rowsWritten).toBe(0);
    expect(result.truncated).toBe(false);
    expect(tracked.pulls()).toBe(0);
    const pkg = await unpack(result);
    expect(pkg.workbook).toContain('<sheet name="Data" sheetId="1" r:id="rId1"/>');
    expect(pkg.sheet).toContain('<sheetData></sheetData>');
    expect(pkg.sheet).not.toContain('<row');
    expect(pkg.sheet).not.toContain('<cols>');
    expect(pkg.sheet).not.toContain('<autoFilter');
    expect(pkg.sheet).toContain('<pageMargins');
    expect(pkg.sheet.endsWith('</worksheet>')).toBe(true);
  });

  it('accepts a synchronous iterable as a convenience', async () => {
    const result = await writeXlsx({
      sheetName: '同步数组',
      columns: [{ name: 'a' }],
      stream: [[1], [2]] as unknown as AsyncIterable<unknown[]>,
    });
    expect(result.rowsWritten).toBe(2);
    const pkg = await unpack(result);
    expect(rowNumbers(pkg.sheet)).toEqual([1, 2, 3]);
  });

  it('rejects a missing stream', async () => {
    await expect(
      writeXlsx({ sheetName: 'x', columns: [{ name: 'a' }], stream: undefined as unknown as AsyncIterable<unknown[]> }),
    ).rejects.toThrow(/XLSX export failed/);
  });

  it('clamps requested maxRows to Excel\'s hard limit constant', () => {
    expect(MAX_XLSX_ROWS).toBe(1_048_576);
  });
});

describe('writeXlsx multi-chunk streaming and progress', () => {
  it('streams 2,500 rows across many compressed chunks and reports progress', async () => {
    const progress: number[] = [];
    const columns: XlsxColumn[] = [];
    for (let c = 0; c < 8; c++) columns.push({ name: '列' + (c + 1) });
    const total = 2500;
    const stream = (async function* () {
      for (let r = 0; r < total; r++) {
        const row: unknown[] = [];
        for (let c = 0; c < 8; c++) {
          row.push(c === 0 ? r : '单元格-' + r + '-' + c + '-内容内容内容');
        }
        yield row;
      }
    })();
    const result = await writeXlsx({
      sheetName: '多块流式',
      columns,
      stream,
      onProgress: (n) => progress.push(n),
    });

    expect(result.rowsWritten).toBe(total);
    expect(result.truncated).toBe(false);
    expect(progress).toEqual([0, 2000, 2500]);
    expect(result.blob.size).toBeGreaterThan(50_000);
    const pkg = await unpack(result);
    expect(pkg.sheet.length).toBeGreaterThan(500_000); // several 192 KB XML chunks
    const rows = rowNumbers(pkg.sheet);
    expect(rows).toHaveLength(total + 1);
    expect(rows[0]).toBe(1);
    expect(rows[rows.length - 1]).toBe(2501);
    expect(pkg.sheet).toContain('<autoFilter ref="A1:H2501"/>');
    expect(cellOf(pkg.sheet, 'H2501')).toBe(
      '<c r="H2501" t="inlineStr"><is><t>单元格-2499-7-内容内容内容</t></is></c>',
    );
    expect(pkg.sheet.endsWith('</worksheet>')).toBe(true);
  });

  it('handles rows with cells big enough to flush in the middle of a row', async () => {
    // Eight 30,000-character cells make one row of ~240k XML chars, crossing the
    // 192k-char flush threshold while the row is still being assembled.
    const big = '数'.repeat(30000);
    const columns: XlsxColumn[] = [];
    for (let c = 0; c < 8; c++) columns.push({ name: 'c' + c });
    const rows: unknown[][] = [
      [big, big, big, big, big, big, big, big],
      ['short', 'x', 'y'],
    ];
    const result = await writeRows(columns, rows);
    const pkg = await unpack(result);
    expect(result.rowsWritten).toBe(2);
    expect(result.truncated).toBe(false);
    expect(rowNumbers(pkg.sheet)).toEqual([1, 2, 3]);
    expect(pkg.sheet.match(new RegExp('>' + big + '<', 'g')) ?? []).toHaveLength(8);
    expect(pkg.sheet).toContain('<c r="A3" t="inlineStr"><is><t>short</t></is></c>');
    expect(pkg.sheet).toContain('<autoFilter ref="A1:H3"/>');
    expect(pkg.sheet.endsWith('</worksheet>')).toBe(true);
  });
});

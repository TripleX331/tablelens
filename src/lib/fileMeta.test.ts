import { describe, expect, it } from 'vitest';
import {
  ACCEPTED_EXTENSIONS,
  FORMAT_LABELS,
  SOURCE_FORMAT_LABELS,
  buildImportGroups,
  detectFormatFromName,
  extensionOf,
  formatBytes,
  formatCompactCount,
  formatCount,
  isLegacyXls,
  matchWildcard,
  sanitizeTableName,
  stripExtension,
  suggestWildcard,
  wildcardToRegExp,
} from './fileMeta';
import type { SourceFormat } from '../types';

function makeFile(name: string, size = 0): File {
  if (typeof File === 'function') return new File([new Uint8Array(size)], name);
  return { name, size } as unknown as File;
}

describe('format labels and accepted extensions', () => {
  it('exposes labels for every SourceFormat', () => {
    const formats: SourceFormat[] = ['csv', 'tsv', 'parquet', 'json', 'jsonl', 'xlsx'];
    expect(Object.keys(SOURCE_FORMAT_LABELS).sort()).toEqual([...formats].sort());
    for (const format of formats) {
      expect(typeof SOURCE_FORMAT_LABELS[format]).toBe('string');
      expect(SOURCE_FORMAT_LABELS[format].length).toBeGreaterThan(0);
    }
    expect(SOURCE_FORMAT_LABELS.csv).toBe('CSV');
    expect(SOURCE_FORMAT_LABELS.tsv).toBe('TSV');
    expect(SOURCE_FORMAT_LABELS.parquet).toBe('Parquet');
    expect(SOURCE_FORMAT_LABELS.json).toBe('JSON');
    expect(SOURCE_FORMAT_LABELS.jsonl).toBe('JSONL');
    expect(SOURCE_FORMAT_LABELS.xlsx).toContain('XLSX');
    expect(FORMAT_LABELS).toEqual(SOURCE_FORMAT_LABELS);
  });

  it('lists accepted extensions in the agreed order', () => {
    expect(ACCEPTED_EXTENSIONS).toEqual(['.csv', '.tsv', '.parquet', '.json', '.jsonl', '.ndjson', '.xlsx']);
  });
});

describe('format detection and extensions', () => {
  it('detects formats from names case-insensitively and recognizes .tab / .ndjson aliases', () => {
    expect(detectFormatFromName('orders.csv')).toBe('csv');
    expect(detectFormatFromName('ORDER.CSV')).toBe('csv');
    expect(detectFormatFromName('data.parquet')).toBe('parquet');
    expect(detectFormatFromName('config.json')).toBe('json');
    expect(detectFormatFromName('events.jsonl')).toBe('jsonl');
    expect(detectFormatFromName('events.ndjson')).toBe('jsonl');
    expect(detectFormatFromName('legacy.tsv')).toBe('tsv');
    expect(detectFormatFromName('legacy.tab')).toBe('tsv');
    expect(detectFormatFromName('sheet.xlsx')).toBe('xlsx');
    expect(detectFormatFromName('SHEET.XLSX')).toBe('xlsx');
    expect(detectFormatFromName('report.2025.csv')).toBe('csv');
    expect(detectFormatFromName('  spaced.csv  ')).toBe('csv');
    expect(detectFormatFromName('C:\\fakepath\\订单.CSV')).toBe('csv');
  });

  it('returns null for .xls, unknown, missing and malformed extensions', () => {
    expect(detectFormatFromName('old.xls')).toBeNull();
    expect(detectFormatFromName('OLD.XLS')).toBeNull();
    expect(detectFormatFromName('macro.xlsm')).toBeNull();
    expect(detectFormatFromName('data.xlsb')).toBeNull();
    expect(detectFormatFromName('readme.txt')).toBeNull();
    expect(detectFormatFromName('archive.tar.gz')).toBeNull();
    expect(detectFormatFromName('noext')).toBeNull();
    expect(detectFormatFromName('file.')).toBeNull();
    expect(detectFormatFromName('.csv')).toBeNull();
    expect(detectFormatFromName('')).toBeNull();
    expect(detectFormatFromName('orders.csv.bak')).toBeNull();
  });

  it('identifies legacy .xls files only', () => {
    expect(isLegacyXls('old.xls')).toBe(true);
    expect(isLegacyXls('OLD.XLS')).toBe(true);
    expect(isLegacyXls('  old.xls  ')).toBe(true);
    expect(isLegacyXls('C:\\tmp\\legacy.Xls')).toBe(true);
    expect(isLegacyXls('new.xlsx')).toBe(false);
    expect(isLegacyXls('macro.xlsm')).toBe(false);
    expect(isLegacyXls('xls')).toBe(false);
    expect(isLegacyXls('xls.csv')).toBe(false);
    expect(isLegacyXls('')).toBe(false);
  });

  it('extensionOf returns the lower-case final extension including the dot', () => {
    expect(extensionOf('orders_2025Q1.csv')).toBe('.csv');
    expect(extensionOf('REPORT.CSV')).toBe('.csv');
    expect(extensionOf('archive.tar.gz')).toBe('.gz');
    expect(extensionOf('noext')).toBe('');
    expect(extensionOf('.env')).toBe('');
    expect(extensionOf('.env.local')).toBe('.local');
    expect(extensionOf('file.')).toBe('');
    expect(extensionOf('dir/sub/file.XLSX')).toBe('.xlsx');
    expect(extensionOf('C:\\fakepath\\data.xlsx')).toBe('.xlsx');
    expect(extensionOf('')).toBe('');
  });

  it('stripExtension removes only the final extension', () => {
    expect(stripExtension('orders.csv')).toBe('orders');
    expect(stripExtension('archive.tar.gz')).toBe('archive.tar');
    expect(stripExtension('noext')).toBe('noext');
    expect(stripExtension('.env')).toBe('.env');
    expect(stripExtension('.env.local')).toBe('.env');
    expect(stripExtension('file.')).toBe('file');
    expect(stripExtension('dir/a.b/c')).toBe('dir/a.b/c');
    expect(stripExtension('dir/x.CSV')).toBe('dir/x');
    expect(stripExtension('报告.2025.xlsx')).toBe('报告.2025');
    expect(stripExtension('')).toBe('');
  });
});

describe('number formatting', () => {
  it('formatBytes uses binary units and trims trailing zeros', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(1)).toBe('1 B');
    expect(formatBytes(1023)).toBe('1023 B');
    expect(formatBytes(1024)).toBe('1 KB');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(10 * 1024)).toBe('10 KB');
    expect(formatBytes(640 * 1024)).toBe('640 KB');
    expect(formatBytes(1024 * 1024)).toBe('1 MB');
    expect(formatBytes(1258291)).toBe('1.2 MB');
    expect(formatBytes(1048575)).toBe('1 MB');
    expect(formatBytes(1024 * 1024 * 2.5)).toBe('2.5 MB');
    expect(formatBytes(1024 ** 3)).toBe('1 GB');
    expect(formatBytes(1024 ** 4)).toBe('1 TB');
    expect(formatBytes(1310720, 2)).toBe('1.25 MB');
    expect(formatBytes(1536, 0)).toBe('2 KB');
    expect(formatBytes(-2048)).toBe('-2 KB');
    expect(formatBytes(Number.NaN)).toBe('0 B');
    expect(formatBytes(Number.POSITIVE_INFINITY)).toBe('0 B');
    expect(formatBytes(1024, 5)).toBe('1 KB');
  });

  it('formatCount adds thousands separators', () => {
    expect(formatCount(0)).toBe('0');
    expect(formatCount(999)).toBe('999');
    expect(formatCount(1000)).toBe('1,000');
    expect(formatCount(120000)).toBe('120,000');
    expect(formatCount(1234567)).toBe('1,234,567');
    expect(formatCount(-1234567)).toBe('-1,234,567');
    expect(formatCount(1234.6)).toBe('1,235');
    expect(formatCount(-0.2)).toBe('0');
    expect(formatCount(Number.NaN)).toBe('0');
  });

  it('formatCompactCount uses compact K / M / B units', () => {
    expect(formatCompactCount(0)).toBe('0');
    expect(formatCompactCount(999)).toBe('999');
    expect(formatCompactCount(9999)).toBe('9,999');
    expect(formatCompactCount(10000)).toBe('10K');
    expect(formatCompactCount(12000)).toBe('12K');
    expect(formatCompactCount(12345)).toBe('12.3K');
    expect(formatCompactCount(100000)).toBe('100K');
    expect(formatCompactCount(120000)).toBe('120K');
    expect(formatCompactCount(1200000)).toBe('1.2M');
    expect(formatCompactCount(99999)).toBe('100K');
    expect(formatCompactCount(100000000)).toBe('100M');
    expect(formatCompactCount(123456789)).toBe('123.46M');
    expect(formatCompactCount(150000000)).toBe('150M');
    expect(formatCompactCount(-12000)).toBe('-12K');
    expect(formatCompactCount(Number.NaN)).toBe('0');
  });
});

describe('wildcardToRegExp and matchWildcard', () => {
  it('matches whole names case-insensitively with * and ?', () => {
    const csv = wildcardToRegExp('*.csv');
    expect(csv).toBeInstanceOf(RegExp);
    expect(csv.test('orders.csv')).toBe(true);
    expect(csv.test('ORDERS.CSV')).toBe(true);
    expect(csv.test('orders.xlsx')).toBe(false);
    expect(csv.test('orders.csv.bak')).toBe(false);
    expect(csv.test('orders.csv\n')).toBe(false);
    expect(csv.test('xorders.csv')).toBe(true);
    expect(csv.test('orders.csvx')).toBe(false);

    expect(matchWildcard('data?.csv', 'data1.csv')).toBe(true);
    expect(matchWildcard('data?.csv', 'dataA.csv')).toBe(true);
    expect(matchWildcard('data?.csv', 'data12.csv')).toBe(false);
    expect(matchWildcard('data?.csv', 'data.csv')).toBe(false);
    expect(matchWildcard('数?', '数据')).toBe(true);
    expect(matchWildcard('数?', '数额')).toBe(true);
    expect(matchWildcard('数?', '数据表')).toBe(false);
    expect(matchWildcard('数?', '数')).toBe(false);
    expect(matchWildcard('?', 'A')).toBe(true);
    expect(matchWildcard('?', '')).toBe(false);
    expect(matchWildcard('a*.csv', 'a.csv')).toBe(true);
  });

  it('treats regex metacharacters as literals', () => {
    expect(matchWildcard('a.b', 'a.b')).toBe(true);
    expect(matchWildcard('a.b', 'axb')).toBe(false);
    expect(matchWildcard('a+b(c)[d].csv', 'a+b(c)[d].csv')).toBe(true);
    expect(matchWildcard('a+b(c)[d].csv', 'aab(c)[d].csv')).toBe(false);
    expect(matchWildcard('a+b(c)[d].csv', 'a+bcd.csv')).toBe(false);
    expect(matchWildcard('报告(终版)+1.csv', '报告(终版)+1.csv')).toBe(true);
    expect(matchWildcard('报告(终版)+1.csv', '报告终版1.csv')).toBe(false);
    expect(matchWildcard('a|b', 'a|b')).toBe(true);
    expect(matchWildcard('a|b', 'a')).toBe(false);
    expect(matchWildcard('^a$', '^a$')).toBe(true);
    expect(matchWildcard('^a$', 'a')).toBe(false);
    expect(matchWildcard('a\\b', 'a\\b')).toBe(true);
  });

  it('keeps case-insensitivity even when custom flags are supplied', () => {
    const flags = wildcardToRegExp('*.CSV', 'g').flags;
    expect(flags).toContain('i');
    expect(flags).toContain('g');
    const regex = wildcardToRegExp('销售_*.CSV', 'u');
    expect(regex.flags).toContain('i');
    expect(regex.flags).toContain('u');
    expect(regex.test('销售_2025.csv')).toBe(true);
    expect(regex.test('SALES_2025.csv')).toBe(false);
    expect(wildcardToRegExp('SALES_*.csv').test('sales_2025.csv')).toBe(true);
  });
});

describe('suggestWildcard', () => {
  it('returns the original name for a single file and * for no files', () => {
    expect(suggestWildcard([])).toBe('*');
    expect(suggestWildcard(['orders_2025Q1.csv'])).toBe('orders_2025Q1.csv');
    expect(suggestWildcard(['报告_终版.xlsx'])).toBe('报告_终版.xlsx');
    expect(suggestWildcard(['report?.csv'])).toBe('report?.csv');
  });

  it('builds the readable orders_*.csv wildcard from the task example', () => {
    const names = ['orders_2025Q1.csv', 'orders_2025Q2.csv', 'orders_2025Q3.csv'];
    const pattern = suggestWildcard(names);
    expect(pattern).toBe('orders_*.csv');
    expect(suggestWildcard([...names].reverse())).toBe('orders_*.csv');
    for (const name of names) expect(matchWildcard(pattern, name)).toBe(true);
    expect(matchWildcard(pattern, 'customers_2025Q1.csv')).toBe(false);
  });

  it('keeps shared prefixes/suffixes and Chinese / case / extension details', () => {
    expect(suggestWildcard(['销售_2025-01.xlsx', '销售_2025-02.xlsx'])).toBe('销售_2025-*.xlsx');
    expect(suggestWildcard(['report.csv', 'report_2024.csv'])).toBe('report*.csv');
    expect(suggestWildcard(['a.csv', 'b.csv'])).toBe('*.csv');
    expect(suggestWildcard(['data1.csv', 'data2.csv'])).toBe('data*.csv');
    expect(suggestWildcard(['jan_2024.csv', 'feb_2024.csv'])).toBe('*_2024.csv');
    expect(suggestWildcard(['订单1.xlsx', '订单2.xlsx'])).toBe('订单*.xlsx');
    expect(suggestWildcard(['data_q1_2024.csv', 'data_q2_2024.csv'])).toBe('data_*_2024.csv');
    expect(suggestWildcard(['export_v1.csv', 'export_v2.csv'])).toBe('export_*.csv');
    expect(suggestWildcard(['Sales_Jan.CSV', 'Sales_Feb.CSV'])).toBe('Sales_*.CSV');
    expect(suggestWildcard(['a.csv', 'a.csv'])).toBe('a.csv');
  });

  it('always produces a wildcard that matches every input name', () => {
    const cases: string[][] = [
      ['orders_2025Q1.csv', 'orders_2025Q2.csv', 'orders_2025Q3.csv'],
      ['销售_2025-01.xlsx', '销售_2025-02.xlsx', '销售_2025-03.xlsx'],
      ['report.csv', 'report_2024.csv'],
      ['report.csv', 'report.csv.bak'],
      ['a.csv', 'b.csv', 'c.csv'],
      ['data1.csv', 'data2.csv', 'data10.csv'],
      ['jan_2024.csv', 'feb_2024.csv', 'mar_2024.csv'],
      ['订单1.xlsx', '订单2.xlsx'],
      ['A.CSV', 'b.csv'],
      ['Sales_Jan.CSV', 'Sales_Feb.CSV'],
      ['a.csv', 'b.xlsx'],
      ['one.csv'],
      ['', 'x.csv'],
      ['dup.csv', 'dup.csv'],
      ['2024-01-sales.csv', '2024-02-sales.csv'],
      ['abcXdef.csv', 'abcYdef.csv'],
      ['report_1.csv', 'report_2.csv', 'report_10.csv'],
      ['客户-华东-2025.csv', '客户-华南-2025.csv'],
      ['Q1 report.xlsx', 'Q2 report.xlsx'],
      ['data_v1_final.csv', 'data_v2_final.csv'],
      ['a1_report.csv', 'a2_report.csv', 'a10_report.csv'],
      ['x', 'xy', 'xyz'],
    ];
    for (const names of cases) {
      const pattern = suggestWildcard(names);
      for (const name of names) {
        expect(matchWildcard(pattern, name), pattern + ' should match ' + name).toBe(true);
      }
    }
  });
});

describe('buildImportGroups', () => {
  it('groups mixed files by format, preserves first-appearance order and sums sizes', () => {
    const csv1 = makeFile('orders_2025Q1.csv', 100);
    const csv2 = makeFile('orders_2025Q2.csv', 200);
    const csv3 = makeFile('orders_2025Q3.csv', 300);
    const parquet = makeFile('lookup.parquet', 1024);
    const json = makeFile('config.json', 32);
    const xlsx1 = makeFile('Orders_2025Q1.xlsx', 512);
    const xlsx2 = makeFile('Orders_2025Q2.xlsx', 512);
    const tsv = makeFile('legacy.tab', 16);
    const jsonl = makeFile('events.ndjson', 64);
    const xls = makeFile('old.xls', 999);
    const txt = makeFile('readme.txt', 10);
    const noext = makeFile('Makefile', 5);

    const groups = buildImportGroups([csv1, parquet, json, csv2, xls, xlsx1, tsv, csv3, xlsx2, jsonl, txt, noext]);
    expect(groups.map((group) => group.format)).toEqual(['csv', 'parquet', 'json', 'xlsx', 'tsv', 'jsonl']);

    const csvGroup = groups[0];
    expect(csvGroup.files).toEqual([csv1, csv2, csv3]);
    expect(csvGroup.totalBytes).toBe(600);
    expect(csvGroup.pattern).toBe('orders_*.csv');
    expect(csvGroup.id.length).toBeGreaterThan(0);

    const parquetGroup = groups[1];
    expect(parquetGroup.files).toEqual([parquet]);
    expect(parquetGroup.pattern).toBe('lookup.parquet');
    expect(parquetGroup.totalBytes).toBe(1024);

    const jsonGroup = groups[2];
    expect(jsonGroup.files).toEqual([json]);
    expect(jsonGroup.pattern).toBe('config.json');

    const xlsxGroup = groups[3];
    expect(xlsxGroup.files).toEqual([xlsx1, xlsx2]);
    expect(xlsxGroup.totalBytes).toBe(1024);
    expect(xlsxGroup.pattern).toBe('Orders_*.xlsx');

    const tsvGroup = groups[4];
    expect(tsvGroup.files).toEqual([tsv]);
    expect(tsvGroup.pattern).toBe('legacy.tab');

    const jsonlGroup = groups[5];
    expect(jsonlGroup.files).toEqual([jsonl]);
    expect(jsonlGroup.pattern).toBe('events.ndjson');

    // Unknown / legacy files are not put into any group.
    const grouped = new Set<File>();
    for (const group of groups) for (const file of group.files) grouped.add(file);
    expect(grouped.has(xls)).toBe(false);
    expect(grouped.has(txt)).toBe(false);
    expect(grouped.has(noext)).toBe(false);
    expect(grouped.size).toBe(9);

    // Unique ids; every pattern matches every file of its group.
    expect(new Set(groups.map((group) => group.id)).size).toBe(groups.length);
    for (const group of groups) {
      for (const file of group.files) {
        expect(matchWildcard(group.pattern, file.name), group.pattern + ' vs ' + file.name).toBe(true);
      }
    }
  });

  it('makes one group per format and one pattern matching all names even when stems differ', () => {
    const files = [makeFile('a.csv', 1), makeFile('b.csv', 2), makeFile('c.csv', 3)];
    const groups = buildImportGroups(files);
    expect(groups).toHaveLength(1);
    expect(groups[0].format).toBe('csv');
    expect(groups[0].files).toEqual(files);
    expect(groups[0].pattern).toBe('*.csv');
    expect(groups[0].totalBytes).toBe(6);
  });

  it('handles Chinese names, mixed case extensions and .jsonl + .ndjson in one group', () => {
    const chinese = [makeFile('销售_1月.csv', 10), makeFile('销售_2月.csv', 15)];
    const chineseGroups = buildImportGroups(chinese);
    expect(chineseGroups).toHaveLength(1);
    expect(chineseGroups[0].pattern).toBe('销售_*.csv');
    for (const file of chinese) expect(matchWildcard(chineseGroups[0].pattern, file.name)).toBe(true);

    const mixedCase = buildImportGroups([makeFile('A.CSV', 1), makeFile('b.csv', 2)]);
    expect(mixedCase).toHaveLength(1);
    expect(mixedCase[0].format).toBe('csv');
    expect(mixedCase[0].files).toHaveLength(2);
    for (const file of mixedCase[0].files) expect(matchWildcard(mixedCase[0].pattern, file.name)).toBe(true);

    const jsonlFiles = [makeFile('events.jsonl', 20), makeFile('events2.ndjson', 30)];
    const jsonlGroups = buildImportGroups(jsonlFiles);
    expect(jsonlGroups).toHaveLength(1);
    expect(jsonlGroups[0].format).toBe('jsonl');
    expect(jsonlGroups[0].totalBytes).toBe(50);
    for (const file of jsonlFiles) expect(matchWildcard(jsonlGroups[0].pattern, file.name)).toBe(true);
  });

  it('returns no groups for empty input or only unsupported files', () => {
    expect(buildImportGroups([])).toEqual([]);
    expect(buildImportGroups([makeFile('old.xls', 10), makeFile('note.txt', 5)])).toEqual([]);
  });
});

describe('sanitizeTableName', () => {
  it('keeps ASCII letters/digits/underscores and replaces other characters with separators', () => {
    expect(sanitizeTableName('orders_2025')).toBe('orders_2025');
    expect(sanitizeTableName('Order Details!')).toBe('Order_Details');
    expect(sanitizeTableName('a-b.c/d')).toBe('a_b_c_d');
    expect(sanitizeTableName('__hello__world__')).toBe('hello_world');
    expect(sanitizeTableName('a__b')).toBe('a_b');
    expect(sanitizeTableName('A1_b2')).toBe('A1_b2');
    expect(sanitizeTableName('  orders 2025  ')).toBe('orders_2025');
    expect(sanitizeTableName('café')).toBe('cafe');
    expect(sanitizeTableName('Ｏｒｄｅｒｓ')).toBe('Orders');
  });

  it('falls back to data for empty / purely non-ASCII names and prefixes leading digits', () => {
    expect(sanitizeTableName('')).toBe('data');
    expect(sanitizeTableName('   ')).toBe('data');
    expect(sanitizeTableName('___')).toBe('data');
    expect(sanitizeTableName('!!!')).toBe('data');
    expect(sanitizeTableName('订单明细')).toBe('data');
    expect(sanitizeTableName('销售 数据')).toBe('data');
    expect(sanitizeTableName('订单 2025')).toBe('data_2025');
    expect(sanitizeTableName('订单orders')).toBe('orders');
    expect(sanitizeTableName('2025 sales')).toBe('data_2025_sales');
    expect(sanitizeTableName('12345')).toBe('data_12345');
    expect(sanitizeTableName('9lives')).toBe('data_9lives');
  });

  it('limits names to 40 characters and always yields a valid identifier base', () => {
    expect(sanitizeTableName('a'.repeat(50))).toBe('a'.repeat(40));
    const longDigits = sanitizeTableName('9'.repeat(50));
    expect(longDigits).toBe('data_' + '9'.repeat(35));
    expect(longDigits).toHaveLength(40);
    expect(sanitizeTableName('a'.repeat(39) + '-b')).toBe('a'.repeat(39));

    const inputs = [
      '',
      '   ',
      '订单明细',
      '2025年销售',
      'Order Details!',
      '___',
      'a-b/c.d',
      'café',
      'Ｏｒｄｅｒｓ 2025',
      '9'.repeat(80),
      'a'.repeat(80),
      '销售_orders_2025',
      'x'.repeat(40) + '___',
    ];
    for (const input of inputs) {
      const result = sanitizeTableName(input);
      expect(result).toMatch(/^[A-Za-z_][A-Za-z0-9_]*$/);
      expect(result.charAt(0)).not.toMatch(/[0-9]/);
      expect(result.length).toBeGreaterThan(0);
      expect(result.length).toBeLessThanOrEqual(40);
    }
  });
});

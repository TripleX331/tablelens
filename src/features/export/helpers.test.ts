import { describe, expect, it } from 'vitest';
import type { PipelineStep, QuickFilter } from '../../types';
import {
  COMPRESSION_OPTIONS,
  DEFAULT_EXPORT_PREFIX,
  DEFAULT_SHEET_NAME,
  DELIMITER_OPTIONS,
  EXPORT_EXTENSIONS,
  EXPORT_FORMATS,
  EXPORT_FORMAT_LABELS,
  EXPORT_SCOPE_NOTE,
  SHEET_NAME_MAX_LENGTH,
  XLSX_MAX_ROWS,
  buildExportFilename,
  defaultFilenamePrefix,
  effectiveExportRows,
  ensureExtension,
  formatBytes,
  formatDuration,
  formatFullDateTime,
  formatHistoryTime,
  formatNumber,
  normalizeFilenamePrefix,
  resolveDownloadFilename,
  resolveFilenamePrefix,
  sanitizeFilenameStem,
  sanitizeFilenameInputLive,
  sanitizeSheetName,
  sanitizeSheetNameInput,
  sanitizeSheetNameLive,
  sheetNameCharCount,
  sheetLiveSanitizationHint,
  sheetSanitizationHint,
  stripExportExtension,
  stripSourceExtension,
  summarizeExportScope,
  validateSheetName,
  xlsxTruncates,
} from './helpers';

describe('export constants', () => {
  it('exposes the four delivery formats and their extensions', () => {
    expect(EXPORT_FORMATS).toEqual(['csv', 'parquet', 'jsonl', 'xlsx']);
    expect(EXPORT_FORMAT_LABELS).toEqual({ csv: 'CSV', parquet: 'Parquet', jsonl: 'JSONL', xlsx: 'XLSX' });
    expect(EXPORT_EXTENSIONS).toEqual({ csv: '.csv', parquet: '.parquet', jsonl: '.jsonl', xlsx: '.xlsx' });
    expect(XLSX_MAX_ROWS).toBe(1_048_576);
    expect(DEFAULT_EXPORT_PREFIX).toBe('tablelens-export');
    expect(DEFAULT_SHEET_NAME).toBe('Data');
    expect(SHEET_NAME_MAX_LENGTH).toBe(31);
  });

  it('lists delimiters in the required order including a real tab character', () => {
    expect(DELIMITER_OPTIONS.map((option) => option.value)).toEqual([',', '\t', ';', '|']);
    expect(DELIMITER_OPTIONS.map((option) => option.label)).toEqual(['Comma', 'Tab', 'Semicolon', 'Pipe']);
  });

  it('lists compression choices with zstd first', () => {
    expect(COMPRESSION_OPTIONS.map((option) => option.value)).toEqual(['zstd', 'snappy', 'gzip', 'none']);
    expect(COMPRESSION_OPTIONS[0].label).toContain('Zstandard');
    expect(COMPRESSION_OPTIONS[0].label).toContain('recommended');
  });
});

describe('stripSourceExtension', () => {
  it('removes known data-source extensions only', () => {
    expect(stripSourceExtension('orders.csv')).toBe('orders');
    expect(stripSourceExtension('2026 Q1 销售.XLSX')).toBe('2026 Q1 销售');
    expect(stripSourceExtension('events.jsonl')).toBe('events');
    expect(stripSourceExtension('archive.parquet')).toBe('archive');
    expect(stripSourceExtension('notes.tsv')).toBe('notes');
    expect(stripSourceExtension('orders.csv.csv')).toBe('orders.csv');
  });

  it('keeps unknown extensions, dotfiles and extensionless names', () => {
    expect(stripSourceExtension('data.2026')).toBe('data.2026');
    expect(stripSourceExtension('.hidden')).toBe('.hidden');
    expect(stripSourceExtension('report')).toBe('report');
    expect(stripSourceExtension('report.')).toBe('report.');
    expect(stripSourceExtension('  orders.csv  ')).toBe('orders');
  });
});

describe('stripExportExtension', () => {
  it('strips repeated export extensions regardless of case', () => {
    expect(stripExportExtension('report.csv')).toBe('report');
    expect(stripExportExtension('report.CSV')).toBe('report');
    expect(stripExportExtension('report.csv.xlsx')).toBe('report');
    expect(stripExportExtension('report.txt')).toBe('report.txt');
    expect(stripExportExtension('.csv')).toBe('');
  });
});

describe('sanitizeFilenameStem', () => {
  it('replaces every illegal Windows filename character with a dash', () => {
    expect(sanitizeFilenameStem('a/b:c*d?e"f<g>h|i\\j')).toBe('a-b-c-d-e-f-g-h-i-j');
    expect(sanitizeFilenameStem('季度/销售:明细*?"<>|\\')).not.toMatch(/[\\/:*?"<>|]/);
  });

  it('collapses whitespace and trims edges', () => {
    expect(sanitizeFilenameStem('  销售   月报  ')).toBe('销售 月报');
    expect(sanitizeFilenameStem('a\nb\tc')).toBe('a-b-c');
    expect(sanitizeFilenameStem('a\u0000b')).toBe('a-b');
  });

  it('removes Windows-problematic trailing dots and spaces', () => {
    expect(sanitizeFilenameStem('report...')).toBe('report');
    expect(sanitizeFilenameStem('name. ')).toBe('name');
    expect(sanitizeFilenameStem('..hidden..')).toBe('..hidden');
  });

  it('returns an empty string for empty / whitespace-only input', () => {
    expect(sanitizeFilenameStem('')).toBe('');
    expect(sanitizeFilenameStem('   ')).toBe('');
    expect(sanitizeFilenameStem('...')).toBe('');
  });

  it('caps the stem at 160 code points without splitting surrogate pairs', () => {
    expect(sanitizeFilenameStem('a'.repeat(200))).toHaveLength(160);
    const emoji = sanitizeFilenameStem('😀'.repeat(200));
    expect(Array.from(emoji)).toHaveLength(160);
    expect(emoji).toBe('😀'.repeat(160));
  });
});

describe('sanitizeFilenameInputLive', () => {
  it('replaces illegal characters immediately but keeps trailing spaces for typing', () => {
    expect(sanitizeFilenameInputLive('a/b:c')).toBe('a-b-c');
    expect(sanitizeFilenameInputLive('my report ')).toBe('my report ');
    expect(sanitizeFilenameInputLive('report.csv')).toBe('report.csv');
    expect(sanitizeFilenameInputLive('name\u0000x')).toBe('name-x');
  });
});

describe('normalizeFilenamePrefix / resolveFilenamePrefix', () => {
  it('strips known export extensions so switching formats never doubles them', () => {
    expect(normalizeFilenamePrefix('report.csv')).toBe('report');
    expect(normalizeFilenamePrefix('report.CSV')).toBe('report');
    expect(normalizeFilenamePrefix('report.csv.xlsx')).toBe('report');
    expect(normalizeFilenamePrefix('  orders  ')).toBe('orders');
    expect(normalizeFilenamePrefix('a/b?.csv')).toBe('a-b-');
    expect(normalizeFilenamePrefix('report.txt')).toBe('report.txt');
  });

  it('falls back to tablelens-export when empty', () => {
    expect(resolveFilenamePrefix('')).toBe(DEFAULT_EXPORT_PREFIX);
    expect(resolveFilenamePrefix('   ')).toBe(DEFAULT_EXPORT_PREFIX);
    expect(resolveFilenamePrefix('...')).toBe(DEFAULT_EXPORT_PREFIX);
    expect(resolveFilenamePrefix('orders')).toBe('orders');
    expect(resolveFilenamePrefix('orders.csv')).toBe('orders');
  });
});

describe('buildExportFilename', () => {
  it('appends the automatic extension of the selected format', () => {
    expect(buildExportFilename('orders', 'csv')).toBe('orders.csv');
    expect(buildExportFilename('orders', 'parquet')).toBe('orders.parquet');
    expect(buildExportFilename('orders', 'jsonl')).toBe('orders.jsonl');
    expect(buildExportFilename('orders', 'xlsx')).toBe('orders.xlsx');
  });

  it('keeps a custom prefix across format changes while replacing the extension', () => {
    const prefix = 'quarterly-report';
    const csv = buildExportFilename(prefix, 'csv');
    expect(csv).toBe('quarterly-report.csv');
    expect(buildExportFilename(csv, 'xlsx')).toBe('quarterly-report.xlsx');
    expect(buildExportFilename('quarterly-report.xlsx', 'parquet')).toBe('quarterly-report.parquet');
  });

  it('falls back to tablelens-export and sanitizes illegal characters', () => {
    expect(buildExportFilename('', 'csv')).toBe('tablelens-export.csv');
    expect(buildExportFilename('a/b:c', 'xlsx')).toBe('a-b-c.xlsx');
  });
});

describe('defaultFilenamePrefix', () => {
  it('strips the dataset extension, sanitizes and appends -export', () => {
    expect(defaultFilenamePrefix('orders.csv')).toBe('orders-export');
    expect(defaultFilenamePrefix('2026 Q1 销售.xlsx')).toBe('2026 Q1 销售-export');
    expect(defaultFilenamePrefix('a/b:c.csv')).toBe('a-b-c-export');
    expect(defaultFilenamePrefix('report')).toBe('report-export');
    expect(defaultFilenamePrefix('data.2026')).toBe('data.2026-export');
  });

  it('falls back to tablelens-export for empty names', () => {
    expect(defaultFilenamePrefix('')).toBe(DEFAULT_EXPORT_PREFIX);
    expect(defaultFilenamePrefix(null)).toBe(DEFAULT_EXPORT_PREFIX);
    expect(defaultFilenamePrefix(undefined)).toBe(DEFAULT_EXPORT_PREFIX);
    expect(defaultFilenamePrefix('   ')).toBe(DEFAULT_EXPORT_PREFIX);
  });
});

describe('ensureExtension / resolveDownloadFilename', () => {
  it('normalizes the extension to the chosen format', () => {
    expect(ensureExtension('data', 'csv')).toBe('data.csv');
    expect(ensureExtension('report.CSV', 'csv')).toBe('report.csv');
    expect(ensureExtension('report.xlsx', 'csv')).toBe('report.csv');
    expect(ensureExtension('', 'jsonl')).toBe('tablelens-export.jsonl');
    expect(ensureExtension('a/b', 'parquet')).toBe('a-b.parquet');
  });

  it('prefers the engine filename but keeps the fallback when missing', () => {
    expect(resolveDownloadFilename('server-name.csv', 'requested.csv', 'csv')).toBe('server-name.csv');
    expect(resolveDownloadFilename('server-name', 'requested.csv', 'xlsx')).toBe('server-name.xlsx');
    expect(resolveDownloadFilename('wrong.csv', 'requested.xlsx', 'xlsx')).toBe('wrong.xlsx');
    expect(resolveDownloadFilename(undefined, 'requested.csv', 'csv')).toBe('requested.csv');
    expect(resolveDownloadFilename('', 'requested.csv', 'csv')).toBe('requested.csv');
    expect(resolveDownloadFilename(null, '', 'jsonl')).toBe('tablelens-export.jsonl');
  });

  it('strips path traversal characters from engine-supplied names', () => {
    const safe = resolveDownloadFilename('../../evil.csv', 'fallback.csv', 'csv');
    expect(safe).not.toContain('/');
    expect(safe).not.toContain('\\');
    expect(safe.endsWith('.csv')).toBe(true);
  });
});

describe('sheet-name sanitization', () => {
  it('replaces forbidden characters [ ] : * ? / \ with dashes', () => {
    const out = sanitizeSheetNameInput('Sales[2026]:Q1*?/\\');
    expect(out).not.toMatch(/[\[\]:*?/\\]/);
    expect(out.startsWith('Sales-2026')).toBe(true);
  });

  it('trims, collapses whitespace and removes edge apostrophes', () => {
    expect(sanitizeSheetNameInput('  销售   数据  ')).toBe('销售 数据');
    expect(sanitizeSheetNameInput("'Sales'")).toBe('Sales');
    expect(sanitizeSheetNameInput('a\nb\tc')).toBe('a b c');
    expect(sanitizeSheetNameInput('a\u0000b')).toBe('a b');
  });

  it('caps at 31 characters counted by code point', () => {
    expect(sanitizeSheetNameInput('a'.repeat(40))).toBe('a'.repeat(31));
    expect(sanitizeSheetNameInput('数'.repeat(40))).toBe('数'.repeat(31));
    expect(sheetNameCharCount(sanitizeSheetNameInput('😀'.repeat(35)))).toBe(31);
    expect(sheetNameCharCount('数据')).toBe(2);
    expect(sheetNameCharCount('😀')).toBe(1);
  });

  it('allows an empty editing value but resolves it to Data at export time', () => {
    expect(sanitizeSheetNameInput('')).toBe('');
    expect(sanitizeSheetNameInput('   ')).toBe('');
    expect(sanitizeSheetName('')).toBe(DEFAULT_SHEET_NAME);
    expect(sanitizeSheetName('   ')).toBe(DEFAULT_SHEET_NAME);
    expect(sanitizeSheetName('销售明细')).toBe('销售明细');
  });
});

describe('live sheet-name sanitization (typing-friendly)', () => {
  it('replaces forbidden characters and caps length, but preserves interior/trailing spaces', () => {
    expect(sanitizeSheetNameLive('Sales[2026]:Q1')).toBe('Sales-2026--Q1');
    expect(sanitizeSheetNameLive('Sales ')).toBe('Sales ');
    expect(sanitizeSheetNameLive('Sales 2026')).toBe('Sales 2026');
    expect(sanitizeSheetNameLive('a'.repeat(40))).toBe('a'.repeat(31));
    expect(sanitizeSheetNameLive("'Sales")).toBe("'Sales");
    expect(sanitizeSheetNameLive('a\nb')).toBe('a b');
    expect(Array.from(sanitizeSheetNameLive('😀'.repeat(35)))).toHaveLength(31);
  });

  it('reports only live-fixed problems (illegal chars, control chars, length)', () => {
    expect(sheetLiveSanitizationHint('Sales[2026]')).toContain('Illegal characters');
    expect(sheetLiveSanitizationHint('a'.repeat(32))).toContain('Truncated');
    expect(sheetLiveSanitizationHint('a\nb')).toContain('Line breaks');
    expect(sheetLiveSanitizationHint('Sales ')).toBeNull();
    expect(sheetLiveSanitizationHint("'Sales'")).toBeNull();
    expect(sheetLiveSanitizationHint('')).toBeNull();
  });
});

describe('validateSheetName', () => {
  it('accepts valid names, including exactly 31 characters', () => {
    expect(validateSheetName('数据')).toBeNull();
    expect(validateSheetName('Sales 2026')).toBeNull();
    expect(validateSheetName('a'.repeat(31))).toBeNull();
  });

  it('reports empty, too long, forbidden, quoted and multiline names', () => {
    expect(validateSheetName('')).toContain("can't be empty");
    expect(validateSheetName('   ')).toContain("can't be empty");
    expect(validateSheetName('a'.repeat(32))).toContain('31');
    expect(validateSheetName('bad[name]')).toContain("can't contain");
    expect(validateSheetName('bad:name')).toContain("can't contain");
    expect(validateSheetName('bad?name')).toContain("can't contain");
    expect(validateSheetName("'quoted'")).toContain('single quote');
    expect(validateSheetName('line\nbreak')).toContain('control characters');
  });
});

describe('sheetSanitizationHint', () => {
  it('is null when nothing needed changing', () => {
    expect(sheetSanitizationHint('')).toBeNull();
    expect(sheetSanitizationHint('Sales 2026')).toBeNull();
    expect(sheetSanitizationHint('销售数据')).toBeNull();
  });

  it('explains each kind of normalization', () => {
    expect(sheetSanitizationHint('Sales[2026]')).toContain('Illegal characters');
    expect(sheetSanitizationHint('a'.repeat(32))).toContain('Truncated');
    expect(sheetSanitizationHint("'Sales'")).toContain('single quotes');
    expect(sheetSanitizationHint(' Sales')).toContain('Leading and trailing whitespace');
    expect(sheetSanitizationHint('Sales  2026')).toContain('Consecutive spaces');
    expect(sheetSanitizationHint('a\nb')).toContain('Line breaks');
  });
});

describe('XLSX row limit', () => {
  it('truncates only when strictly above 1,048,576 rows', () => {
    expect(xlsxTruncates(0)).toBe(false);
    expect(xlsxTruncates(1_048_576)).toBe(false);
    expect(xlsxTruncates(1_048_577)).toBe(true);
    expect(xlsxTruncates(2_500_000)).toBe(true);
  });

  it('computes the effective export row count per format', () => {
    expect(effectiveExportRows(2_500_000, 'xlsx')).toBe(XLSX_MAX_ROWS);
    expect(effectiveExportRows(1_048_576, 'xlsx')).toBe(1_048_576);
    expect(effectiveExportRows(2_500_000, 'csv')).toBe(2_500_000);
    expect(effectiveExportRows(2_500_000, 'parquet')).toBe(2_500_000);
    expect(effectiveExportRows(2_500_000, 'jsonl')).toBe(2_500_000);
    expect(effectiveExportRows(-10, 'csv')).toBe(0);
    expect(effectiveExportRows(Number.NaN, 'xlsx')).toBe(0);
    expect(effectiveExportRows(12.9, 'csv')).toBe(12);
  });
});

describe('summarizeExportScope', () => {
  const filterStep = (id: string, disabled = false): PipelineStep => ({
    id, type: 'filter', column: 'amount', operator: 'gt', value: '100', disabled,
  });
  const trimStep: PipelineStep = { id: 'trim', type: 'trim', columns: ['name'] };
  const filters: QuickFilter[] = [
    { id: 'q1', column: 'region', operator: 'eq', value: 'East China' },
    { id: 'q2', column: 'status', operator: 'is_not_null' },
  ];

  it('describes the automatic cleaning pipeline, filters and sort', () => {
    const summary = summarizeExportScope({
      customSql: null,
      pipelineSteps: [filterStep('f1'), filterStep('f2', true), trimStep],
      quickFilters: filters,
      sort: { column: 'amount', direction: 'desc' },
      rowCount: 1200,
      columnCount: 7,
    });
    expect(summary.mode).toBe('pipeline');
    expect(summary.modeLabel).toBe('Auto-clean pipeline');
    expect(summary.filterCount).toBe(3);
    expect(summary.filterLabel).toBe('3');
    expect(summary.sortLabel).toBe('amount · Descending');
    expect(summary.rowCount).toBe(1200);
    expect(summary.columnCount).toBe(7);
    expect(summary.scopeNote).toBe(EXPORT_SCOPE_NOTE);
  });

  it('reports zero filters and no sort', () => {
    const summary = summarizeExportScope({
      customSql: null,
      pipelineSteps: [trimStep],
      quickFilters: [],
      sort: null,
      rowCount: 42,
      columnCount: 3,
    });
    expect(summary.filterCount).toBe(0);
    expect(summary.filterLabel).toBe('0');
    expect(summary.sortLabel).toBe('Not sorted');
    expect(summary.scopeNote).toBe('Export scope = all data after the current cleaning, filters, and sort');
  });

  it('switches to manual SQL mode when customSql is set', () => {
    const summary = summarizeExportScope({
      customSql: 'SELECT * FROM ds WHERE amount > 100 ORDER BY id',
      pipelineSteps: [filterStep('f1')],
      quickFilters: filters,
      sort: { column: 'amount', direction: 'asc' },
      rowCount: 12,
      columnCount: 4,
    });
    expect(summary.mode).toBe('sql');
    expect(summary.modeLabel).toBe('Manual SQL');
    expect(summary.filterCount).toBeNull();
    expect(summary.filterLabel).toBe('Inline SQL');
    expect(summary.sortLabel).toBe('Inline SQL');
  });

  it('ignores whitespace-only custom SQL', () => {
    const summary = summarizeExportScope({
      customSql: '   ',
      pipelineSteps: [],
      quickFilters: filters,
      sort: { column: 'name', direction: 'asc' },
      rowCount: 5,
      columnCount: 2,
    });
    expect(summary.mode).toBe('pipeline');
    expect(summary.filterCount).toBe(2);
    expect(summary.sortLabel).toBe('name · Ascending');
  });
});

describe('formatNumber', () => {
  it('adds thousands separators and handles non-finite values', () => {
    expect(formatNumber(0)).toBe('0');
    expect(formatNumber(999)).toBe('999');
    expect(formatNumber(1000)).toBe('1,000');
    expect(formatNumber(1_048_576)).toBe('1,048,576');
    expect(formatNumber(1_234_567_890)).toBe('1,234,567,890');
    expect(formatNumber(-1234567)).toBe('-1,234,567');
    expect(formatNumber(Number.NaN)).toBe('0');
    expect(formatNumber(Number.POSITIVE_INFINITY)).toBe('0');
    expect(formatNumber(12.9)).toBe('12');
  });
});

describe('formatBytes', () => {
  it('formats binary sizes with sensible precision', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(-10)).toBe('0 B');
    expect(formatBytes(Number.NaN)).toBe('0 B');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1023)).toBe('1023 B');
    expect(formatBytes(1024)).toBe('1 KB');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(10 * 1024)).toBe('10 KB');
    expect(formatBytes(1024 ** 2)).toBe('1 MB');
    expect(formatBytes(1.5 * 1024 ** 2)).toBe('1.5 MB');
    expect(formatBytes(100 * 1024 ** 2)).toBe('100 MB');
    expect(formatBytes(1024 ** 3)).toBe('1 GB');
  });
});

describe('formatDuration', () => {
  it('formats milliseconds, seconds and minutes', () => {
    expect(formatDuration(0)).toBe('0 ms');
    expect(formatDuration(-5)).toBe('0 ms');
    expect(formatDuration(Number.NaN)).toBe('0 ms');
    expect(formatDuration(420)).toBe('420 ms');
    expect(formatDuration(999)).toBe('999 ms');
    expect(formatDuration(1000)).toBe('1 s');
    expect(formatDuration(1234)).toBe('1.2 s');
    expect(formatDuration(12345)).toBe('12 s');
    expect(formatDuration(59_999)).toBe('1 min 00 s');
    expect(formatDuration(60_000)).toBe('1 min 00 s');
    expect(formatDuration(65_432)).toBe('1 min 05 s');
  });
});

describe('formatHistoryTime / formatFullDateTime', () => {
  const now = new Date(2026, 11, 28, 20, 0, 0).getTime();

  it('shows month/day + time for the same year and the date for older years', () => {
    expect(formatHistoryTime(new Date(2026, 11, 28, 14, 5, 9).getTime(), now)).toBe('12/28 14:05');
    expect(formatHistoryTime(new Date(2026, 0, 9, 8, 7, 0).getTime(), now)).toBe('01/09 08:07');
    expect(formatHistoryTime(new Date(2025, 0, 9, 8, 7, 0).getTime(), now)).toBe('2025/01/09');
  });

  it('handles invalid timestamps', () => {
    expect(formatHistoryTime(0, now)).toBe('—');
    expect(formatHistoryTime(Number.NaN, now)).toBe('—');
  });

  it('formats a full timestamp for tooltips', () => {
    expect(formatFullDateTime(new Date(2026, 11, 28, 14, 5, 9).getTime())).toBe('2026/12/28 14:05:09');
    expect(formatFullDateTime(0)).toBe('—');
    expect(formatFullDateTime(Number.NaN)).toBe('—');
  });
});

// File metadata, wildcard and import-grouping helpers — owned by xlsx agent.
// Pure functions; no DOM access, safe to unit-test in Node.
import type { SourceFormat } from '../types';

/** Human-readable format names for badges and summaries. */
export const SOURCE_FORMAT_LABELS: Record<SourceFormat, string> = {
  csv: 'CSV',
  tsv: 'TSV',
  parquet: 'Parquet',
  json: 'JSON',
  jsonl: 'JSONL',
  xlsx: 'Excel (XLSX)',
};

/** Alias for callers that use the shorter name from the task brief. */
export const FORMAT_LABELS: Record<SourceFormat, string> = SOURCE_FORMAT_LABELS;

/** Extensions offered by the file picker (lower-case, with leading dot). */
export const ACCEPTED_EXTENSIONS: string[] = [
  '.csv',
  '.tsv',
  '.parquet',
  '.json',
  '.jsonl',
  '.ndjson',
  '.xlsx',
];

const EXTENSION_FORMATS: Record<string, SourceFormat> = {
  '.csv': 'csv',
  '.tsv': 'tsv',
  '.tab': 'tsv',
  '.parquet': 'parquet',
  '.json': 'json',
  '.jsonl': 'jsonl',
  '.ndjson': 'jsonl',
  '.xlsx': 'xlsx',
};

function baseNameOf(name: string): string {
  const slash = Math.max(name.lastIndexOf('/'), name.lastIndexOf('\\'));
  return slash >= 0 ? name.slice(slash + 1) : name;
}

/**
 * Lower-cased extension including the leading dot, or '' when the name has no
 * real extension. Dotfiles such as '.env' and trailing-dot names yield ''.
 */
export function extensionOf(name: string): string {
  const source = typeof name === 'string' ? name : '';
  const base = baseNameOf(source);
  const dot = base.lastIndexOf('.');
  if (dot <= 0 || dot === base.length - 1) return '';
  return base.slice(dot).toLowerCase();
}

/** Remove the final extension from a file name/path, preserving directory text and case. */
export function stripExtension(name: string): string {
  const source = typeof name === 'string' ? name : '';
  const slash = Math.max(source.lastIndexOf('/'), source.lastIndexOf('\\'));
  const dot = source.lastIndexOf('.');
  if (dot <= slash + 1) return source;
  return source.slice(0, dot);
}

/** Detect the supported source format from a file name; null for .xls and unknown extensions. */
export function detectFormatFromName(name: string): SourceFormat | null {
  if (typeof name !== 'string') return null;
  return EXTENSION_FORMATS[extensionOf(name.trim())] ?? null;
}

/** True for spreadsheet files saved in the legacy binary .xls format. */
export function isLegacyXls(name: string): boolean {
  return typeof name === 'string' && extensionOf(name.trim()) === '.xls';
}

const BYTE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];

function trimFixedZeros(fixed: string): string {
  if (fixed.indexOf('.') === -1) return fixed;
  return fixed.replace(/\.?0+$/, '');
}

/**
 * Format a byte count with binary (1024) units, e.g. 640 KB or 1.2 MB.
 * Trailing zeros are trimmed; digits defaults to 1 (clamped to 0..4).
 */
export function formatBytes(bytes: number, digits = 1): string {
  if (!Number.isFinite(bytes)) return '0 B';
  const negative = bytes < 0;
  let value = Math.abs(bytes);
  let unit = 0;
  while (value >= 1024 && unit < BYTE_UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const sign = negative ? '-' : '';
  if (unit === 0) return sign + String(Math.round(value)) + ' B';
  const precision = Number.isFinite(digits) ? Math.min(4, Math.max(0, Math.trunc(digits))) : 1;
  let fixed = value.toFixed(precision);
  if (Number(fixed) >= 1024 && unit < BYTE_UNITS.length - 1) {
    value /= 1024;
    unit += 1;
    fixed = value.toFixed(precision);
  }
  return sign + trimFixedZeros(fixed) + ' ' + BYTE_UNITS[unit];
}

/** Group digits with commas, e.g. 120000 -> "120,000". Non-finite values become "0". */
export function formatCount(n: number): string {
  if (!Number.isFinite(n)) return '0';
  const rounded = Math.round(n);
  const sign = rounded < 0 ? '-' : '';
  const digits = String(Math.abs(rounded));
  return sign + digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

function compactFixed(value: number, digits: number): string {
  return trimFixedZeros(value.toFixed(digits));
}

/**
 * Compact count for large numbers: 12K, 120K, 1.2M, 1.23B.
 * Values below 10,000 fall back to grouped digits (e.g. 9,999).
 */
export function formatCompactCount(n: number): string {
  if (!Number.isFinite(n)) return '0';
  const sign = n < 0 ? '-' : '';
  const abs = Math.abs(n);
  if (abs < 10_000) return sign + formatCount(Math.round(abs));
  if (abs < 1_000_000) return sign + compactFixed(abs / 1_000, 1) + 'K';
  if (abs < 1_000_000_000) return sign + compactFixed(abs / 1_000_000, 2) + 'M';
  return sign + compactFixed(abs / 1_000_000_000, 2) + 'B';
}

// ── Wildcards ────────────────────────────────────────────────────────────────

const PREFIX_BOUNDARIES_FULL = '_- .(（';
const SUFFIX_BOUNDARIES = '_- .';

function isPrefixBoundary(ch: string): boolean {
  return PREFIX_BOUNDARIES_FULL.indexOf(ch) !== -1;
}

function isSuffixBoundary(ch: string): boolean {
  return SUFFIX_BOUNDARIES.indexOf(ch) !== -1;
}

/**
 * Suggest a readable, match-all wildcard for a set of file names.
 * - One file: the original name.
 * - Several files: shared prefix + '*' + shared suffix, trimming a partial
 *   trailing token at a separator for readability
 *   (orders_2025Q1/Q2/Q3.csv -> orders_*.csv).
 * Every input name is guaranteed to match the result via matchWildcard().
 */
export function suggestWildcard(fileNames: string[]): string {
  const names = Array.isArray(fileNames) ? fileNames.filter((name): name is string => typeof name === 'string') : [];
  if (names.length === 0) return '*';
  if (names.length === 1) return names[0];

  let minLength = names[0].length;
  for (let i = 1; i < names.length; i++) {
    if (names[i].length < minLength) minLength = names[i].length;
  }

  // Longest common prefix (never longer than the shortest name).
  let prefixLength = 0;
  for (let i = 0; i < minLength; i++) {
    const ch = names[0].charAt(i);
    let same = true;
    for (let j = 1; j < names.length; j++) {
      if (names[j].charAt(i) !== ch) {
        same = false;
        break;
      }
    }
    if (!same) break;
    prefixLength = i + 1;
  }

  let allIdentical = prefixLength === minLength;
  if (allIdentical) {
    for (const name of names) {
      if (name.length !== minLength) {
        allIdentical = false;
        break;
      }
    }
  }
  if (allIdentical) return names[0];

  const prefixRaw = names[0].slice(0, prefixLength);
  let prefix = prefixRaw;
  for (let i = prefixRaw.length - 1; i >= 0; i--) {
    if (isPrefixBoundary(prefixRaw.charAt(i))) {
      prefix = prefixRaw.slice(0, i + 1);
      break;
    }
  }

  // Longest common suffix, limited so it cannot overlap the prefix of the shortest name.
  let suffixLength = 0;
  const maxSuffix = minLength - prefixLength;
  for (let i = 0; i < maxSuffix; i++) {
    const ch = names[0].charAt(names[0].length - 1 - i);
    let same = true;
    for (let j = 1; j < names.length; j++) {
      if (names[j].charAt(names[j].length - 1 - i) !== ch) {
        same = false;
        break;
      }
    }
    if (!same) break;
    suffixLength = i + 1;
  }
  let suffix = suffixLength > 0 ? names[0].slice(names[0].length - suffixLength) : '';
  // If the shared suffix starts mid-token, cut it forward to the first separator.
  for (let i = 0; i < suffix.length; i++) {
    if (isSuffixBoundary(suffix.charAt(i))) {
      suffix = suffix.slice(i);
      break;
    }
  }

  return prefix + '*' + suffix;
}

/**
 * Compile a shell-style wildcard to a RegExp: '*' = any run, '?' = any single
 * character, everything else literal. Case-insensitive and full-string matched.
 */
export function wildcardToRegExp(pattern: string, flags?: string): RegExp {
  const source = typeof pattern === 'string' ? pattern : String(pattern ?? '');
  let body = '';
  for (const ch of source) {
    if (ch === '*') {
      body += '[\\s\\S]*';
    } else if (ch === '?') {
      body += '[\\s\\S]';
    } else {
      body += ch.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
    }
  }
  let finalFlags = flags ?? 'i';
  if (finalFlags.indexOf('i') === -1) finalFlags += 'i';
  return new RegExp('^' + body + '$(?![\\s\\S])', finalFlags);
}

/** True when name matches the wildcard pattern (case-insensitive, whole name). */
export function matchWildcard(pattern: string, name: string): boolean {
  return wildcardToRegExp(pattern).test(name);
}

// ── Import grouping ──────────────────────────────────────────────────────────

export interface ImportGroup {
  id: string;
  format: SourceFormat;
  pattern: string;
  files: File[];
  totalBytes: number;
}

/**
 * Group importable files by detected format (one group per format, in order of
 * first appearance). Each group gets a wildcard that matches all of its names.
 * Files with an unknown extension or legacy .xls are skipped — surface them in
 * the UI via isLegacyXls()/detectFormatFromName() before calling this helper.
 */
export function buildImportGroups(files: File[]): ImportGroup[] {
  const buckets = new Map<SourceFormat, File[]>();
  for (const file of Array.isArray(files) ? files : []) {
    if (!file || typeof file.name !== 'string') continue;
    const format = detectFormatFromName(file.name);
    if (!format) continue;
    let bucket = buckets.get(format);
    if (!bucket) {
      bucket = [];
      buckets.set(format, bucket);
    }
    bucket.push(file);
  }
  const groups: ImportGroup[] = [];
  for (const [format, bucket] of buckets) {
    let totalBytes = 0;
    for (const file of bucket) {
      const size = Number(file.size);
      if (Number.isFinite(size) && size > 0) totalBytes += size;
    }
    groups.push({
      id: 'import-' + format,
      format,
      pattern: suggestWildcard(bucket.map((file) => file.name)),
      files: bucket,
      totalBytes,
    });
  }
  return groups;
}

// ── Identifier / naming helpers ──────────────────────────────────────────────

/**
 * Build a safe unquoted DuckDB identifier base name:
 * - ASCII letters/digits/underscore are kept; every other character (including
 *   non-ASCII) becomes an underscore separator, so purely non-ASCII or empty
 *   input falls back to "data".
 * - Runs of underscores collapse and outer underscores are trimmed.
 * - A leading digit is prefixed with "data_".
 * - The result is limited to 40 characters.
 */
export function sanitizeTableName(input: string): string {
  const source = typeof input === 'string' ? input : '';
  // NFKD folds full-width ASCII and accented Latin letters to plain ASCII first;
  // anything still non-ASCII (e.g. CJK) becomes a separator.
  let name = source
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9_]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (!name) return 'data';
  if (/^[0-9]/.test(name)) name = 'data_' + name;
  if (name.length > 40) name = name.slice(0, 40).replace(/_+$/g, '');
  return name || 'data';
}

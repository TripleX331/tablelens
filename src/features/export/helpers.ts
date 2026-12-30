// Pure helpers for the export & delivery page.
// Everything here is framework-free and unit-tested in helpers.test.ts.
import type { ExportFormat, PipelineStep, QuickFilter, SortState } from '../../types';

export const XLSX_MAX_ROWS = 1_048_576;
export const DEFAULT_EXPORT_PREFIX = 'tablelens-export';
export const DEFAULT_SHEET_NAME = 'Data';
export const SHEET_NAME_MAX_LENGTH = 31;
export const REJECTED_REPORT_FILENAME = 'rejected_rows.csv';
export const EXPORT_SCOPE_NOTE = 'Export scope = all data after the current cleaning, filters, and sort';
export const DOWNLOAD_URL_REVOKE_DELAY_MS = 30_000;

export const EXPORT_FORMATS: readonly ExportFormat[] = ['csv', 'parquet', 'jsonl', 'xlsx'];

export const EXPORT_FORMAT_LABELS: Record<ExportFormat, string> = {
  csv: 'CSV',
  parquet: 'Parquet',
  jsonl: 'JSONL',
  xlsx: 'XLSX',
};

export const EXPORT_EXTENSIONS: Record<ExportFormat, string> = {
  csv: '.csv',
  parquet: '.parquet',
  jsonl: '.jsonl',
  xlsx: '.xlsx',
};

export type ExportDelimiter = ',' | '\t' | ';' | '|';
export type ExportCompression = 'zstd' | 'snappy' | 'gzip' | 'none';

export interface DelimiterOption {
  value: ExportDelimiter;
  label: string;
  display: string;
}

export const DELIMITER_OPTIONS: readonly DelimiterOption[] = [
  { value: ',', label: 'Comma', display: ',' },
  { value: '\t', label: 'Tab', display: '\\t' },
  { value: ';', label: 'Semicolon', display: ';' },
  { value: '|', label: 'Pipe', display: '|' },
];

export interface CompressionOption {
  value: ExportCompression;
  label: string;
}

export const COMPRESSION_OPTIONS: readonly CompressionOption[] = [
  { value: 'zstd', label: 'Zstandard (recommended)' },
  { value: 'snappy', label: 'Snappy (faster)' },
  { value: 'gzip', label: 'Gzip (widely compatible)' },
  { value: 'none', label: 'No compression' },
];

// ── Filenames ────────────────────────────────────────────────────────────────

const SOURCE_EXTENSIONS = new Set([
  'csv', 'tsv', 'txt', 'parquet', 'pq', 'json', 'jsonl', 'ndjson', 'xlsx', 'xls', 'xlsm',
]);

const FILENAME_FORBIDDEN_RE = /[\\/:*?"<>|\u0000-\u001f\u007f]/g;
const EXPORT_EXTENSION_RE = /\.(?:csv|parquet|jsonl|xlsx)$/i;
const MAX_FILENAME_STEM_LENGTH = 160;

function trimTrailingDotsAndSpaces(value: string): string {
  return value.replace(/[. ]+$/g, '');
}

/** Remove a known data-source extension from a dataset name (e.g. `orders.csv` → `orders`). */
export function stripSourceExtension(name: string): string {
  const trimmed = name.trim();
  const dot = trimmed.lastIndexOf('.');
  if (dot <= 0 || dot === trimmed.length - 1) return trimmed;
  const ext = trimmed.slice(dot + 1).toLowerCase();
  return SOURCE_EXTENSIONS.has(ext) ? trimmed.slice(0, dot) : trimmed;
}

/** Strip any trailing export extension (`.csv`, `.parquet`, `.jsonl`, `.xlsx`), repeatedly. */
export function stripExportExtension(name: string): string {
  let current = name;
  while (EXPORT_EXTENSION_RE.test(current)) {
    current = current.replace(EXPORT_EXTENSION_RE, '');
  }
  return current;
}

/**
 * Make a user-typed filename stem safe across platforms:
 * illegal characters [\\/:*?"<>|] → "-", control chars → "-", whitespace collapsed,
 * leading/trailing spaces removed and Windows-problematic trailing dots removed.
 */
export function sanitizeFilenameStem(input: string): string {
  const replaced = input
    .replace(FILENAME_FORBIDDEN_RE, '-')
    .replace(/\s+/g, ' ')
    .trim();
  const capped = Array.from(trimTrailingDotsAndSpaces(replaced))
    .slice(0, MAX_FILENAME_STEM_LENGTH)
    .join('');
  return trimTrailingDotsAndSpaces(capped);
}

/**
 * Light sanitization while typing: only replace illegal / control characters and keep
 * trailing spaces and extension text so the user can fill in multi-word names naturally.
 * Full normalization (trim, extension stripping, fallback) happens on blur and export.
 */
export function sanitizeFilenameInputLive(input: string): string {
  return input.replace(FILENAME_FORBIDDEN_RE, '-');
}

/**
 * Normalize a filename prefix typed by the user: sanitize and drop a trailing
 * known export extension so switching formats never produces `report.csv.xlsx`.
 */
export function normalizeFilenamePrefix(input: string): string {
  return sanitizeFilenameStem(stripExportExtension(sanitizeFilenameStem(input)));
}

/** Resolve the prefix actually used for a file; empty input falls back to `tablelens-export`. */
export function resolveFilenamePrefix(prefix: string): string {
  return normalizeFilenamePrefix(prefix) || DEFAULT_EXPORT_PREFIX;
}

/** Prefix + the automatic extension of the chosen format. */
export function buildExportFilename(prefix: string, format: ExportFormat): string {
  return resolveFilenamePrefix(prefix) + EXPORT_EXTENSIONS[format];
}

/** Default prefix from a dataset name: strip extension, sanitize, append `-export`. */
export function defaultFilenamePrefix(datasetName: string | null | undefined): string {
  const stripped = stripSourceExtension((datasetName ?? '').trim());
  const safe = sanitizeFilenameStem(stripped);
  if (!safe) return DEFAULT_EXPORT_PREFIX;
  return sanitizeFilenameStem(safe + '-export') || DEFAULT_EXPORT_PREFIX;
}

/** Guarantee a filename ends with exactly the extension of the chosen format. */
export function ensureExtension(filename: string, format: ExportFormat): string {
  const safe = sanitizeFilenameStem(filename);
  const stem = sanitizeFilenameStem(stripExportExtension(safe));
  return (stem || DEFAULT_EXPORT_PREFIX) + EXPORT_EXTENSIONS[format];
}

/**
 * Prefer the engine-returned filename, fall back to the requested name, and always
 * normalize the extension + illegal characters before handing it to the browser.
 */
export function resolveDownloadFilename(
  engineFilename: string | null | undefined,
  fallbackFilename: string,
  format: ExportFormat,
): string {
  const candidate = (engineFilename ?? '').trim() || (fallbackFilename ?? '').trim();
  return ensureExtension(candidate, format);
}

// ── Sheet names ──────────────────────────────────────────────────────────────

const SHEET_FORBIDDEN_RE = /[\[\]:*?/\\]/;
const SHEET_FORBIDDEN_GLOBAL_RE = /[\[\]:*?/\\]/g;
const SHEET_CONTROL_RE = /[\u0000-\u001f\u007f]/g;
const SHEET_EDGE_APOSTROPHE_RE = /^'+|'+$/g;
const SHEET_WHITESPACE_RE = /\s+/g;

/**
 * Live-sanitize a sheet name while typing: forbidden characters [ ] : * ? / \ become "-",
 * control chars are cleaned, whitespace is normalized and the name is capped at 31 chars.
 * May return an empty string while the user is editing; use sanitizeSheetName at export time.
 */
export function sanitizeSheetNameInput(input: string): string {
  const cleaned = input
    .replace(SHEET_CONTROL_RE, ' ')
    .replace(SHEET_FORBIDDEN_GLOBAL_RE, '-')
    .replace(SHEET_WHITESPACE_RE, ' ')
    .trim()
    .replace(SHEET_EDGE_APOSTROPHE_RE, '');
  const capped = Array.from(cleaned).slice(0, SHEET_NAME_MAX_LENGTH).join('');
  return capped.trim().replace(SHEET_EDGE_APOSTROPHE_RE, '');
}

/**
 * Light sanitization while typing: replace forbidden / control characters and cap at 31
 * code points, but keep trailing spaces so multi-word names can be typed character by character.
 * Trimming, whitespace collapsing and edge-apostrophe removal happen on blur / export.
 */
export function sanitizeSheetNameLive(input: string): string {
  return Array.from(
    input
      .replace(SHEET_CONTROL_RE, ' ')
      .replace(SHEET_FORBIDDEN_GLOBAL_RE, '-'),
  )
    .slice(0, SHEET_NAME_MAX_LENGTH)
    .join('');
}

/** Resolve a valid, non-empty sheet name (used for the export request and on blur). */
export function sanitizeSheetName(input: string): string {
  return sanitizeSheetNameInput(input) || DEFAULT_SHEET_NAME;
}

export function sheetNameCharCount(input: string): number {
  return Array.from(input).length;
}

/** Validate a raw sheet name; returns an English message or null when valid. */
export function validateSheetName(input: string): string | null {
  if (!input.trim()) return `Sheet name can't be empty; "${DEFAULT_SHEET_NAME}" will be used`;
  if (Array.from(input).length > SHEET_NAME_MAX_LENGTH) {
    return `Sheet names can be at most ${SHEET_NAME_MAX_LENGTH} characters`;
  }
  if (SHEET_FORBIDDEN_RE.test(input)) return "Sheet name can't contain [ ] : * ? / \\ or similar characters";
  if (/^'+|'+$/.test(input.trim())) return "Sheet name can't start or end with a single quote";
  if (/[\u0000-\u001f\u007f]/.test(input)) return "Sheet name can't contain line breaks or control characters";
  return null;
}

/** Explain what sanitization changed for a raw sheet-name input, or null when nothing was changed. */
export function sheetSanitizationHint(raw: string): string | null {
  if (!raw) return null;
  const notes: string[] = [];
  if (/[\[\]:*?/\\]/.test(raw)) notes.push('Illegal characters [ ] : * ? / \\ replaced with -');
  if (/[\u0000-\u001f\u007f]/.test(raw)) notes.push('Line breaks and control characters removed');
  if (/^'+|'+$/.test(raw.trim())) notes.push('Leading and trailing single quotes removed');
  if (Array.from(raw).length > SHEET_NAME_MAX_LENGTH) notes.push('Truncated to 31 characters');
  if (/^\s|\s$/.test(raw)) notes.push('Leading and trailing whitespace removed');
  if (/\s{2,}/.test(raw)) notes.push('Consecutive spaces collapsed');
  return notes.length > 0 ? notes.join('; ') : null;
}

/** Hint for changes that happen live while typing (illegal chars, control chars, truncation). */
export function sheetLiveSanitizationHint(raw: string): string | null {
  if (!raw) return null;
  const notes: string[] = [];
  if (/[\[\]:*?/\\]/.test(raw)) notes.push('Illegal characters [ ] : * ? / \\ replaced with -');
  if (/[\u0000-\u001f\u007f]/.test(raw)) notes.push('Line breaks and control characters removed');
  if (Array.from(raw).length > SHEET_NAME_MAX_LENGTH) notes.push('Truncated to 31 characters');
  return notes.length > 0 ? notes.join('; ') : null;
}

// ── XLSX row limit ───────────────────────────────────────────────────────────

export function xlsxTruncates(rowCount: number): boolean {
  return rowCount > XLSX_MAX_ROWS;
}

export function effectiveExportRows(rowCount: number, format: ExportFormat): number {
  const safe = Number.isFinite(rowCount) ? Math.max(0, Math.trunc(rowCount)) : 0;
  return format === 'xlsx' ? Math.min(safe, XLSX_MAX_ROWS) : safe;
}

// ── Scope summary ────────────────────────────────────────────────────────────

export interface ExportScopeInput {
  customSql: string | null;
  pipelineSteps: PipelineStep[];
  quickFilters: QuickFilter[];
  sort: SortState | null;
  rowCount: number;
  columnCount: number;
}

export interface ExportScopeSummary {
  mode: 'pipeline' | 'sql';
  modeLabel: string;
  /** null when a manual SQL overrides pipeline/quick filters and the count is decided inside the SQL. */
  filterCount: number | null;
  filterLabel: string;
  sortLabel: string;
  rowCount: number;
  columnCount: number;
  scopeNote: string;
}

export function summarizeExportScope(input: ExportScopeInput): ExportScopeSummary {
  const manualSql = Boolean(input.customSql && input.customSql.trim());
  if (manualSql) {
    return {
      mode: 'sql',
      modeLabel: 'Manual SQL',
      filterCount: null,
      filterLabel: 'Inline SQL',
      sortLabel: 'Inline SQL',
      rowCount: input.rowCount,
      columnCount: input.columnCount,
      scopeNote: EXPORT_SCOPE_NOTE,
    };
  }
  const pipelineFilterCount = input.pipelineSteps.filter(
    (step) => !step.disabled && step.type === 'filter',
  ).length;
  const filterCount = input.quickFilters.length + pipelineFilterCount;
  const sortLabel = input.sort
    ? `${input.sort.column} · ${input.sort.direction === 'asc' ? 'Ascending' : 'Descending'}`
    : 'Not sorted';
  return {
    mode: 'pipeline',
    modeLabel: 'Auto-clean pipeline',
    filterCount,
    filterLabel: `${filterCount}`,
    sortLabel,
    rowCount: input.rowCount,
    columnCount: input.columnCount,
    scopeNote: EXPORT_SCOPE_NOTE,
  };
}

// ── Formatting ───────────────────────────────────────────────────────────────

/** 1234567 → "1,234,567" (row counts only; non-finite values become "0"). */
export function formatNumber(value: number): string {
  if (!Number.isFinite(value)) return '0';
  const safe = Math.trunc(value);
  const sign = safe < 0 ? '-' : '';
  return sign + String(Math.abs(safe)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** Binary size formatting: 1536 → "1.5 KB", 1048576 → "1 MB". */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  const exponent = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  if (exponent <= 0) return `${Math.round(bytes)} B`;
  const value = bytes / 1024 ** exponent;
  const text = value >= 100 ? value.toFixed(0) : value.toFixed(1).replace(/\.0$/, '');
  return `${text} ${units[exponent]}`;
}

/** 420 → "420 ms", 1234 → "1.2 s", 65432 → "1 min 05 s". */
export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0 ms';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const totalSeconds = ms / 1000;
  if (totalSeconds < 60) {
    const rounded = totalSeconds < 10 ? Number(totalSeconds.toFixed(1)) : Math.round(totalSeconds);
    if (rounded < 60) return `${rounded} s`;
  }
  const total = Math.round(totalSeconds);
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes} min ${String(seconds).padStart(2, '0')} s`;
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

/** Compact timestamp for history rows: "12/28 14:05" (same year) or "2025/12/28" (older). */
export function formatHistoryTime(timestamp: number, now: number = Date.now()): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return '—';
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return '—';
  const ref = new Date(now);
  const time = `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  if (date.getFullYear() === ref.getFullYear()) {
    return `${pad2(date.getMonth() + 1)}/${pad2(date.getDate())} ${time}`;
  }
  return `${date.getFullYear()}/${pad2(date.getMonth() + 1)}/${pad2(date.getDate())}`;
}

/** Full timestamp for `title` attributes: "2026/12/28 14:05:09". */
export function formatFullDateTime(timestamp: number): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return '—';
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return '—';
  return `${date.getFullYear()}/${pad2(date.getMonth() + 1)}/${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
}

// ── Browser side effects (download / clipboard) ──────────────────────────────

/**
 * Trigger a browser download for a Blob and revoke its object URL later.
 * The anchor is clicked synchronously so Playwright's `download` event fires reliably;
 * the returned promise resolves after a macrotask, once the browser has picked it up.
 */
export async function triggerBlobDownload(blob: Blob, filename: string): Promise<void> {
  if (typeof document === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    throw new Error("This environment doesn't support browser downloads");
  }
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = filename;
  anchor.rel = 'noopener';
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  try {
    anchor.click();
  } finally {
    window.setTimeout(() => {
      try {
        anchor.remove();
      } catch {
        /* anchor may already be detached */
      }
      try {
        URL.revokeObjectURL(objectUrl);
      } catch {
        /* best effort */
      }
    }, DOWNLOAD_URL_REVOKE_DELAY_MS);
  }
  await new Promise<void>((resolve) => {
    window.setTimeout(resolve, 0);
  });
}

/** Copy text with the async Clipboard API, falling back to a hidden textarea + execCommand. */
export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      /* permission denied or insecure context — try the legacy path */
    }
  }
  if (typeof document === 'undefined') return false;
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', 'true');
    textarea.style.position = 'fixed';
    textarea.style.top = '-1000px';
    textarea.style.left = '-1000px';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();
    textarea.setSelectionRange(0, text.length);
    const ok = typeof document.execCommand === 'function' ? document.execCommand('copy') : false;
    textarea.remove();
    return ok;
  } catch {
    return false;
  }
}

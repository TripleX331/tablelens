// Self-contained formatting helpers for the profile feature.
// Kept inside the feature so the page does not depend on lib/fileMeta landing order.
import type { IssueSeverity, ProfileKind } from '../../types';
import { formatCompactCount, formatCount as formatExactCount } from '../../lib/fileMeta';

function trimFixed(value: number, digits: number): string {
  if (!Number.isFinite(value)) return '—';
  const fixed = value.toFixed(digits);
  return fixed.includes('.') ? fixed.replace(/\.?0+$/, '') : fixed;
}

/** Exact integer with comma thousands separators: 1234567 -> "1,234,567" (shared fileMeta formatting). */
export function formatInt(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '—';
  return formatExactCount(value);
}

/**
 * Compact count via the shared fileMeta helper:
 * 8,400 -> "8,400"; 123,456 -> "123.5K"; 123,456,789 -> "123.46M".
 */
export function formatCount(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '—';
  return formatCompactCount(value);
}

/**
 * Percentage from a 0..1 rate. Tiny non-zero rates read "<0.1%" instead of "0%",
 * and rates just below 100% never round up to a misleading "100%".
 */
export function formatRate(rate: number | null | undefined, digits = 1): string {
  if (rate == null || !Number.isFinite(rate)) return '—';
  const pct = rate * 100;
  if (pct <= 0) return '0%';
  if (pct < 0.1) return '<0.1%';
  if (pct >= 99.95 && pct < 100) return '>99.9%';
  if (pct >= 100) return '100%';
  return trimFixed(pct, digits) + '%';
}

/** Readable number for column statistics: thousands separators, sensible decimals, compact for huge values. */
export function formatNumber(value: number | null | undefined, maxFractionDigits = 2): string {
  if (value == null || !Number.isFinite(value)) return '—';
  if (value === 0) return '0';
  const abs = Math.abs(value);
  if (abs >= 1e8) return formatCount(value);
  if (abs < 1e-6) return value.toExponential(2);
  const digits = abs >= 1 ? maxFractionDigits : Math.max(4, maxFractionDigits);
  return new Intl.NumberFormat('en-US', { maximumFractionDigits: digits }).format(value);
}

/** Display text for arbitrary (usually string) cell values, used for min/max/top values. */
export function formatRawValue(value: string | number | null | undefined): string {
  if (value == null) return '—';
  const text = String(value);
  if (text === '') return '(empty string)';
  return text;
}

/** Exact raw text for a tooltip/title; empty strings stay explicit. */
export function rawTitle(value: string | number | null | undefined): string {
  if (value == null) return '—';
  const text = String(value);
  return text === '' ? '(empty string)' : text;
}

export function formatDuration(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return '—';
  if (ms < 1000) return Math.max(0, Math.round(ms)) + ' ms';
  if (ms < 60_000) return trimFixed(ms / 1000, ms < 10_000 ? 2 : 1) + ' s';
  const totalSeconds = Math.round(ms / 1000);
  return Math.floor(totalSeconds / 60) + ' min ' + (totalSeconds % 60) + ' s';
}

/** Width (0..100) of a missing-rate bar; non-zero rates keep a visible sliver. */
export function missingBarWidth(rate: number | null | undefined): number {
  if (rate == null || !Number.isFinite(rate) || rate <= 0) return 0;
  return Math.min(100, Math.max(rate * 100, 1.5));
}

export const KIND_SHORT: Record<ProfileKind, string> = {
  numeric: 'Numeric',
  temporal: 'Temporal',
  categorical: 'Category',
  boolean: 'Boolean',
  other: 'Other',
};

export const KIND_FULL: Record<ProfileKind, string> = {
  numeric: 'Numeric',
  temporal: 'Temporal',
  categorical: 'Categorical',
  boolean: 'Boolean',
  other: 'Other',
};

export function kindLabel(kind: ProfileKind | null | undefined, short = false): string {
  const key = kind && kind in KIND_SHORT ? kind : 'other';
  return short ? KIND_SHORT[key] : KIND_FULL[key];
}

/** Best-effort kind inference from a SQL type, used for pending rows before the engine answers. */
export function kindFromType(type: string | null | undefined): ProfileKind {
  const base = String(type || '').toUpperCase().replace(/\(.*$/, '').trim();
  if (!base) return 'other';
  if (base === 'BOOL' || base === 'BOOLEAN') return 'boolean';
  if (base === 'DATE' || base === 'TIME' || base === 'TIMESTAMP' || base === 'TIMESTAMPTZ' || base === 'DATETIME' || base.startsWith('TIMESTAMP') || base.startsWith('TIME')) return 'temporal';
  if ([
    'TINYINT', 'SMALLINT', 'INTEGER', 'BIGINT', 'HUGEINT', 'UTINYINT', 'USMALLINT', 'UINTEGER', 'UBIGINT',
    'DECIMAL', 'NUMERIC', 'DOUBLE', 'FLOAT', 'REAL', 'INT', 'INT2', 'INT4', 'INT8', 'FLOAT4', 'FLOAT8',
  ].includes(base)) return 'numeric';
  if (base === 'VARCHAR' || base === 'TEXT' || base === 'STRING' || base === 'CHAR' || base === 'BPCHAR' || base === 'UUID' || base === 'JSON' || base === 'ENUM' || base === 'BLOB') return 'categorical';
  return 'other';
}

const DATASET_FORMAT_LABELS: Record<string, string> = {
  csv: 'CSV',
  tsv: 'TSV',
  parquet: 'Parquet',
  json: 'JSON',
  jsonl: 'JSONL',
  xlsx: 'Excel',
  mixed: 'Mixed',
};

export function formatLabel(format: string | null | undefined): string {
  if (!format) return '';
  return DATASET_FORMAT_LABELS[format] ?? format.toUpperCase();
}

export function severityLabel(severity: IssueSeverity): string {
  if (severity === 'high') return 'Priority';
  if (severity === 'medium') return 'Review';
  return 'Optional';
}

/** Escape a value for use inside a double-quoted CSS attribute selector. */
export function escapeAttrValue(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') return CSS.escape(value);
  return value.replace(/["\\]/g, '\\$&');
}

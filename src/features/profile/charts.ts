// Lightweight chart geometry helpers (no chart library): histogram bins, outlier highlighting,
// quartile positions and sparkline bars. Pure functions so they can be unit-tested.
import type { ColumnProfile, HistogramBin } from '../../types';
import { formatCount, formatRate, formatRawValue } from './format';

export interface HistogramFences {
  low: number;
  high: number;
}

export interface HistogramBinView {
  bin: HistogramBin;
  index: number;
  /** True when the bin lies outside the IQR fences or represents null/empty values. */
  abnormal: boolean;
  nullLike: boolean;
  outlier: boolean;
  percentOfRows: number;
  title: string;
}

export interface HistogramView {
  bins: HistogramBinView[];
  maxCount: number;
  maxBinIndex: number;
  yTicks: Array<{ value: number; ratio: number }>;
  fences: HistogramFences | null;
  hasAbnormal: boolean;
  firstLabel: string;
  lastLabel: string;
}

const NULL_LABEL_RE = /^(空|空值|空字符串|缺失|缺失值|null|NULL|Null|NA|N\/A|\(空\)|（空）|\(空值\)|（空值）|\(null\)|（null）|-|—)$/;

function toFinite(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') {
    const trimmed = value.trim().replace(/,/g, '');
    if (!trimmed) return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/** Parse numeric endpoints from profile min/max (engine may format them as strings). */
export function parseProfileNumber(value: unknown): number | null {
  return toFinite(value);
}

export function computeOutlierFences(profile: Pick<ColumnProfile, 'q1' | 'q3'>): HistogramFences | null {
  const q1 = toFinite(profile.q1);
  const q3 = toFinite(profile.q3);
  if (q1 == null || q3 == null) return null;
  const iqr = q3 - q1;
  return { low: q1 - 1.5 * iqr, high: q3 + 1.5 * iqr };
}

export function isNullLikeBin(bin: HistogramBin): boolean {
  const label = String(bin.label ?? '').trim();
  if (NULL_LABEL_RE.test(label)) return true;
  return false;
}

/** Build the view model for the detail histogram: normalized bars, Y ticks, outlier/null highlighting, hover text. */
export function buildHistogramView(profile: ColumnProfile, rowCount: number): HistogramView {
  const rawBins = Array.isArray(profile.histogram) ? profile.histogram : [];
  const totalRows = rowCount > 0 ? rowCount : Math.max(0, profile.rowCount || 0);
  const fences = computeOutlierFences(profile);
  const counts = rawBins.map((b) => Math.max(0, Number(b.count) || 0));
  const maxCount = Math.max(1, ...counts);
  let maxBinIndex = 0;
  counts.forEach((count, index) => {
    if (count > counts[maxBinIndex]) maxBinIndex = index;
  });

  const bins: HistogramBinView[] = rawBins.map((bin, index) => {
    const count = counts[index];
    const lower = toFinite(bin.lower);
    const upper = toFinite(bin.upper);
    let outlier = false;
    if (fences) {
      if (lower != null && upper != null) {
        outlier = upper < fences.low || lower > fences.high;
      } else if (lower != null && upper == null) {
        outlier = lower > fences.high;
      } else if (lower == null && upper != null) {
        outlier = upper < fences.low;
      }
    }
    const nullLike = isNullLikeBin(bin);
    const abnormal = outlier || nullLike;
    const percentOfRows = totalRows > 0 ? count / totalRows : 0;
    const tags: string[] = [];
    if (nullLike) tags.push('Null');
    if (outlier) tags.push('Outlier range');
    const label = bin.label || `${formatRawValue(bin.lower)} – ${formatRawValue(bin.upper)}`;
    const title = `${label}: ${formatCount(count)} rows (${formatRate(percentOfRows)})${tags.length ? ' · ' + tags.join(' / ') : ''}`;
    return { bin, index, abnormal, nullLike, outlier, percentOfRows, title };
  });

  const yTicks: Array<{ value: number; ratio: number }> = maxCount > 2
    ? [
        { value: maxCount, ratio: 1 },
        { value: Math.round(maxCount / 2), ratio: Math.round(maxCount / 2) / maxCount },
        { value: 0, ratio: 0 },
      ]
    : [
        { value: maxCount, ratio: 1 },
        { value: 0, ratio: 0 },
      ];

  const firstLabel = rawBins.length > 0 ? String(rawBins[0].label ?? '') : '';
  const lastLabel = rawBins.length > 0 ? String(rawBins[rawBins.length - 1].label ?? '') : '';

  return {
    bins,
    maxCount,
    maxBinIndex,
    yTicks,
    fences,
    hasAbnormal: bins.some((b) => b.abnormal),
    firstLabel,
    lastLabel,
  };
}

export interface SparklineBar {
  heightPct: number;
  abnormal: boolean;
  title: string;
}

/** Tiny distribution bars for the all-columns table: histogram preferred, Top values as fallback. */
export function buildSparkline(profile: ColumnProfile | null | undefined, rowCount: number): SparklineBar[] {
  if (!profile || profile.error) return [];
  const view = buildHistogramView(profile, rowCount);
  if (view.bins.length > 0) {
    return view.bins.map((b) => ({
      heightPct: Math.max(4, Math.round(((Number(b.bin.count) || 0) / view.maxCount) * 100)),
      abnormal: b.abnormal,
      title: b.title,
    }));
  }
  const top = Array.isArray(profile.topValues) ? profile.topValues.slice(0, 10) : [];
  if (top.length > 0) {
    const max = Math.max(1, ...top.map((v) => Number(v.count) || 0));
    return top.map((v) => ({
      heightPct: Math.max(4, Math.round(((Number(v.count) || 0) / max) * 100)),
      abnormal: false,
      title: `${formatRawValue(v.value)}: ${formatCount(v.count)} rows`,
    }));
  }
  return [];
}

export interface QuartilePositions {
  min: number;
  q1: number;
  median: number;
  q3: number;
  max: number;
  /** True when positions are proportional to numeric values; false for the equal-spacing fallback. */
  proportional: boolean;
  /** True when min === max (all values collapse to the centre of the track). */
  collapsed: boolean;
}

function clampPct(value: number): number {
  return Math.min(100, Math.max(0, value));
}

/**
 * Convert the five-number summary into 0..100 track positions.
 * - numeric/temporal with usable numeric bounds: proportional to min..max;
 * - min === max: every marker collapses to 50%;
 * - non-numeric or unparseable temporal labels: evenly spaced fallback.
 */
export function buildQuartilePositions(profile: ColumnProfile): QuartilePositions {
  const fallback: QuartilePositions = { min: 0, q1: 25, median: 50, q3: 75, max: 100, proportional: false, collapsed: false };
  if (profile.kind !== 'numeric' && profile.kind !== 'temporal') return fallback;
  const q1 = toFinite(profile.q1);
  const median = toFinite(profile.median);
  const q3 = toFinite(profile.q3);
  if (q1 == null || median == null || q3 == null) return fallback;
  const min = toFinite(profile.min);
  const max = toFinite(profile.max);
  if (min == null || max == null) return fallback;
  if (max === min) return { min: 50, q1: 50, median: 50, q3: 50, max: 50, proportional: true, collapsed: true };
  const span = max - min;
  if (span <= 0) return fallback;
  const pos = (value: number) => clampPct(((value - min) / span) * 100);
  return {
    min: 0,
    q1: pos(q1),
    median: pos(median),
    q3: pos(q3),
    max: 100,
    proportional: true,
    collapsed: false,
  };
}

/** Whether a profile can render a meaningful five-number summary. */
export function hasQuartileSummary(profile: ColumnProfile): boolean {
  if (profile.kind !== 'numeric' && profile.kind !== 'temporal') return false;
  const labels = profile.quartileLabels;
  if (Array.isArray(labels) && labels.length === 3 && labels.every((l) => typeof l === 'string' && l.length > 0)) return true;
  return toFinite(profile.q1) != null && toFinite(profile.median) != null && toFinite(profile.q3) != null;
}

// Pure, deterministic health scoring, issue detection and column signals for TableLens profiling.
//
// Scoring rules (stable & explainable; mirrored in the UI "Scoring rules" panel):
//   base 100
//   - missing cells:            min(32, missingRate * 100 * 0.8)
//   - high-missing columns:     -4 each column with nullRate >= 0.3 (cap -16)
//   - empty columns:            -6 each column with nonNullCount === 0 (cap -18)
//   - duplicate rows:           only when duplicate rate > 1%: min(12, duplicateRate * 100 * 1.2)
//   - constant columns:         -2 each column with distinctCount <= 1 && nonNullCount > 0 (cap -8)
//   - outlier-heavy columns:    -2 each column with outlierCount > rowCount * 1% (cap -8)
//   - floor:                    30; score is 0 when there is no usable column data.
//   - grade: >=90 Excellent / >=75 Good / >=60 Fair / <60 At risk.
// Missing cells / completeness are computed over the usable (non-error) scanned columns. While a
// scan is still in progress this yields a live estimate over the columns completed so far; once
// the scan finishes it equals the whole table (minus any failed columns, which are reported
// separately and never silently counted as complete).
import type { ColumnProfile, IssueSeverity, ProfileIssue } from '../../types';
import { formatInt, formatRate, formatRawValue } from './format';

export const MAX_ISSUES = 8;

export const SCORE_RULES = {
  base: 100,
  missingCap: 32,
  missingFactor: 0.8,
  highMissingThreshold: 0.3,
  highMissingPerColumn: 4,
  highMissingCap: 16,
  emptyPerColumn: 6,
  emptyCap: 18,
  duplicateThreshold: 0.01,
  duplicateFactor: 1.2,
  duplicateCap: 12,
  constantPerColumn: 2,
  constantCap: 8,
  outlierThreshold: 0.01,
  outlierPerColumn: 2,
  outlierCap: 8,
  floor: 30,
} as const;

export type GradeKey = 'excellent' | 'good' | 'fair' | 'risk';

export interface GradeMeta {
  key: GradeKey;
  label: string;
  min: number;
  /** Accent colour tuned for the dark forest hero card. */
  color: string;
}

export const GRADES: Record<GradeKey, GradeMeta> = {
  excellent: { key: 'excellent', label: 'Excellent', min: 90, color: '#d8f26d' },
  good: { key: 'good', label: 'Good', min: 75, color: '#bfe49a' },
  fair: { key: 'fair', label: 'Fair', min: 60, color: '#f2c66d' },
  risk: { key: 'risk', label: 'At risk', min: 0, color: '#ff9a78' },
};

export function gradeFor(score: number): GradeKey {
  if (score >= 90) return 'excellent';
  if (score >= 75) return 'good';
  if (score >= 60) return 'fair';
  return 'risk';
}

export type ColumnSignalKey = 'empty' | 'high-missing' | 'outlier' | 'constant' | 'error';

export interface ColumnSignal {
  key: ColumnSignalKey;
  label: string;
  tone: 'coral' | 'amber' | 'blue' | 'red';
  title: string;
}

/** UI-facing per-column signals. Empty columns do not also show a "high missing" chip (their nullRate is 100%). */
export function getColumnSignals(profile: ColumnProfile | null | undefined, rowCount: number): ColumnSignal[] {
  if (!profile) return [];
  if (profile.error) {
    return [{ key: 'error', label: 'Failed', tone: 'red', title: 'Profile failed: ' + profile.error }];
  }
  const signals: ColumnSignal[] = [];
  const total = rowCount > 0 ? rowCount : profile.rowCount;
  if (total > 0 && profile.nonNullCount === 0) {
    signals.push({ key: 'empty', label: 'Empty', tone: 'coral', title: 'Entire column is empty — no valid values' });
  } else if (total > 0 && profile.nullRate >= SCORE_RULES.highMissingThreshold) {
    signals.push({ key: 'high-missing', label: 'High missing', tone: 'amber', title: 'Missing rate is 30% or higher' });
  }
  if (total > 0 && profile.outlierCount != null && profile.outlierCount > total * SCORE_RULES.outlierThreshold) {
    signals.push({ key: 'outlier', label: 'Outliers', tone: 'coral', title: 'Outlier count exceeds 1% of rows' });
  }
  if (profile.nonNullCount > 0 && profile.distinctCount <= 1) {
    signals.push({ key: 'constant', label: 'Constant', tone: 'blue', title: 'Only one distinct value across the column' });
  }
  return signals;
}

export interface ScorePenalties {
  missing: number;
  highMissing: number;
  emptyColumns: number;
  duplicates: number;
  constantColumns: number;
  outliers: number;
  total: number;
}

export interface AssessProfilesInput {
  /** Profiles in dataset column order. May include error profiles and may be partial while scanning. */
  profiles: ColumnProfile[];
  rowCount: number;
  duplicateRows: number | null;
  /** Dataset column count, used to report remaining/failed columns while scanning. Defaults to profiles.length. */
  totalColumns?: number;
}

export interface HealthAssessment {
  score: number;
  grade: GradeKey;
  gradeLabel: string;
  gradeColor: string;
  /** 1 - missingCells / totalCells, calculated over usable scanned columns. */
  completeness: number;
  missingCells: number;
  /** Cells covered by usable scanned columns (rowCount × usable scanned columns). */
  totalCells: number;
  /** All cells in the dataset (rowCount × dataset columns), including failed/unscanned columns. */
  tableCells: number;
  missingRate: number;
  duplicateRows: number | null;
  duplicateRate: number | null;
  profiledColumns: number;
  failedColumns: number;
  remainingColumns: number;
  totalColumns: number;
  highMissingColumns: number;
  emptyColumns: number;
  constantColumns: number;
  outlierColumns: number;
  outlierValueCount: number;
  allMissing: boolean;
  hasData: boolean;
  penalties: ScorePenalties;
  issues: ProfileIssue[];
  issueTotal: number;
  severityCounts: Record<IssueSeverity, number>;
  verdict: string;
}

const SEVERITY_RANK: Record<IssueSeverity, number> = { high: 0, medium: 1, low: 2 };

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function roundPenalty(value: number): number {
  return Math.round(value * 100) / 100;
}

function truncateText(text: string, max: number): string {
  const chars = Array.from(text);
  return chars.length > max ? chars.slice(0, max).join('') + '…' : text;
}

function buildVerdict(score: number, issueTotal: number, hasData: boolean): string {
  if (!hasData) return 'No column data to assess yet. Check the import result or re-run profile.';
  const signals = `${issueTotal} ${issueTotal === 1 ? 'signal' : 'signals'}`;
  if (score >= 90) {
    return issueTotal > 0 ? `Mostly clean — ${signals} worth handling.` : 'Excellent data quality — ready for Clean.';
  }
  if (score >= 75) {
    return issueTotal > 0 ? `Good data quality — ${signals} worth reviewing.` : 'Good data quality with no obvious issues — ready for Clean.';
  }
  if (score >= 60) {
    return issueTotal > 0 ? `Some quality issues — consider addressing ${signals} first.` : 'Data quality is fair — check the column distributions before continuing.';
  }
  return issueTotal > 0 ? `Data quality is at risk — prioritize ${signals}.` : 'Data quality is at risk — check the data source first.';
}

/** Assess the currently available profiles. Pure: same input -> same output. */
export function assessProfiles(input: AssessProfilesInput): HealthAssessment {
  const rawRowCount = Number(input?.rowCount);
  const rowCount = Number.isFinite(rawRowCount) ? Math.max(0, Math.round(rawRowCount)) : 0;
  const allProfiles = Array.isArray(input?.profiles) ? input.profiles : [];
  const totalColumns = Math.max(allProfiles.length, Math.max(0, Math.round(Number(input?.totalColumns) || 0)));
  const usable = allProfiles.filter((p): p is ColumnProfile => Boolean(p) && !p.error);
  const failed = allProfiles.filter((p): p is ColumnProfile => Boolean(p) && Boolean(p.error));
  const profiledColumns = usable.length;
  const failedColumns = failed.length;
  const remainingColumns = Math.max(0, totalColumns - allProfiles.length);
  const hasData = profiledColumns > 0 && rowCount > 0;

  // ── Completeness (usable scanned columns only) ─────────────────────────────
  let missingCells = 0;
  if (hasData) {
    for (const profile of usable) {
      missingCells += Math.min(rowCount, Math.max(0, Number(profile.nullCount) || 0));
    }
  }
  const totalCells = hasData ? rowCount * profiledColumns : 0;
  const tableCells = rowCount * totalColumns;
  const missingRate = totalCells > 0 ? clamp01(missingCells / totalCells) : 0;
  const completeness = totalCells > 0 ? clamp01(1 - missingCells / totalCells) : 0;

  // ── Column-level signals used by both scoring and issues ───────────────────
  const emptyColumns = hasData ? usable.filter((p) => p.nonNullCount === 0).length : 0;
  const highMissingColumns = hasData
    ? usable.filter((p) => p.nonNullCount > 0 && p.nullRate >= SCORE_RULES.highMissingThreshold).length
    : 0;
  const constantColumns = hasData
    ? usable.filter((p) => p.nonNullCount > 0 && p.distinctCount <= 1).length
    : 0;
  const outlierRows = usable.map((p) => {
    const outlierCount = p.outlierCount != null && Number.isFinite(p.outlierCount) ? Math.max(0, p.outlierCount) : 0;
    const outlierRate = rowCount > 0 ? outlierCount / rowCount : 0;
    const significant = rowCount > 0 && outlierCount > rowCount * SCORE_RULES.outlierThreshold;
    return { profile: p, outlierCount, outlierRate, significant };
  });
  const outlierColumns = outlierRows.filter((o) => o.significant).length;
  const outlierValueCount = outlierRows.reduce((sum, o) => sum + o.outlierCount, 0);

  // ── Duplicate rows ─────────────────────────────────────────────────────────
  const rawDup = input?.duplicateRows;
  const duplicateRows = rawDup != null && Number.isFinite(rawDup) ? Math.max(0, Math.round(rawDup)) : null;
  const duplicateRatio = duplicateRows != null && rowCount > 0 ? Math.max(0, duplicateRows / rowCount) : 0;
  const duplicateRate = duplicateRows != null && rowCount > 0 ? clamp01(duplicateRatio) : null;

  // ── Penalties ──────────────────────────────────────────────────────────────
  const missingPenalty = hasData ? roundPenalty(Math.min(SCORE_RULES.missingCap, missingRate * 100 * SCORE_RULES.missingFactor)) : 0;
  const highMissingPenalty = roundPenalty(Math.min(SCORE_RULES.highMissingCap, highMissingColumns * SCORE_RULES.highMissingPerColumn));
  const emptyPenalty = roundPenalty(Math.min(SCORE_RULES.emptyCap, emptyColumns * SCORE_RULES.emptyPerColumn));
  const duplicatePenalty = duplicateRows != null && duplicateRatio > SCORE_RULES.duplicateThreshold
    ? roundPenalty(Math.min(SCORE_RULES.duplicateCap, duplicateRatio * 100 * SCORE_RULES.duplicateFactor))
    : 0;
  const constantPenalty = roundPenalty(Math.min(SCORE_RULES.constantCap, constantColumns * SCORE_RULES.constantPerColumn));
  const outlierPenalty = roundPenalty(Math.min(SCORE_RULES.outlierCap, outlierColumns * SCORE_RULES.outlierPerColumn));
  const rawTotalPenalty = missingPenalty + highMissingPenalty + emptyPenalty + duplicatePenalty + constantPenalty + outlierPenalty;
  const totalPenalty = roundPenalty(rawTotalPenalty);
  const score = hasData ? Math.round(Math.min(SCORE_RULES.base, Math.max(SCORE_RULES.floor, SCORE_RULES.base - rawTotalPenalty))) : 0;
  const grade = gradeFor(score);
  const gradeMeta = GRADES[grade];

  const penalties: ScorePenalties = {
    missing: missingPenalty,
    highMissing: highMissingPenalty,
    emptyColumns: emptyPenalty,
    duplicates: duplicatePenalty,
    constantColumns: constantPenalty,
    outliers: outlierPenalty,
    total: totalPenalty,
  };

  // ── Issues ─────────────────────────────────────────────────────────────────
  interface DraftIssue extends ProfileIssue {
    order: number;
  }
  const drafts: DraftIssue[] = [];
  const allMissing = hasData && missingCells >= totalCells;

  if (allMissing) {
    drafts.push({
      id: 'all-missing',
      severity: 'high',
      title: 'All values missing',
      detail: `Every scanned column (${profiledColumns}) is empty — none of the ${formatInt(rowCount)} rows has a valid value. Check import settings, header detection, and field mapping first.`,
      order: 0,
    });
  }

  usable.forEach((p, index) => {
    if (rowCount > 0 && p.nonNullCount === 0) {
      drafts.push({
        id: 'empty:' + p.column,
        severity: 'high',
        title: `Empty column “${p.column}”`,
        detail: `All ${formatInt(rowCount)} rows are missing values. Consider dropping this column in Clean, or check whether the source file is missing it.`,
        column: p.column,
        order: 10 + index,
      });
    }
  });

  usable.forEach((p, index) => {
    if (rowCount > 0 && p.nonNullCount > 0 && p.nullRate >= SCORE_RULES.highMissingThreshold) {
      const severe = p.nullRate >= 0.5;
      drafts.push({
        id: 'missing:' + p.column,
        severity: severe ? 'high' : 'medium',
        title: `High-missing column “${p.column}”`,
        detail: `Missing rate ${formatRate(p.nullRate)} (${formatInt(p.nullCount)} of ${formatInt(p.rowCount || rowCount)} cells) is above the 30% high-missing threshold. Consider filling or dropping it.`,
        column: p.column,
        order: severe ? 20 + index : 30 + index,
      });
    }
  });

  if (duplicateRows != null && duplicateRate != null && duplicateRatio > SCORE_RULES.duplicateThreshold) {
    drafts.push({
      id: 'duplicate',
      severity: duplicateRate >= 0.1 ? 'high' : 'medium',
      title: `Duplicate rows: ${formatRate(duplicateRate)}`,
      detail: `Detected ${formatInt(duplicateRows)} fully duplicated rows, ${formatRate(duplicateRate)} of the table (above the 1% threshold). Use a dedupe step in Clean to remove them.`,
      order: 40,
    });
  }

  outlierRows.forEach((o, index) => {
    if (!o.significant) return;
    drafts.push({
      id: 'outlier:' + o.profile.column,
      severity: o.outlierRate >= 0.1 ? 'high' : 'medium',
      title: `Many outliers in “${o.profile.column}”`,
      detail: `Detected ${formatInt(o.outlierCount)} IQR outliers, ${formatRate(o.outlierRate)} of rows (above the 1% threshold). Check whether the extreme values are data-entry errors.`,
      column: o.profile.column,
      order: o.outlierRate >= 0.1 ? 50 + index : 60 + index,
    });
  });

  failed.forEach((p, index) => {
    drafts.push({
      id: 'failed:' + p.column,
      severity: 'medium',
      title: `Column profile incomplete for “${p.column}”`,
      detail: `Statistics failed for this column: ${truncateText(p.error || 'Unknown error', 120)}. Other columns are unaffected; re-run profile to try again.`,
      column: p.column,
      order: 70 + index,
    });
  });

  usable.forEach((p, index) => {
    if (p.nonNullCount > 0 && p.distinctCount <= 1) {
      const top = p.topValues && p.topValues.length > 0 ? p.topValues[0].value : undefined;
      const sample = top !== undefined ? `, most common value “${truncateText(formatRawValue(top), 24)}”` : '';
      drafts.push({
        id: 'constant:' + p.column,
        severity: 'low',
        title: `Constant column “${p.column}”`,
        detail: `Only ${p.distinctCount} distinct ${p.distinctCount === 1 ? 'value' : 'values'} across the column${sample}. Limited analytical value; consider removing it in Clean.`,
        column: p.column,
        order: 80 + index,
      });
    }
  });

  drafts.sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] || a.order - b.order);

  const severityCounts: Record<IssueSeverity, number> = { high: 0, medium: 0, low: 0 };
  for (const issue of drafts) severityCounts[issue.severity] += 1;

  const issueTotal = drafts.length;
  const issues: ProfileIssue[] = drafts.slice(0, MAX_ISSUES).map(({ order: _order, ...issue }) => issue);
  const verdict = buildVerdict(score, issueTotal, hasData);

  return {
    score,
    grade,
    gradeLabel: gradeMeta.label,
    gradeColor: gradeMeta.color,
    completeness,
    missingCells,
    totalCells,
    tableCells,
    missingRate,
    duplicateRows,
    duplicateRate,
    profiledColumns,
    failedColumns,
    remainingColumns,
    totalColumns,
    highMissingColumns,
    emptyColumns,
    constantColumns,
    outlierColumns,
    outlierValueCount,
    allMissing,
    hasData,
    penalties,
    issues,
    issueTotal,
    severityCounts,
    verdict,
  };
}

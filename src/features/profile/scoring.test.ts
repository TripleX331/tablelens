import { describe, expect, it } from 'vitest';
import type { ColumnProfile, IssueSeverity } from '../../types';
import { assessProfiles, getColumnSignals, gradeFor, GRADES, MAX_ISSUES, SCORE_RULES } from './scoring';

function makeProfile(column: string, overrides: Partial<ColumnProfile> = {}): ColumnProfile {
  const rowCount = overrides.rowCount ?? 100;
  const nullCount = overrides.nullCount ?? 0;
  const nonNullCount = overrides.nonNullCount ?? Math.max(0, rowCount - nullCount);
  const nullRate = overrides.nullRate ?? (rowCount > 0 ? nullCount / rowCount : 0);
  return {
    column,
    type: 'BIGINT',
    kind: 'numeric',
    rowCount,
    nonNullCount,
    nullCount,
    nullRate,
    distinctCount: 40,
    min: '1',
    max: '100',
    q1: 25,
    median: 50,
    q3: 75,
    quartileLabels: ['25', '50', '75'],
    mean: 50,
    std: 10,
    histogram: [],
    topValues: [{ value: '1', count: 5 }],
    outlierCount: 0,
    elapsedMs: 1,
    ...overrides,
  };
}

function errorProfile(column: string, error = 'boom', rowCount = 100): ColumnProfile {
  return makeProfile(column, {
    rowCount, nonNullCount: 0, nullCount: 0, nullRate: 0, distinctCount: 0,
    min: null, max: null, q1: null, median: null, q3: null, quartileLabels: undefined,
    mean: null, std: null, outlierCount: null, error,
  });
}

function cleanColumns(count = 2, rowCount = 100): ColumnProfile[] {
  return Array.from({ length: count }, (_, i) => makeProfile('col_' + i, { rowCount, distinctCount: 40 }));
}

const severities = (issues: Array<{ severity: IssueSeverity }>) => issues.map((i) => i.severity);

describe('gradeFor', () => {
  it('uses the documented grade thresholds', () => {
    expect(gradeFor(100)).toBe('excellent');
    expect(gradeFor(90)).toBe('excellent');
    expect(gradeFor(89)).toBe('good');
    expect(gradeFor(75)).toBe('good');
    expect(gradeFor(74)).toBe('fair');
    expect(gradeFor(60)).toBe('fair');
    expect(gradeFor(59)).toBe('risk');
    expect(gradeFor(0)).toBe('risk');
    expect(GRADES.excellent.label).toBe('Excellent');
    expect(GRADES.good.label).toBe('Good');
    expect(GRADES.fair.label).toBe('Fair');
    expect(GRADES.risk.label).toBe('At risk');
  });
});

describe('assessProfiles — clean data', () => {
  it('scores a completely clean table 100 / Excellent with no issues', () => {
    const assessment = assessProfiles({ profiles: cleanColumns(3, 200), rowCount: 200, duplicateRows: 0 });
    expect(assessment.score).toBe(100);
    expect(assessment.grade).toBe('excellent');
    expect(assessment.gradeLabel).toBe('Excellent');
    expect(assessment.completeness).toBe(1);
    expect(assessment.missingCells).toBe(0);
    expect(assessment.totalCells).toBe(600);
    expect(assessment.duplicateRows).toBe(0);
    expect(assessment.duplicateRate).toBe(0);
    expect(assessment.issueTotal).toBe(0);
    expect(assessment.issues).toEqual([]);
    expect(assessment.hasData).toBe(true);
    expect(assessment.verdict).toBe('Excellent data quality — ready for Clean.');
    expect(assessment.penalties).toEqual({
      missing: 0, highMissing: 0, emptyColumns: 0, duplicates: 0, constantColumns: 0, outliers: 0, total: 0,
    });
  });

  it('returns 0 / At risk with no usable column data and never divides by zero', () => {
    const empty = assessProfiles({ profiles: [], rowCount: 100, duplicateRows: 0, totalColumns: 4 });
    expect(empty.score).toBe(0);
    expect(empty.grade).toBe('risk');
    expect(empty.completeness).toBe(0);
    expect(empty.hasData).toBe(false);
    expect(empty.remainingColumns).toBe(4);
    expect(empty.issues).toEqual([]);
    expect(empty.verdict).toContain('No column data to assess');

    const zeroRows = assessProfiles({
      profiles: [makeProfile('a', { rowCount: 0, nullCount: 0, nonNullCount: 0, nullRate: 0, distinctCount: 0, outlierCount: 0 })],
      rowCount: 0,
      duplicateRows: 0,
    });
    expect(zeroRows.score).toBe(0);
    expect(zeroRows.completeness).toBe(0);
    expect(zeroRows.issues).toEqual([]);
    expect(Number.isNaN(zeroRows.missingRate)).toBe(false);
  });
});

describe('assessProfiles — missing data rules', () => {
  it('applies the missing-cell penalty: min(32, missingRate * 100 * 0.8)', () => {
    // 20 missing of 200 cells -> 10% missing -> -8 -> 92.
    const tenPct = assessProfiles({
      profiles: [makeProfile('a', { rowCount: 100, nullCount: 20 }), makeProfile('b', { rowCount: 100 })],
      rowCount: 100,
      duplicateRows: 0,
    });
    expect(tenPct.completeness).toBe(0.9);
    expect(tenPct.missingCells).toBe(20);
    expect(tenPct.totalCells).toBe(200);
    expect(tenPct.missingRate).toBeCloseTo(0.1);
    expect(tenPct.penalties.missing).toBe(8);
    expect(tenPct.score).toBe(92);
    expect(tenPct.issueTotal).toBe(0); // 20% is below the 30% high-missing threshold

    // 5% missing -> -4 -> 96.
    const fivePct = assessProfiles({
      profiles: [makeProfile('a', { rowCount: 100, nullCount: 10 }), makeProfile('b', { rowCount: 100 })],
      rowCount: 100,
      duplicateRows: 0,
    });
    expect(fivePct.penalties.missing).toBe(4);
    expect(fivePct.score).toBe(96);
  });

  it('caps the missing-cell penalty at 32', () => {
    // 50% missing of 10 columns -> raw penalty 40 -> capped 32; 5 empty columns -> -18 (cap),
    // empty columns are not also high-missing. 100 - 32 - 18 = 50.
    const profiles = [
      ...Array.from({ length: 5 }, (_, i) => makeProfile('empty_' + i, { nullCount: 100, nonNullCount: 0, nullRate: 1, distinctCount: 0 })),
      ...cleanColumns(5, 100),
    ];
    const a = assessProfiles({ profiles, rowCount: 100, duplicateRows: 0 });
    expect(a.missingRate).toBeCloseTo(0.5);
    expect(a.penalties.missing).toBe(32);
    expect(a.emptyColumns).toBe(5);
    expect(a.penalties.emptyColumns).toBe(18); // 5 * 6 = 30, capped at 18
    expect(a.highMissingColumns).toBe(0);
    expect(a.penalties.highMissing).toBe(0);
    expect(a.score).toBe(50);
    expect(a.grade).toBe('risk');
  });

  it('penalises high-missing columns (nullRate >= 0.3) at -4 each, capped at -16', () => {
    // 6 columns each 40% missing: missing-rate penalty 32, high-missing 6*4=24 -> capped 16.
    // 100 - 32 - 16 = 52.
    const profiles = Array.from({ length: 6 }, (_, i) =>
      makeProfile('m' + i, { rowCount: 100, nullCount: 40 }),
    );
    const a = assessProfiles({ profiles, rowCount: 100, duplicateRows: 0 });
    expect(a.highMissingColumns).toBe(6);
    expect(a.penalties.highMissing).toBe(16);
    expect(a.penalties.missing).toBe(32);
    expect(a.score).toBe(52);
    expect(a.issues).toHaveLength(6);
    expect(a.issues.every((i) => i.severity === 'medium')).toBe(true);
    expect(a.issues[0].title).toContain('High-missing column');
    expect(a.issues[0].detail).toContain('40%');
    expect(a.issues[0].column).toBe('m0');
  });

  it('treats nullRate === 0.3 as high missing and >= 0.5 as high severity', () => {
    const at30 = assessProfiles({
      profiles: [makeProfile('a', { nullCount: 30 }), makeProfile('b', { nullCount: 30 })],
      rowCount: 100,
      duplicateRows: 0,
    });
    // missing 60/200 = 30% -> 24; high-missing 2 -> 8; score 68; nullRate 30% -> medium.
    expect(at30.highMissingColumns).toBe(2);
    expect(at30.score).toBe(68);
    expect(at30.issues.map((i) => i.severity)).toEqual(['medium', 'medium']);

    const at50 = assessProfiles({
      profiles: [makeProfile('a', { nullCount: 50 }), makeProfile('b')],
      rowCount: 100,
      duplicateRows: 0,
    });
    // missing 50/200 = 25% -> 20; high-missing 1 -> 4; score 76 -> good.
    expect(at50.penalties.missing).toBe(20);
    expect(at50.score).toBe(76);
    expect(at50.issues).toHaveLength(1);
    expect(at50.issues[0].severity).toBe('high');
    expect(at50.issues[0].detail).toContain('50%');
    expect(at50.verdict).toBe('Good data quality — 1 signal worth reviewing.');
  });

  it('penalises empty columns at -6 each, capped at -18, and excludes them from constant/high-missing signals', () => {
    // 3 empty + 1 normal column: 75% missing -> 32; empty 3*6=18; total 50 -> score 50.
    const profiles = [
      makeProfile('empty_a', { nullCount: 100, nonNullCount: 0, nullRate: 1, distinctCount: 0 }),
      makeProfile('empty_b', { nullCount: 100, nonNullCount: 0, nullRate: 1, distinctCount: 0 }),
      makeProfile('empty_c', { nullCount: 100, nonNullCount: 0, nullRate: 1, distinctCount: 0 }),
      makeProfile('ok'),
    ];
    const a = assessProfiles({ profiles, rowCount: 100, duplicateRows: 0 });
    expect(a.emptyColumns).toBe(3);
    expect(a.highMissingColumns).toBe(0);
    expect(a.constantColumns).toBe(0);
    expect(a.penalties.emptyColumns).toBe(18);
    expect(a.penalties.missing).toBe(32);
    expect(a.score).toBe(50);
    expect(a.issues.map((i) => i.id)).toEqual(['empty:empty_a', 'empty:empty_b', 'empty:empty_c']);
    expect(a.issues[0].title).toBe('Empty column “empty_a”');
    expect(a.issues[0].column).toBe('empty_a');
    expect(a.issues[0].severity).toBe('high');
    expect(a.allMissing).toBe(false);
  });

  it('detects table-wide missing data and puts the all-missing issue first', () => {
    const profiles = [
      makeProfile('empty_a', { nullCount: 10, nonNullCount: 0, nullRate: 1, distinctCount: 0 }),
      makeProfile('empty_b', { nullCount: 10, nonNullCount: 0, nullRate: 1, distinctCount: 0 }),
    ];
    const a = assessProfiles({ profiles, rowCount: 10, duplicateRows: 0 });
    // missing rate 100% -> 32; empty 2*6=12; score 56; all three issues are high.
    expect(a.allMissing).toBe(true);
    expect(a.completeness).toBe(0);
    expect(a.score).toBe(56);
    expect(a.issueTotal).toBe(3);
    expect(a.issues[0]).toMatchObject({ id: 'all-missing', severity: 'high', title: 'All values missing' });
    expect(a.issues[0].column).toBeUndefined();
    expect(a.issues.map((i) => i.id)).toEqual(['all-missing', 'empty:empty_a', 'empty:empty_b']);
    expect(a.verdict).toContain('3 signals');
  });
});

describe('assessProfiles — duplicate rows rule', () => {
  it('does not penalise at exactly 1% or below, and penalises above 1%', () => {
    const atOnePct = assessProfiles({ profiles: cleanColumns(2, 100), rowCount: 100, duplicateRows: 1 });
    expect(atOnePct.duplicateRate).toBe(0.01);
    expect(atOnePct.penalties.duplicates).toBe(0);
    expect(atOnePct.score).toBe(100);
    expect(atOnePct.issueTotal).toBe(0);

    // 2% -> min(12, 2 * 1.2) = 2.4 -> score 97.6 -> 98.
    const twoPct = assessProfiles({ profiles: cleanColumns(2, 100), rowCount: 100, duplicateRows: 2 });
    expect(twoPct.penalties.duplicates).toBe(2.4);
    expect(twoPct.score).toBe(98);
    expect(twoPct.issueTotal).toBe(1);
    expect(twoPct.issues[0]).toMatchObject({ id: 'duplicate', severity: 'medium', title: 'Duplicate rows: 2%' });
    expect(twoPct.issues[0].column).toBeUndefined();
    expect(twoPct.verdict).toBe('Mostly clean — 1 signal worth handling.');
  });

  it('caps the duplicate penalty at 12 and marks >= 10% as high severity', () => {
    const half = assessProfiles({ profiles: cleanColumns(2, 100), rowCount: 100, duplicateRows: 50 });
    expect(half.duplicateRate).toBe(0.5);
    expect(half.penalties.duplicates).toBe(12);
    expect(half.score).toBe(88);
    expect(half.grade).toBe('good');
    expect(half.issues[0].severity).toBe('high');
    expect(half.issues[0].title).toBe('Duplicate rows: 50%');
  });

  it('treats duplicateRows = null as "not computed" without penalty or issue', () => {
    const a = assessProfiles({ profiles: cleanColumns(2, 100), rowCount: 100, duplicateRows: null });
    expect(a.duplicateRows).toBeNull();
    expect(a.duplicateRate).toBeNull();
    expect(a.penalties.duplicates).toBe(0);
    expect(a.score).toBe(100);
    expect(a.issues.some((i) => i.id === 'duplicate')).toBe(false);
  });
});

describe('assessProfiles — constant and outlier rules', () => {
  it('penalises constant columns at -2 each, capped at -8, only when nonNull > 0', () => {
    const fiveConstants = Array.from({ length: 5 }, (_, i) =>
      makeProfile('c' + i, { distinctCount: 1, topValues: [{ value: 'Fixed value', count: 100 }] }),
    );
    const a = assessProfiles({ profiles: [...fiveConstants, makeProfile('normal')], rowCount: 100, duplicateRows: 0 });
    expect(a.constantColumns).toBe(5);
    expect(a.penalties.constantColumns).toBe(8);
    expect(a.score).toBe(92);
    expect(a.issues).toHaveLength(5);
    expect(a.issues.every((i) => i.severity === 'low')).toBe(true);
    expect(a.issues[0].title).toBe('Constant column “c0”');
    expect(a.issues[0].detail).toContain('Fixed value');
    expect(a.verdict).toBe('Mostly clean — 5 signals worth handling.');

    const two = assessProfiles({
      profiles: [makeProfile('c1', { distinctCount: 1 }), makeProfile('c2', { distinctCount: 0, nonNullCount: 0, nullCount: 100, nullRate: 1 })],
      rowCount: 100,
      duplicateRows: 0,
    });
    // c1 constant (-2); c2 is empty (-6, missing rate 50% -> 32): 100 - 40 = 60.
    expect(two.constantColumns).toBe(1);
    expect(two.emptyColumns).toBe(1);
    expect(two.penalties.constantColumns).toBe(2);
    expect(two.score).toBe(60);
    expect(two.grade).toBe('fair');
  });

  it('penalises outlier-heavy columns only when outlierCount > rowCount * 1%, capped at -8', () => {
    // 10 outliers of 1000 rows = exactly 1% -> no penalty / no issue.
    const atOnePct = assessProfiles({
      profiles: [makeProfile('a', { rowCount: 1000, outlierCount: 10, min: '1', max: '100' })],
      rowCount: 1000,
      duplicateRows: 0,
    });
    expect(atOnePct.outlierColumns).toBe(0);
    expect(atOnePct.penalties.outliers).toBe(0);
    expect(atOnePct.score).toBe(100);
    expect(atOnePct.issues).toEqual([]);

    // 11 of 1000 -> 1.1% -> -2 -> 98, medium issue.
    const above = assessProfiles({
      profiles: [makeProfile('a', { rowCount: 1000, outlierCount: 11, min: '1', max: '100' })],
      rowCount: 1000,
      duplicateRows: 0,
    });
    expect(above.outlierColumns).toBe(1);
    expect(above.penalties.outliers).toBe(2);
    expect(above.score).toBe(98);
    expect(above.issues[0]).toMatchObject({ id: 'outlier:a', severity: 'medium', column: 'a' });
    expect(above.issues[0].title).toBe('Many outliers in “a”');
    expect(above.outlierValueCount).toBe(11);

    // 5 outlier columns, 15% each -> cap -8; high severity (>= 10%).
    const many = Array.from({ length: 5 }, (_, i) => makeProfile('o' + i, { rowCount: 1000, outlierCount: 150 }));
    const b = assessProfiles({ profiles: many, rowCount: 1000, duplicateRows: 0 });
    expect(b.outlierColumns).toBe(5);
    expect(b.penalties.outliers).toBe(8);
    expect(b.score).toBe(92);
    expect(b.outlierValueCount).toBe(750);
    expect(b.issues.every((i) => i.severity === 'high')).toBe(true);
    expect(b.issues[0].detail).toContain('15%');
  });

  it('ignores null/missing outlierCount values', () => {
    const a = assessProfiles({
      profiles: [makeProfile('a', { outlierCount: null })],
      rowCount: 100,
      duplicateRows: 0,
    });
    expect(a.outlierColumns).toBe(0);
    expect(a.penalties.outliers).toBe(0);
    expect(a.score).toBe(100);
    expect(a.outlierValueCount).toBe(0);
  });
});

describe('assessProfiles — floor, rounding and combinations', () => {
  it('rounds the final score and floors it at 30', () => {
    // 3 missing of 400 cells -> 0.75% -> penalty 0.6 -> 99.4 -> 99.
    const rounded = assessProfiles({
      profiles: [makeProfile('a', { rowCount: 200, nullCount: 3 }), makeProfile('b', { rowCount: 200 })],
      rowCount: 200,
      duplicateRows: 0,
    });
    expect(rounded.penalties.missing).toBe(0.6);
    expect(rounded.score).toBe(99);
    expect(rounded.completeness).toBeCloseTo(1 - 3 / 400);
    expect(rounded.verdict).toBe('Excellent data quality — ready for Clean.');
  });

  it('hits the documented 30-point floor even when penalties exceed 70', () => {
    // 20 empty columns + 5 constant columns + 100% duplicate rows.
    // missing 80% -> 32; empty 20 -> cap 18; duplicates 100% -> cap 12; constants 5 -> cap 8. total 70 -> 30.
    const profiles = [
      ...Array.from({ length: 20 }, (_, i) =>
        makeProfile('e' + i, { nullCount: 100, nonNullCount: 0, nullRate: 1, distinctCount: 0 }),
      ),
      ...Array.from({ length: 5 }, (_, i) => makeProfile('k' + i, { distinctCount: 1 })),
    ];
    const a = assessProfiles({ profiles, rowCount: 100, duplicateRows: 100 });
    expect(a.penalties).toMatchObject({ missing: 32, emptyColumns: 18, duplicates: 12, constantColumns: 8 });
    expect(a.penalties.total).toBe(70);
    expect(a.score).toBe(30);
    expect(a.grade).toBe('risk');
    expect(a.issues.length).toBe(MAX_ISSUES);
    expect(a.issueTotal).toBe(26);
    expect(a.issueTotal).toBeGreaterThan(a.issues.length);
    expect(a.verdict).toContain('26 signals');
  });

  it('combines missing, duplicates, constants and outliers additively', () => {
    // 4 cols × 100 rows: 15 missing cells total across two columns (7.5% -> -6),
    // duplicates 3 rows (3% -> -3.6), one constant (-2), one outlier column with 20 outliers (-2).
    const profiles = [
      makeProfile('a', { nullCount: 10, outlierCount: 20 }), // 10% missing; outlierCount 20 -> 20% -> -2
      makeProfile('b', { nullCount: 5 }), // 5% missing
      makeProfile('c', { distinctCount: 1 }), // constant -2
      makeProfile('d', { outlierCount: 20 }), // outlier -2
    ];
    const a = assessProfiles({ profiles, rowCount: 100, duplicateRows: 3 });
    expect(a.penalties.missing).toBe(3); // 15 / 400 = 3.75% -> 3.75 * 0.8 = 3
    expect(a.penalties.duplicates).toBe(3.6);
    expect(a.penalties.constantColumns).toBe(2);
    expect(a.penalties.outliers).toBe(4); // two outlier columns, 2 each
    expect(a.penalties.total).toBe(12.6);
    expect(a.score).toBe(87);
    expect(a.grade).toBe('good');
    expect(a.issueTotal).toBe(4);
    // high-severity outliers come before the medium duplicate issue (20% > 10% threshold)
    expect(a.issues.map((i) => i.id)).toEqual(['outlier:a', 'outlier:d', 'duplicate', 'constant:c']);
    expect(severities(a.issues)).toEqual(['high', 'high', 'medium', 'low']);
  });
});

describe('assessProfiles — issues ordering, truncation and verdicts', () => {
  it('sorts issues by severity (high -> medium -> low) and stable priority inside a severity', () => {
    const profiles = [
      makeProfile('empty_h', { nullCount: 100, nonNullCount: 0, nullRate: 1, distinctCount: 0 }),
      makeProfile('severe_missing', { nullCount: 60 }), // 60% -> high
      makeProfile('outlier_h', { outlierCount: 20 }), // 20% -> high
      makeProfile('const_l', { distinctCount: 1 }), // low
      makeProfile('medium_missing', { nullCount: 40 }), // 40% -> medium
    ];
    const a = assessProfiles({ profiles, rowCount: 100, duplicateRows: 20 }); // duplicate 20% -> high
    expect(a.issues.map((i) => i.id)).toEqual([
      'empty:empty_h',
      'missing:severe_missing',
      'duplicate',
      'outlier:outlier_h',
      'missing:medium_missing',
      'constant:const_l',
    ]);
    expect(severities(a.issues)).toEqual(['high', 'high', 'high', 'high', 'medium', 'low']);
    expect(a.severityCounts).toEqual({ high: 4, medium: 1, low: 1 });
  });

  it('caps displayed issues at 8 while reporting the full total', () => {
    const profiles = Array.from({ length: 10 }, (_, i) =>
      makeProfile('e' + i, { rowCount: 10, nullCount: 10, nonNullCount: 0, nullRate: 1, distinctCount: 0 }),
    );
    const a = assessProfiles({ profiles, rowCount: 10, duplicateRows: 0 });
    expect(a.issueTotal).toBe(11); // all-missing + 10 empty columns
    expect(a.issues).toHaveLength(8);
    expect(a.issues[0].id).toBe('all-missing');
    expect(a.issues[1].id).toBe('empty:e0');
    expect(a.severityCounts).toEqual({ high: 11, medium: 0, low: 0 });
  });

  it('produces the documented verdict copy across score bands', () => {
    // 84 / good / no issues: 20% overall missing, below 30% per column.
    const goodClean = assessProfiles({
      profiles: [makeProfile('a', { nullCount: 20 }), makeProfile('b', { nullCount: 20 })],
      rowCount: 100,
      duplicateRows: 0,
    });
    expect(goodClean.score).toBe(84);
    expect(goodClean.issueTotal).toBe(0);
    expect(goodClean.verdict).toBe('Good data quality with no obvious issues — ready for Clean.');

    // 60 / fair / 2 issues (2 columns at 40% missing).
    const fair = assessProfiles({
      profiles: [makeProfile('a', { nullCount: 40 }), makeProfile('b', { nullCount: 40 })],
      rowCount: 100,
      duplicateRows: 0,
    });
    expect(fair.score).toBe(60);
    expect(fair.grade).toBe('fair');
    expect(fair.verdict).toBe('Some quality issues — consider addressing 2 signals first.');

    // Risk band.
    const risk = assessProfiles({
      profiles: Array.from({ length: 6 }, (_, i) => makeProfile('m' + i, { nullCount: 40 })),
      rowCount: 100,
      duplicateRows: 0,
    });
    expect(risk.score).toBe(52);
    expect(risk.verdict).toBe('Data quality is at risk — prioritize 6 signals.');
  });
});

describe('assessProfiles — error columns and failed scans', () => {
  it('reports errored columns as medium issues without poisoning the score calculation', () => {
    const a = assessProfiles({
      profiles: [makeProfile('ok1', { nullCount: 10 }), makeProfile('ok2'), errorProfile('bad', 'Query timed out')],
      rowCount: 100,
      duplicateRows: 0,
      totalColumns: 3,
    });
    expect(a.profiledColumns).toBe(2);
    expect(a.failedColumns).toBe(1);
    expect(a.remainingColumns).toBe(0);
    // completeness uses the 2 usable columns only: 10 / 200 = 5% missing.
    expect(a.completeness).toBe(0.95);
    expect(a.missingCells).toBe(10);
    expect(a.totalCells).toBe(200);
    expect(a.tableCells).toBe(300);
    expect(a.score).toBe(96);
    expect(a.issues.map((i) => i.id)).toEqual(['failed:bad']);
    expect(a.issues[0].severity).toBe('medium');
    expect(a.issues[0].detail).toContain('Query timed out');
  });

  it('returns score 0 and failed-column issues when every column failed', () => {
    const a = assessProfiles({
      profiles: [errorProfile('a'), errorProfile('b', 'timeout')],
      rowCount: 100,
      duplicateRows: null,
      totalColumns: 2,
    });
    expect(a.hasData).toBe(false);
    expect(a.score).toBe(0);
    expect(a.completeness).toBe(0);
    expect(a.failedColumns).toBe(2);
    expect(a.issues.map((i) => i.id)).toEqual(['failed:a', 'failed:b']);
    expect(a.issueTotal).toBe(2);
    expect(a.verdict).toContain('No column data to assess');
  });

  it('tracks remaining columns while a scan is still in progress', () => {
    const partial = assessProfiles({
      profiles: [makeProfile('a')],
      rowCount: 100,
      duplicateRows: 0,
      totalColumns: 4,
    });
    expect(partial.profiledColumns).toBe(1);
    expect(partial.remainingColumns).toBe(3);
    expect(partial.score).toBe(100);
    expect(partial.tableCells).toBe(400);
  });
});

describe('getColumnSignals', () => {
  it('derives empty, high-missing, outlier, constant and error chips', () => {
    const empty = makeProfile('e', { nullCount: 100, nonNullCount: 0, nullRate: 1, distinctCount: 0 });
    expect(getColumnSignals(empty, 100).map((s) => s.key)).toEqual(['empty']);

    const highMissing = makeProfile('m', { nullCount: 35 });
    expect(getColumnSignals(highMissing, 100).map((s) => s.key)).toEqual(['high-missing']);

    const outlier = makeProfile('o', { outlierCount: 2 });
    expect(getColumnSignals(outlier, 100).map((s) => s.key)).toEqual(['outlier']);
    expect(getColumnSignals(makeProfile('o', { outlierCount: 1 }), 100)).toEqual([]);

    const constant = makeProfile('c', { distinctCount: 1 });
    expect(getColumnSignals(constant, 100).map((s) => s.key)).toEqual(['constant']);

    const errored = errorProfile('bad', 'boom');
    expect(getColumnSignals(errored, 100)).toEqual([
      expect.objectContaining({ key: 'error', label: 'Failed', tone: 'red' }),
    ]);

    expect(getColumnSignals(makeProfile('clean'), 100)).toEqual([]);
    expect(getColumnSignals(null, 100)).toEqual([]);
    expect(getColumnSignals(undefined, 100)).toEqual([]);
  });

  it('does not double-report empty columns as high-missing', () => {
    const empty = makeProfile('e', { nullCount: 100, nonNullCount: 0, nullRate: 1, distinctCount: 0 });
    const keys = getColumnSignals(empty, 100).map((s) => s.key);
    expect(keys).not.toContain('high-missing');
  });
});

describe('SCORE_RULES', () => {
  it('exports the documented constants used by the UI explanation', () => {
    expect(SCORE_RULES).toMatchObject({
      base: 100, missingCap: 32, missingFactor: 0.8,
      highMissingThreshold: 0.3, highMissingPerColumn: 4, highMissingCap: 16,
      emptyPerColumn: 6, emptyCap: 18,
      duplicateThreshold: 0.01, duplicateFactor: 1.2, duplicateCap: 12,
      constantPerColumn: 2, constantCap: 8,
      outlierThreshold: 0.01, outlierPerColumn: 2, outlierCap: 8,
      floor: 30,
    });
  });
});

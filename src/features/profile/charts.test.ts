import { describe, expect, it } from 'vitest';
import type { ColumnProfile } from '../../types';
import {
  buildHistogramView, buildQuartilePositions, buildSparkline, computeOutlierFences,
  hasQuartileSummary, isNullLikeBin, parseProfileNumber,
} from './charts';

function makeProfile(overrides: Partial<ColumnProfile> = {}): ColumnProfile {
  return {
    column: 'amount',
    type: 'DOUBLE',
    kind: 'numeric',
    rowCount: 100,
    nonNullCount: 95,
    nullCount: 5,
    nullRate: 0.05,
    distinctCount: 80,
    min: '0',
    max: '200',
    q1: 25,
    median: 75,
    q3: 125,
    quartileLabels: ['25', '75', '125'],
    mean: 80,
    std: 30,
    histogram: [
      { label: '0 – 40', count: 20, lower: 0, upper: 40 },
      { label: '40 – 80', count: 45, lower: 40, upper: 80 },
      { label: '80 – 120', count: 25, lower: 80, upper: 120 },
      { label: '120 – 160', count: 5, lower: 120, upper: 160 },
    ],
    topValues: [{ value: '1', count: 4 }, { value: '2', count: 3 }],
    outlierCount: 2,
    elapsedMs: 3,
    ...overrides,
  };
}

describe('computeOutlierFences', () => {
  it('uses the 1.5 × IQR rule', () => {
    // q1=25, q3=125 -> IQR=100 -> fences [-125, 275].
    expect(computeOutlierFences(makeProfile())).toEqual({ low: -125, high: 275 });
    expect(computeOutlierFences(makeProfile({ q3: null }))).toBeNull();
  });
});

describe('parseProfileNumber / isNullLikeBin', () => {
  it('parses numeric strings and rejects non-numeric text', () => {
    expect(parseProfileNumber('1,234.5')).toBe(1234.5);
    expect(parseProfileNumber(42)).toBe(42);
    expect(parseProfileNumber('2025-01-01')).toBeNull();
    expect(parseProfileNumber('')).toBeNull();
    expect(parseProfileNumber(null)).toBeNull();
  });

  it('detects null-like histogram labels', () => {
    expect(isNullLikeBin({ label: '空值', count: 1 })).toBe(true);
    expect(isNullLikeBin({ label: 'NULL', count: 1 })).toBe(true);
    expect(isNullLikeBin({ label: '（空）', count: 1 })).toBe(true);
    expect(isNullLikeBin({ label: '0 – 10', count: 1 })).toBe(false);
    expect(isNullLikeBin({ label: '华东', count: 1 })).toBe(false);
  });
});

describe('buildHistogramView', () => {
  it('normalises bar heights to the max count and builds hover labels', () => {
    const view = buildHistogramView(makeProfile(), 100);
    expect(view.maxCount).toBe(45);
    expect(view.maxBinIndex).toBe(1);
    expect(view.bins).toHaveLength(4);
    expect(view.bins[1].percentOfRows).toBeCloseTo(0.45);
    expect(view.bins[1].title).toContain('40 – 80');
    expect(view.bins[1].title).toContain('45');
    expect(view.bins[1].title).toContain('45%');
    expect(view.firstLabel).toBe('0 – 40');
    expect(view.lastLabel).toBe('120 – 160');
    expect(view.hasAbnormal).toBe(false);
    expect(view.yTicks[0]).toEqual({ value: 45, ratio: 1 });
    expect(view.yTicks[view.yTicks.length - 1]).toEqual({ value: 0, ratio: 0 });
  });

  it('flags bins outside the IQR fences and null-like bins as abnormal', () => {
    const profile = makeProfile({
      q1: 10,
      q3: 20,
      // fences: 10 - 15 = -5, 20 + 15 = 35
      histogram: [
        { label: '0 – 10', count: 30, lower: 0, upper: 10 },
        { label: '20 – 30', count: 40, lower: 20, upper: 30 },
        { label: '40 – 60', count: 10, lower: 40, upper: 60 }, // outside high fence
        { label: '空值', count: 5 },
      ],
    });
    const view = buildHistogramView(profile, 100);
    expect(view.fences).toEqual({ low: -5, high: 35 });
    expect(view.bins.map((b) => b.outlier)).toEqual([false, false, true, false]);
    expect(view.bins.map((b) => b.nullLike)).toEqual([false, false, false, true]);
    expect(view.bins.map((b) => b.abnormal)).toEqual([false, false, true, true]);
    expect(view.bins[3].title).toContain('Null');
    expect(view.bins[2].title).toContain('Outlier range');
    expect(view.hasAbnormal).toBe(true);
  });

  it('handles empty histograms without throwing', () => {
    const view = buildHistogramView(makeProfile({ histogram: [] }), 100);
    expect(view.bins).toEqual([]);
    expect(view.maxCount).toBe(1);
    expect(view.firstLabel).toBe('');
    expect(view.hasAbnormal).toBe(false);
  });
});

describe('buildSparkline', () => {
  it('uses histogram counts when available and Top values otherwise', () => {
    const hist = buildSparkline(makeProfile(), 100);
    expect(hist).toHaveLength(4);
    expect(hist[1].heightPct).toBe(100);
    expect(hist[0].heightPct).toBe(44); // 20 / 45
    expect(hist[1].title).toContain('40 – 80');

    const topOnly = buildSparkline(makeProfile({ histogram: [], topValues: [{ value: 'a', count: 10 }, { value: 'b', count: 5 }] }), 100);
    expect(topOnly).toHaveLength(2);
    expect(topOnly[0].heightPct).toBe(100);
    expect(topOnly[1].heightPct).toBe(50);
    expect(topOnly[0].title).toContain('a');

    expect(buildSparkline(makeProfile({ histogram: [], topValues: [] }), 100)).toEqual([]);
    expect(buildSparkline(null, 100)).toEqual([]);
  });
});

describe('buildQuartilePositions / hasQuartileSummary', () => {
  it('positions markers proportionally for numeric columns', () => {
    const positions = buildQuartilePositions(makeProfile({ min: '0', max: '200', q1: 25, median: 75, q3: 125 }));
    expect(positions).toEqual({ min: 0, q1: 12.5, median: 37.5, q3: 62.5, max: 100, proportional: true, collapsed: false });
  });

  it('clamps positions when quartiles fall outside numeric bounds', () => {
    const positions = buildQuartilePositions(makeProfile({ min: '20', max: '80', q1: 10, median: 50, q3: 90 }));
    expect(positions.q1).toBe(0);
    expect(positions.q3).toBe(100);
    expect(positions.median).toBe(50);
  });

  it('collapses all markers to 50% when min === max', () => {
    const positions = buildQuartilePositions(makeProfile({ min: '5', max: '5', q1: 5, median: 5, q3: 5 }));
    expect(positions).toEqual({ min: 50, q1: 50, median: 50, q3: 50, max: 50, proportional: true, collapsed: true });
  });

  it('falls back to equal spacing for non-numeric or unparseable temporal bounds', () => {
    const categorical = buildQuartilePositions(makeProfile({ kind: 'categorical', min: 'a', max: 'z', q1: null, median: null, q3: null }));
    expect(categorical).toEqual({ min: 0, q1: 25, median: 50, q3: 75, max: 100, proportional: false, collapsed: false });
    const temporal = buildQuartilePositions(makeProfile({
      kind: 'temporal', min: '2025-01-01', max: '2025-12-31', q1: null, median: null, q3: null,
      quartileLabels: ['2025-04-01', '2025-07-01', '2025-10-01'],
    }));
    expect(temporal.proportional).toBe(false);
    expect(temporal.q1).toBe(25);
  });

  it('detects when a five-number summary can be displayed', () => {
    expect(hasQuartileSummary(makeProfile())).toBe(true);
    expect(hasQuartileSummary(makeProfile({ kind: 'categorical', quartileLabels: undefined, q1: null, median: null, q3: null }))).toBe(false);
    expect(hasQuartileSummary(makeProfile({ kind: 'temporal', quartileLabels: ['a', 'b', 'c'], q1: null, median: null, q3: null }))).toBe(true);
    expect(hasQuartileSummary(makeProfile({ kind: 'numeric', quartileLabels: undefined, q1: null, median: null, q3: null }))).toBe(false);
  });
});

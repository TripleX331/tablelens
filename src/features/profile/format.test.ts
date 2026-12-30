import { describe, expect, it } from 'vitest';
import {
  escapeAttrValue, formatCount, formatDuration, formatInt, formatLabel, formatNumber,
  formatRate, formatRawValue, kindFromType, kindLabel, missingBarWidth, rawTitle, severityLabel,
} from './format';

describe('formatInt / formatCount', () => {
  it('uses comma thousand separators for exact integers', () => {
    expect(formatInt(0)).toBe('0');
    expect(formatInt(8400)).toBe('8,400');
    expect(formatInt(1234567)).toBe('1,234,567');
    expect(formatInt(null)).toBe('—');
    expect(formatInt(Number.NaN)).toBe('—');
  });

  it('compacts large counts with K / M while keeping thousands below 10k', () => {
    expect(formatCount(8400)).toBe('8,400');
    expect(formatCount(99999)).toBe('100K');
    expect(formatCount(123456)).toBe('123.5K');
    expect(formatCount(1000000)).toBe('1M');
    expect(formatCount(12345678)).toBe('12.35M');
    expect(formatCount(123456789)).toBe('123.46M');
    expect(formatCount(100000000)).toBe('100M');
    expect(formatCount(null)).toBe('—');
  });
});

describe('formatRate', () => {
  it('shows percentages with a <0.1% floor for tiny non-zero rates', () => {
    expect(formatRate(0)).toBe('0%');
    expect(formatRate(0.0001)).toBe('<0.1%');
    expect(formatRate(0.00099)).toBe('<0.1%');
    expect(formatRate(0.001)).toBe('0.1%');
    expect(formatRate(0.1234)).toBe('12.3%');
    expect(formatRate(0.5)).toBe('50%');
    expect(formatRate(0.9994)).toBe('99.9%');
    expect(formatRate(0.9996)).toBe('>99.9%');
    expect(formatRate(1)).toBe('100%');
    expect(formatRate(null)).toBe('—');
  });
});

describe('formatNumber', () => {
  it('formats statistics with sensible decimals and compacts huge values', () => {
    expect(formatNumber(0)).toBe('0');
    expect(formatNumber(1234.567)).toBe('1,234.57');
    expect(formatNumber(12.3456)).toBe('12.35');
    expect(formatNumber(0.123456)).toBe('0.1235');
    expect(formatNumber(123456789)).toBe('123.46M');
    expect(formatNumber(0.000000123)).toBe('1.23e-7');
    expect(formatNumber(null)).toBe('—');
  });
});

describe('formatDuration', () => {
  it('formats ms, seconds and minutes', () => {
    expect(formatDuration(0)).toBe('0 ms');
    expect(formatDuration(420)).toBe('420 ms');
    expect(formatDuration(4200)).toBe('4.2 s');
    expect(formatDuration(12345)).toBe('12.3 s');
    expect(formatDuration(65432)).toBe('1 min 5 s');
    expect(formatDuration(null)).toBe('—');
  });
});

describe('raw value formatting', () => {
  it('makes empty strings explicit and preserves raw text for titles', () => {
    expect(formatRawValue('')).toBe('(empty string)');
    expect(formatRawValue('  ')).toBe('  ');
    expect(formatRawValue(0)).toBe('0');
    expect(formatRawValue(null)).toBe('—');
    expect(rawTitle('')).toBe('(empty string)');
    expect(rawTitle('abc')).toBe('abc');
  });
});

describe('kind helpers', () => {
  it('maps SQL types to profile kinds', () => {
    expect(kindFromType('BIGINT')).toBe('numeric');
    expect(kindFromType('DECIMAL(18,2)')).toBe('numeric');
    expect(kindFromType('DOUBLE')).toBe('numeric');
    expect(kindFromType('VARCHAR')).toBe('categorical');
    expect(kindFromType('DATE')).toBe('temporal');
    expect(kindFromType('TIMESTAMP WITH TIME ZONE')).toBe('temporal');
    expect(kindFromType('BOOLEAN')).toBe('boolean');
    expect(kindFromType('STRUCT(a INT)')).toBe('other');
    expect(kindLabel('numeric', true)).toBe('Numeric');
    expect(kindLabel('temporal')).toBe('Temporal');
    expect(kindLabel('other', true)).toBe('Other');
  });

  it('labels severities and dataset formats', () => {
    expect(severityLabel('high')).toBe('Priority');
    expect(severityLabel('medium')).toBe('Review');
    expect(severityLabel('low')).toBe('Optional');
    expect(formatLabel('csv')).toBe('CSV');
    expect(formatLabel('xlsx')).toBe('Excel');
    expect(formatLabel('parquet')).toBe('Parquet');
    expect(formatLabel(undefined)).toBe('');
  });
});

describe('missingBarWidth / escapeAttrValue', () => {
  it('keeps a visible sliver for non-zero small rates and clamps to 100', () => {
    expect(missingBarWidth(0)).toBe(0);
    expect(missingBarWidth(null)).toBe(0);
    expect(missingBarWidth(0.0001)).toBe(1.5);
    expect(missingBarWidth(0.126)).toBeCloseTo(12.6);
    expect(missingBarWidth(2)).toBe(100);
  });

  it('escapes quotes and backslashes for attribute selectors', () => {
    const escaped = escapeAttrValue('a"b\\c');
    expect(escaped).toBe('a\\"b\\\\c'); // fallback path (no CSS.escape in node): quotes & backslashes escaped
  });
});

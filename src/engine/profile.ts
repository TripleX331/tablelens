// Column profiling SQL + interpretation. Runs on the engine's internal query runner,
// so every query is serialized and cancelable like any other engine operation.
import type { ColumnMeta, ColumnProfile, ColumnValue, HistogramBin, ProfileKind } from '../types';
import type { CellValue, ProfileBaseOverview } from './types';
import { quoteIdent, quoteLiteral, sanitizeReadOnlySql, wrapReadOnlySql } from './sql';
import { toNumber } from './arrow';

export type ProfileQuery = (sql: string) => Promise<CellValue[][]>;

const nowMs = (): number => (typeof performance !== 'undefined' ? performance.now() : Date.now());

export function profileKindOf(type: string): ProfileKind {
  const base = String(type || '').toUpperCase().replace(/\(.*$/, '').trim();
  if (!base) return 'other';
  if (base === 'BOOLEAN' || base === 'BOOL') return 'boolean';
  if (base === 'DATE' || base.startsWith('TIMESTAMP')) return 'temporal';
  if (['TINYINT', 'SMALLINT', 'INTEGER', 'BIGINT', 'HUGEINT', 'UTINYINT', 'USMALLINT', 'UINTEGER', 'UBIGINT', 'UHUGEINT', 'FLOAT', 'DOUBLE', 'REAL', 'DECIMAL', 'NUMERIC'].includes(base)) return 'numeric';
  if (['VARCHAR', 'TEXT', 'STRING', 'CHAR', 'BPCHAR', 'UUID', 'ENUM', 'JSON', 'BLOB'].includes(base)) return 'categorical';
  return 'other';
}

function compactNumber(value: number): string {
  if (!Number.isFinite(value)) return '—';
  const abs = Math.abs(value);
  const trim = (n: number, digits: number) => n.toFixed(digits).replace(/\.?0+$/, '');
  if (abs >= 1e9) return trim(value / 1e9, 2) + 'B';
  if (abs >= 1e6) return trim(value / 1e6, 1) + 'M';
  if (abs >= 1e4) return trim(value / 1e3, 1) + 'K';
  if (abs >= 1000) return new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 }).format(value);
  if (abs === 0) return '0';
  return trim(value, abs >= 10 ? 1 : 2);
}

function statNumber(value: number): string {
  if (!Number.isFinite(value)) return '—';
  if (Number.isInteger(value) && Math.abs(value) < 1e15) return new Intl.NumberFormat('en-US').format(value);
  return new Intl.NumberFormat('en-US', { maximumFractionDigits: 4 }).format(value);
}

const pad = (value: number, length = 2): string => String(value).padStart(length, '0');

function epochToParts(ms: number): { date: string; time: string; shortTime: string; full: string } {
  const d = new Date(ms);
  const date = pad(d.getUTCFullYear(), 4) + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate());
  const time = pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes()) + ':' + pad(d.getUTCSeconds());
  const shortTime = pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate()) + ' ' + pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes());
  return { date, time, shortTime, full: date + ' ' + time };
}

function formatTemporal(ms: number, dateOnly: boolean, mode: 'full' | 'bin' = 'full', span = 0): string {
  if (!Number.isFinite(ms)) return '—';
  const p = epochToParts(ms);
  if (mode === 'full') return dateOnly ? p.date : p.full;
  if (dateOnly || span >= 2 * 86_400_000) return p.date;
  if (span >= 3_600_000) return p.shortTime;
  return p.time;
}

function sqlNum(value: number): string {
  if (!Number.isFinite(value)) return '0';
  return Object.is(value, -0) ? '0' : String(value);
}

function errorProfile(column: ColumnMeta, rowCount: number, message: string, elapsedMs: number): ColumnProfile {
  const total = Math.max(0, Math.round(rowCount));
  return {
    column: column.name, type: column.type, kind: profileKindOf(column.type),
    rowCount: total, nonNullCount: 0, nullCount: 0, nullRate: 0, distinctCount: 0,
    min: null, max: null, histogram: [], topValues: [], outlierCount: null,
    elapsedMs: Math.max(0, elapsedMs), error: message || 'Unknown error',
  };
}

export async function runProfileOverview(query: ProfileQuery, rawSql: string): Promise<ProfileBaseOverview> {
  const start = nowMs();
  const clean = sanitizeReadOnlySql(rawSql);
  const countRows = await query('SELECT COUNT(*) AS n FROM (\n' + clean + '\n) AS __tl_src');
  const rowCount = Math.max(0, Math.round(toNumber(countRows[0]?.[0], 0)));
  let columnCount = 0;
  try {
    const described = await query('DESCRIBE ' + wrapReadOnlySql(clean));
    columnCount = described.length;
  } catch {
    columnCount = 0;
  }
  let duplicateRows: number | null = null;
  if (rowCount > 0 && rowCount <= 300_000) {
    try {
      const distinct = await query('SELECT COUNT(*) AS n FROM (SELECT DISTINCT * FROM (\n' + clean + '\n) AS __tl_src) AS __tl_distinct');
      duplicateRows = Math.max(0, rowCount - Math.round(toNumber(distinct[0]?.[0], 0)));
    } catch {
      duplicateRows = null;
    }
  }
  return { rowCount, columnCount, duplicateRows, elapsedMs: Math.max(0, nowMs() - start) };
}

interface NumericStats { total: number; nonNull: number; distinct: number; min: number; max: number; q1: number; median: number; q3: number; mean: number | null; std: number | null; outliers: number | null; }

function parseNumericStats(row: CellValue[] | undefined): NumericStats | null {
  if (!row) return null;
  const total = Math.round(toNumber(row[0], 0));
  const nonNull = Math.round(toNumber(row[1], 0));
  const distinct = Math.round(toNumber(row[2], 0));
  const min = toNumber(row[3], NaN);
  const max = toNumber(row[4], NaN);
  const q1 = toNumber(row[5], NaN);
  const median = toNumber(row[6], NaN);
  const q3 = toNumber(row[7], NaN);
  const mean = row[8] == null ? null : toNumber(row[8], NaN);
  const std = row[9] == null ? null : toNumber(row[9], NaN);
  const outliersRaw = row[10];
  const outliers = outliersRaw == null ? null : Math.round(toNumber(outliersRaw, 0));
  if (!Number.isFinite(min) || !Number.isFinite(max) || !Number.isFinite(q1) || !Number.isFinite(median) || !Number.isFinite(q3)) return null;
  return { total, nonNull, distinct, min, max, q1, median, q3, mean: mean != null && Number.isFinite(mean) ? mean : null, std: std != null && Number.isFinite(std) ? std : null, outliers };
}

async function numericProfile(query: ProfileQuery, src: string, qcol: string, column: ColumnMeta, start: number): Promise<ColumnProfile> {
  const statsSql =
    'WITH base AS (SELECT ' + qcol + ' AS raw, TRY_CAST(' + qcol + ' AS DOUBLE) AS v FROM ' + src + '),\n' +
    'stats AS (SELECT quantile_cont(v, 0.25) AS q1, quantile_cont(v, 0.75) AS q3 FROM base)\n' +
    'SELECT COUNT(*) AS total_rows, COUNT(raw) AS non_null, COUNT(DISTINCT raw) AS distinct_count,\n' +
    '  MIN(v) AS min_v, MAX(v) AS max_v, (SELECT q1 FROM stats) AS q1, quantile_cont(v, 0.5) AS median,\n' +
    '  (SELECT q3 FROM stats) AS q3, AVG(v) AS mean, STDDEV_POP(v) AS std,\n' +
    '  COUNT(*) FILTER (WHERE v IS NOT NULL AND (v < (SELECT q1 - 1.5 * (q3 - q1) FROM stats) OR v > (SELECT q3 + 1.5 * (q3 - q1) FROM stats))) AS outlier_count\n' +
    'FROM base';
  const rows = await query(statsSql);
  const stats = parseNumericStats(rows[0]);
  if (!stats) {
    // All-null / empty numeric columns cannot produce min/max: still return a useful profile.
    const countRows = await query('SELECT COUNT(*) AS total, COUNT(' + qcol + ') AS non_null, COUNT(DISTINCT ' + qcol + ') AS dc FROM ' + src);
    const total = Math.round(toNumber(countRows[0]?.[0], 0));
    const nonNull = Math.round(toNumber(countRows[0]?.[1], 0));
    const distinct = Math.round(toNumber(countRows[0]?.[2], 0));
    return {
      column: column.name, type: column.type, kind: 'numeric', rowCount: total, nonNullCount: nonNull, nullCount: total - nonNull,
      nullRate: total > 0 ? (total - nonNull) / total : 0, distinctCount: distinct, min: null, max: null, histogram: [], topValues: [], outlierCount: null,
      elapsedMs: Math.max(0, nowMs() - start),
    };
  }
  let histogram: HistogramBin[] = [];
  if (stats.nonNull > 0) {
    const lo = stats.min;
    const hi = stats.max;
    const span = hi - lo;
    if (!(span > 0) || !Number.isFinite(span)) {
      histogram = [{ label: compactNumber(lo), count: stats.nonNull, lower: lo, upper: hi }];
    } else {
      const bins = 12;
      const histSql =
        'WITH base AS (SELECT TRY_CAST(' + qcol + ' AS DOUBLE) AS v FROM ' + src + ' WHERE ' + qcol + ' IS NOT NULL)\n' +
        'SELECT LEAST(' + (bins - 1) + ', GREATEST(0, CAST(FLOOR((v - ' + sqlNum(lo) + ') / ' + sqlNum(span) + ' * ' + bins + ') AS INTEGER))) AS bin, COUNT(*) AS cnt\n' +
        'FROM base WHERE v IS NOT NULL AND v >= ' + sqlNum(lo) + ' AND v <= ' + sqlNum(hi) + ' GROUP BY 1 ORDER BY 1';
      try {
        const hrows = await query(histSql);
        const counts = new Array<number>(bins).fill(0);
        for (const r of hrows) {
          const index = Math.round(toNumber(r[0], -1));
          if (index >= 0 && index < bins) counts[index] = Math.round(toNumber(r[1], 0));
        }
        histogram = counts.map((count, index) => {
          const lower = lo + (span * index) / bins;
          const upper = lo + (span * (index + 1)) / bins;
          return { label: compactNumber(lower) + ' – ' + compactNumber(upper), count, lower, upper };
        });
        // Keep all-empty bins out unless every bin is zero (keeps the chart readable for sparse data).
        if (histogram.some((bin) => bin.count > 0)) histogram = histogram.filter((bin) => bin.count > 0);
      } catch {
        histogram = [];
      }
    }
  }
  const quartileLabels: [string, string, string] = [statNumber(stats.q1), statNumber(stats.median), statNumber(stats.q3)];
  const nullCount = Math.max(0, stats.total - stats.nonNull);
  return {
    column: column.name, type: column.type, kind: 'numeric',
    rowCount: stats.total, nonNullCount: stats.nonNull, nullCount, nullRate: stats.total > 0 ? nullCount / stats.total : 0,
    distinctCount: stats.distinct, min: statNumber(stats.min), max: statNumber(stats.max),
    q1: stats.q1, median: stats.median, q3: stats.q3, quartileLabels,
    mean: stats.mean, std: stats.std, histogram, topValues: [], outlierCount: stats.outliers,
    elapsedMs: Math.max(0, nowMs() - start),
  };
}

async function temporalProfile(query: ProfileQuery, src: string, qcol: string, column: ColumnMeta, start: number): Promise<ColumnProfile> {
  const dateOnly = /^DATE$/i.test(column.type.trim());
  const ts = 'TRY_CAST(' + qcol + ' AS TIMESTAMP)';
  const base = 'SELECT ' + qcol + ' AS raw, CAST(epoch_ms(' + ts + ') AS DOUBLE) AS v FROM ' + src;
  const statsSql =
    'WITH base AS (' + base + '),\n' +
    'stats AS (SELECT quantile_cont(v, 0.25) AS q1, quantile_cont(v, 0.75) AS q3 FROM base)\n' +
    'SELECT COUNT(*) AS total_rows, COUNT(raw) AS non_null, COUNT(DISTINCT raw) AS distinct_count,\n' +
    '  MIN(v) AS min_v, MAX(v) AS max_v, (SELECT q1 FROM stats) AS q1, quantile_cont(v, 0.5) AS median, (SELECT q3 FROM stats) AS q3\n' +
    'FROM base';
  const rows = await query(statsSql);
  const r = rows[0];
  if (!r) return errorProfile(column, 0, 'Could not read statistics for the time column', nowMs() - start);
  const total = Math.round(toNumber(r[0], 0));
  const nonNull = Math.round(toNumber(r[1], 0));
  const distinct = Math.round(toNumber(r[2], 0));
  const minV = toNumber(r[3], NaN);
  const maxV = toNumber(r[4], NaN);
  const q1 = toNumber(r[5], NaN);
  const median = toNumber(r[6], NaN);
  const q3 = toNumber(r[7], NaN);
  const valid = Number.isFinite(minV) && Number.isFinite(maxV) && Number.isFinite(q1) && Number.isFinite(median) && Number.isFinite(q3);
  let histogram: HistogramBin[] = [];
  if (valid && nonNull > 0) {
    const span = maxV - minV;
    if (!(span > 0)) {
      histogram = [{ label: formatTemporal(minV, dateOnly), count: nonNull, lower: minV, upper: maxV }];
    } else {
      const bins = 12;
      const histSql =
        'WITH base AS (SELECT epoch_ms(' + ts + ') AS v FROM ' + src + ' WHERE ' + qcol + ' IS NOT NULL)\n' +
        'SELECT LEAST(' + (bins - 1) + ', GREATEST(0, CAST(FLOOR((v - ' + sqlNum(minV) + ') / ' + sqlNum(span) + ' * ' + bins + ') AS INTEGER))) AS bin, COUNT(*) AS cnt\n' +
        'FROM base WHERE v IS NOT NULL AND v >= ' + sqlNum(minV) + ' AND v <= ' + sqlNum(maxV) + ' GROUP BY 1 ORDER BY 1';
      try {
        const hrows = await query(histSql);
        const counts = new Array<number>(bins).fill(0);
        for (const hr of hrows) {
          const index = Math.round(toNumber(hr[0], -1));
          if (index >= 0 && index < bins) counts[index] = Math.round(toNumber(hr[1], 0));
        }
        histogram = counts.map((count, index) => {
          const lower = minV + (span * index) / bins;
          const upper = minV + (span * (index + 1)) / bins;
          return { label: formatTemporal(lower, dateOnly, 'bin', span), count, lower, upper };
        });
        if (histogram.some((bin) => bin.count > 0)) histogram = histogram.filter((bin) => bin.count > 0);
      } catch {
        histogram = [];
      }
    }
  }
  const nullCount = Math.max(0, total - nonNull);
  return {
    column: column.name, type: column.type, kind: 'temporal',
    rowCount: total, nonNullCount: nonNull, nullCount, nullRate: total > 0 ? nullCount / total : 0,
    distinctCount: distinct,
    min: valid ? formatTemporal(minV, dateOnly) : null, max: valid ? formatTemporal(maxV, dateOnly) : null,
    q1: valid ? q1 : null, median: valid ? median : null, q3: valid ? q3 : null,
    quartileLabels: valid ? [formatTemporal(q1, dateOnly), formatTemporal(median, dateOnly), formatTemporal(q3, dateOnly)] : undefined,
    histogram, topValues: [], outlierCount: null,
    elapsedMs: Math.max(0, nowMs() - start),
  };
}

async function categoricalProfile(query: ProfileQuery, src: string, qcol: string, column: ColumnMeta, start: number, boolean = false): Promise<ColumnProfile> {
  const base = 'SELECT ' + qcol + ' AS raw, CAST(' + qcol + ' AS VARCHAR) AS s FROM ' + src;
  let statsRow: CellValue[] | undefined;
  let top: ColumnValue[] = [];
  if (boolean) {
    const rows = await query('SELECT COUNT(*) AS total, COUNT(raw) AS non_null, COUNT(DISTINCT raw) AS dc, MIN(s) AS mn, MAX(s) AS mx, COUNT(*) FILTER (WHERE raw = TRUE) AS t, COUNT(*) FILTER (WHERE raw = FALSE) AS f FROM (' + base + ') AS __tl_b');
    statsRow = rows[0];
    const t = Math.round(toNumber(statsRow?.[5], 0));
    const f = Math.round(toNumber(statsRow?.[6], 0));
    top = [];
    if (f > 0) top.push({ value: 'false', count: f });
    if (t > 0) top.push({ value: 'true', count: t });
  } else {
    const rows = await query('SELECT COUNT(*) AS total, COUNT(raw) AS non_null, COUNT(DISTINCT s) AS dc, MIN(s) AS mn, MAX(s) AS mx FROM (' + base + ') AS __tl_b');
    statsRow = rows[0];
    const trows = await query('SELECT s AS value, COUNT(*) AS cnt FROM (' + base + ') AS __tl_b WHERE raw IS NOT NULL GROUP BY 1 ORDER BY 2 DESC, 1 ASC LIMIT 8');
    top = trows.map((r) => ({ value: String(r[0] ?? '').slice(0, 200), count: Math.round(toNumber(r[1], 0)) })).filter((item) => item.count > 0);
  }
  const total = Math.round(toNumber(statsRow?.[0], 0));
  const nonNull = Math.round(toNumber(statsRow?.[1], 0));
  const distinct = Math.round(toNumber(statsRow?.[2], 0));
  const min = statsRow?.[3] == null ? null : String(statsRow[3]).slice(0, 200);
  const max = statsRow?.[4] == null ? null : String(statsRow[4]).slice(0, 200);
  const nullCount = Math.max(0, total - nonNull);
  const histogram: HistogramBin[] = top.map((item) => ({ label: item.value.length > 26 ? item.value.slice(0, 25) + '…' : item.value, count: item.count }));
  return {
    column: column.name, type: column.type, kind: boolean ? 'boolean' : profileKindOf(column.type) === 'categorical' ? 'categorical' : 'other',
    rowCount: total, nonNullCount: nonNull, nullCount, nullRate: total > 0 ? nullCount / total : 0,
    distinctCount: distinct, min, max, histogram, topValues: top, outlierCount: null,
    elapsedMs: Math.max(0, nowMs() - start),
  };
}

export async function runProfileColumn(query: ProfileQuery, rawSql: string, column: ColumnMeta, rowCountHint: number): Promise<ColumnProfile> {
  const start = nowMs();
  let clean = '';
  try {
    clean = sanitizeReadOnlySql(rawSql);
    const src = '(' + clean + ') AS __tl_src';
    const qcol = quoteIdent(column.name);
    const kind = profileKindOf(column.type);
    if (kind === 'numeric') {
      try {
        return await numericProfile(query, src, qcol, column, start);
      } catch (error) {
        // Numeric cast failures on exotic values fall back to a categorical summary rather than failing the column.
        try { return await categoricalProfile(query, src, qcol, column, start); } catch { /* surface original */ }
        throw error;
      }
    }
    if (kind === 'temporal') {
      try {
        return await temporalProfile(query, src, qcol, column, start);
      } catch (error) {
        try { return await categoricalProfile(query, src, qcol, column, start); } catch { /* surface original */ }
        throw error;
      }
    }
    if (kind === 'boolean') return await categoricalProfile(query, src, qcol, column, start, true);
    return await categoricalProfile(query, src, qcol, column, start);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return errorProfile(column, rowCountHint, message || 'Profiling failed', nowMs() - start);
  }
}

export function profileQueryErrorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error ?? 'Unknown error');
}

// Re-export for tests/consumers that want the literal quoting helpers alongside profile utils.
export { quoteLiteral, wrapReadOnlySql };

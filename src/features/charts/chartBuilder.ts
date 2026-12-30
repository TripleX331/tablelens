// Pure chart planning helpers for TableLens.
// Everything in this module is React-free and deterministic so it can be unit-tested
// directly (SQL construction, column inference, reconciliation, formatting, insights).
import type { CellValue } from '../../engine/types';
import type { ChartAggregate, ChartConfig, ChartType, ColumnMeta } from '../../types';

// ── Constants ────────────────────────────────────────────────────────────────

export const CHART_TYPES: readonly ChartType[] = ['bar', 'line', 'scatter', 'box'];
export const CHART_AGGREGATES: readonly ChartAggregate[] = ['sum', 'avg', 'count', 'min', 'max', 'median'];

/** Semantic chart palette mirrored from src/styles/tokens.css. */
export const CHART_PALETTE: readonly string[] = ['#1d5140', '#ea6b45', '#d8b04c', '#6a94ac', '#8a9a6b', '#b57b7b'];
export const CHART_BG = '#fbf9f4';
export const CHART_GRID = '#e6e1d6';
export const CHART_AXIS_TEXT = '#7b857d';
export const SCATTER_MAX_POINTS = 5000;

export const CHART_LIMITS: Record<ChartType, readonly number[]> = {
  bar: [10, 15, 20, 30, 50],
  line: [10, 15, 20, 30, 50],
  scatter: [500, 1000, 2000, 5000],
  box: [10, 15, 20, 30, 50],
};

export const CHART_TYPE_META: Record<ChartType, { label: string; en: string; caption: string }> = {
  bar: { label: 'Bar chart', en: 'BAR', caption: 'Compare groups' },
  line: { label: 'Line chart', en: 'LINE', caption: 'Track trends' },
  scatter: { label: 'Scatter plot', en: 'SCATTER', caption: 'Spot relationships' },
  box: { label: 'Box plot', en: 'BOX', caption: 'See distributions' },
};

export const AGGREGATE_META: Record<ChartAggregate, { label: string; sql: string; prefix: string }> = {
  sum: { label: 'Sum', sql: 'SUM', prefix: '' },
  avg: { label: 'Average', sql: 'AVG', prefix: 'Average' },
  count: { label: 'Count', sql: 'COUNT(*)', prefix: '' },
  min: { label: 'Min', sql: 'MIN', prefix: 'Min' },
  max: { label: 'Max', sql: 'MAX', prefix: 'Max' },
  median: { label: 'Median', sql: 'MEDIAN', prefix: 'Median' },
};

// ── Type recognition ─────────────────────────────────────────────────────────

const NUMERIC_TYPES = new Set<string>([
  'TINYINT', 'SMALLINT', 'INTEGER', 'BIGINT', 'HUGEINT',
  'UTINYINT', 'USMALLINT', 'UINTEGER', 'UBIGINT',
  'INT', 'INT1', 'INT2', 'INT4', 'INT8', 'INT16', 'INT32', 'INT64', 'INT128',
  'UINT8', 'UINT16', 'UINT32', 'UINT64',
  'FLOAT', 'FLOAT4', 'FLOAT8', 'FLOAT32', 'FLOAT64', 'REAL', 'DOUBLE',
  'DECIMAL', 'DECIMAL128', 'DECIMAL256', 'NUMERIC', 'NUMBER',
]);

const STRING_TYPES = new Set<string>([
  'VARCHAR', 'TEXT', 'STRING', 'CHAR', 'BPCHAR', 'CHARACTER VARYING', 'ENUM',
  'UTF8', 'LARGEUTF8', 'UUID', 'JSON', 'JSONB',
]);

const BOOLEAN_TYPES = new Set<string>(['BOOLEAN', 'BOOL']);

function baseTypeOf(type: string): string {
  return String(type ?? '')
    .trim()
    .toUpperCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** True for the numeric families DuckDB (and Arrow) emit, never for bool/date/time. */
export function isNumericType(type: string): boolean {
  const base = baseTypeOf(type);
  if (!base) return false;
  if (base.endsWith('[]') || /^(STRUCT|MAP|LIST|UNION|ARRAY)\b/.test(base)) return false;
  const normalized = base === 'DOUBLE PRECISION' ? 'DOUBLE' : base;
  if (NUMERIC_TYPES.has(normalized)) return true;
  if (/^(DECIMAL|NUMERIC)\d*$/.test(normalized)) return true;
  if (/^U?INT\d+$/.test(normalized)) return true;
  if (/^(FLOAT|DOUBLE)\d+$/.test(normalized)) return true;
  return false;
}

/** DATE / TIME / TIMESTAMP families, including WITH TIME ZONE and Arrow forms. */
export function isTemporalType(type: string): boolean {
  const base = baseTypeOf(type);
  if (!base) return false;
  if (base === 'DATETIME' || base === 'TIMESTAMPTZ') return true;
  if (base === 'DATE' || base === 'TIME' || base === 'TIMESTAMP') return true;
  if (/^(TIME|TIMESTAMP)( WITH| WITHOUT)?( TIME)?( ZONE)?$/.test(base)) return true;
  if (/^(DATE32|DATE64|TIME32|TIME64)$/.test(base)) return true;
  if (/^TIMESTAMP(_S|_MS|_US|_NS|_TZ)?$/.test(base)) return true;
  return false;
}

export function isBooleanType(type: string): boolean {
  return BOOLEAN_TYPES.has(baseTypeOf(type));
}

export function isStringType(type: string): boolean {
  return STRING_TYPES.has(baseTypeOf(type));
}

export type ColumnKind = 'numeric' | 'temporal' | 'boolean' | 'string' | 'other';

export function columnKind(type: string): ColumnKind {
  if (isNumericType(type)) return 'numeric';
  if (isTemporalType(type)) return 'temporal';
  if (isBooleanType(type)) return 'boolean';
  if (isStringType(type)) return 'string';
  return 'other';
}

export function typeShortLabel(type: string): string {
  switch (columnKind(type)) {
    case 'numeric': return 'Numeric';
    case 'temporal': return 'Date/time';
    case 'boolean': return 'Boolean';
    case 'string': return 'Text';
    default: return 'Other';
  }
}

// ── Inference hints ──────────────────────────────────────────────────────────

const ID_LIKE_RE = /^id$|_id$|编号|订单号/i;
const HIGH_CARDINALITY_HINT = /(name|名称|姓名|email|邮箱|address|地址|phone|电话|mobile|url|link|remark|备注|description|描述|title|标题|note|uuid|流水|单号)/i;

/** Dimension hints ranked from most to least specific. */
const DIMENSION_HINT_TIERS: readonly RegExp[] = [
  /region/i, /地区/, /区域/, /channel/i, /渠道/, /category/i, /品类/, /类别/, /month/i, /月份/,
  /event/i, /事件/, /city|cities/i, /城市/, /status/i, /状态/, /product/i, /产品/, /segment/i, /分组/,
];

/** Metric hints ranked by business priority (kept in sync with the product brief). */
const METRIC_HINT_TIERS: readonly RegExp[] = [
  /amount/i, /sales|销售额/i, /revenue/i, /金额/, /total_spend/i, /spend/i,
  /fee/i, /freight/i, /price/i, /cost/i, /margin/i, /duration/i,
  /quantity|数量/i, /units/i, /weight/i, /age/i, /score/i, /total/i,
];

/** ID-like columns are skipped when auto-picking dimensions/metrics. */
export function isIdLikeColumn(name: string): boolean {
  return ID_LIKE_RE.test(String(name ?? '').trim());
}

export function dimensionHintRank(name: string): number {
  const n = String(name ?? '');
  for (let i = 0; i < DIMENSION_HINT_TIERS.length; i++) {
    if (DIMENSION_HINT_TIERS[i].test(n)) return i;
  }
  return Number.POSITIVE_INFINITY;
}

export function metricHintRank(name: string): number {
  const n = String(name ?? '');
  for (let i = 0; i < METRIC_HINT_TIERS.length; i++) {
    if (METRIC_HINT_TIERS[i].test(n)) return i;
  }
  return Number.POSITIVE_INFINITY;
}

/** Pick a readable dimension: hinted, non-numeric, non-ID, low-cardinality-looking columns first. */
export function pickDimension(columns: ColumnMeta[]): string {
  if (!Array.isArray(columns) || columns.length === 0) return '';
  const usable = columns.filter((c) => !isIdLikeColumn(c.name));
  const pool = usable.length > 0 ? usable : columns;
  const nonNumeric = pool.filter((c) => !isNumericType(c.type));
  if (nonNumeric.length > 0) {
    const hinted = nonNumeric
      .map((c, index) => ({ c, index, rank: dimensionHintRank(c.name) }))
      .filter((x) => Number.isFinite(x.rank))
      .sort((a, b) => a.rank - b.rank || a.index - b.index);
    if (hinted.length > 0) return hinted[0].c.name;
    const lowCard = nonNumeric.filter((c) => !HIGH_CARDINALITY_HINT.test(c.name));
    return (lowCard[0] ?? nonNumeric[0]).name;
  }
  const hintedNumeric = pool
    .map((c, index) => ({ c, index, rank: dimensionHintRank(c.name) }))
    .filter((x) => Number.isFinite(x.rank))
    .sort((a, b) => a.rank - b.rank || a.index - b.index);
  if (hintedNumeric.length > 0) return hintedNumeric[0].c.name;
  return pool[0].name;
}

/** Pick a numeric metric: business-hint priority first, ID-like columns skipped. */
export function pickMetric(columns: ColumnMeta[]): string {
  if (!Array.isArray(columns) || columns.length === 0) return '';
  const numeric = columns
    .map((c, index) => ({ c, index }))
    .filter((x) => isNumericType(x.c.type) && !isIdLikeColumn(x.c.name))
    .map((x) => ({ ...x, rank: metricHintRank(x.c.name) }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index);
  return numeric[0]?.c.name ?? '';
}

function scatterAutoPool(columns: ColumnMeta[]): ColumnMeta[] {
  const numeric = columns
    .map((c, index) => ({ c, index }))
    .filter((x) => isNumericType(x.c.type));
  const nonId = numeric.filter((x) => !isIdLikeColumn(x.c.name));
  const base = nonId.length >= 2 ? nonId : numeric;
  return base
    .slice()
    .sort((a, b) => {
      const ra = metricHintRank(a.c.name);
      const rb = metricHintRank(b.c.name);
      if (ra !== rb) return ra - rb;
      const ia = isIdLikeColumn(a.c.name) ? 1 : 0;
      const ib = isIdLikeColumn(b.c.name) ? 1 : 0;
      if (ia !== ib) return ia - ib;
      return a.index - b.index;
    })
    .map((x) => x.c);
}

function pickBoxGroup(columns: ColumnMeta[], valueColumn: string): string {
  const x = pickDimension(columns);
  if (x && x !== valueColumn) return x;
  const others = columns.filter((c) => c.name !== valueColumn);
  return (
    others.find((c) => !isIdLikeColumn(c.name) && !isNumericType(c.type))?.name ??
    others.find((c) => !isIdLikeColumn(c.name))?.name ??
    others[0]?.name ??
    x
  );
}

// ── Defaults, validation and reconciliation ──────────────────────────────────

export function isChartType(value: unknown): value is ChartType {
  return typeof value === 'string' && (CHART_TYPES as readonly string[]).includes(value);
}

export function isChartAggregate(value: unknown): value is ChartAggregate {
  return typeof value === 'string' && (CHART_AGGREGATES as readonly string[]).includes(value);
}

export function aggregateOptionLabel(aggregate: ChartAggregate): string {
  const meta = AGGREGATE_META[aggregate];
  return meta ? `${meta.label} (${meta.sql})` : String(aggregate);
}

export function limitOptionLabel(type: ChartType, limit: number): string {
  if (type === 'scatter') return `Up to ${formatFullNumber(limit)} points`;
  return `Top ${limit}`;
}

/** Default limit when switching to a chart type or when a limit is not one of its presets. */
export function defaultLimitFor(type: ChartType): number {
  return type === 'scatter' ? SCATTER_MAX_POINTS : 10;
}

/** Normalize a limit to one of the UI presets for the given chart type. */
export function normalizeLimitForType(type: ChartType, limit: number): number {
  const allowed = CHART_LIMITS[type] ?? CHART_LIMITS.bar;
  if (allowed.includes(limit)) return limit;
  return defaultLimitFor(type);
}

/** Fresh, valid-where-possible default configuration inferred from the columns. */
export function defaultChartConfig(columns: ColumnMeta[], type: ChartType = 'bar'): ChartConfig {
  const safeType: ChartType = isChartType(type) ? type : 'bar';
  if (safeType === 'scatter') {
    const pool = scatterAutoPool(columns);
    return {
      type: 'scatter',
      xColumn: pool[0]?.name ?? '',
      yColumn: pool[1]?.name ?? '',
      aggregate: 'sum',
      limit: SCATTER_MAX_POINTS,
    };
  }
  if (safeType === 'box') {
    const yColumn = pickMetric(columns);
    return {
      type: 'box',
      xColumn: pickBoxGroup(columns, yColumn),
      yColumn,
      aggregate: 'sum',
      limit: 10,
    };
  }
  const xColumn = pickDimension(columns);
  const yColumn = pickMetric(columns);
  return {
    type: safeType,
    xColumn,
    yColumn,
    aggregate: yColumn ? 'sum' : 'count',
    limit: 10,
  };
}

export type ChartIssueField = 'columns' | 'x' | 'y' | 'aggregate' | 'type';

export interface ChartIssue {
  field: ChartIssueField;
  code: string;
  message: string;
}

function issue(field: ChartIssueField, code: string, message: string): ChartIssue {
  return { field, code, message };
}

/** Return every reason the configuration cannot produce a meaningful query. */
export function validateChartConfig(config: ChartConfig, columns: ColumnMeta[]): ChartIssue[] {
  const issues: ChartIssue[] = [];
  if (!Array.isArray(columns) || columns.length === 0) {
    return [issue('columns', 'no-columns', 'This result has no usable columns yet. Load the data or adjust the filters first.')];
  }
  if (!isChartType(config?.type)) {
    return [issue('type', 'bad-type', 'Unsupported chart type.')];
  }
  if (!isChartAggregate(config?.aggregate)) {
    issues.push(issue('aggregate', 'bad-aggregate', 'Unsupported aggregation.'));
  }
  const byName = new Map(columns.map((c) => [c.name, c]));
  const numeric = columns.filter((c) => isNumericType(c.type));
  const x = typeof config.xColumn === 'string' ? config.xColumn : '';
  const y = typeof config.yColumn === 'string' ? config.yColumn : '';

  if (config.type === 'bar' || config.type === 'line') {
    if (!x) {
      issues.push(issue('x', 'missing-x', 'Select a dimension column.'));
    } else if (!byName.has(x)) {
      issues.push(issue('x', 'unknown-x', `Dimension column "${x}" is no longer in this result.`));
    }
    if (config.aggregate !== 'count') {
      const yCol = byName.get(y);
      if (!y) {
        issues.push(issue('y', 'missing-y', 'Select a numeric column as the metric, or switch the aggregation to Count to tally rows.'));
      } else if (!yCol) {
        issues.push(issue('y', 'unknown-y', `Metric column "${y}" is no longer in this result.`));
      } else if (!isNumericType(yCol.type)) {
        issues.push(issue('y', 'bad-metric', `Metric column "${y}" isn't numeric; to count records instead, switch the aggregation to Count.`));
      }
    }
    return issues;
  }

  if (config.type === 'scatter') {
    if (numeric.length < 2) {
      const msg = numeric.length === 1
        ? `Scatter plots need at least two numeric columns; this result has only one: "${numeric[0].name}".`
        : 'Scatter plots need at least two numeric columns; this result has none.';
      issues.push(issue('columns', 'not-enough-numeric', msg));
      return issues;
    }
    const xCol = byName.get(x);
    const yCol = byName.get(y);
    if (!xCol) {
      issues.push(issue('x', !x ? 'missing-x' : 'unknown-x', !x ? 'Select a numeric column for the X axis.' : `X-axis column "${x}" is no longer in this result.`));
    } else if (!isNumericType(xCol.type)) {
      issues.push(issue('x', 'bad-x', `X-axis column "${x}" isn't numeric; scatter plots need numeric columns.`));
    }
    if (!yCol) {
      issues.push(issue('y', !y ? 'missing-y' : 'unknown-y', !y ? 'Select a numeric column for the Y axis.' : `Y-axis column "${y}" is no longer in this result.`));
    } else if (!isNumericType(yCol.type)) {
      issues.push(issue('y', 'bad-y', `Y-axis column "${y}" isn't numeric; scatter plots need numeric columns.`));
    }
    if (x && y && x === y && xCol && yCol && isNumericType(xCol.type) && isNumericType(yCol.type)) {
      issues.push(issue('x', 'same-axis', 'Choose two different numeric columns for the X and Y axes.'));
    }
    return issues;
  }

  // box
  if (!x) {
    issues.push(issue('x', 'missing-x', 'Select a group column.'));
  } else if (!byName.has(x)) {
    issues.push(issue('x', 'unknown-x', `Group column "${x}" is no longer in this result.`));
  }
  if (numeric.length === 0) {
    issues.push(issue('y', 'no-numeric', 'Box plots need at least one numeric column; this result has none.'));
  } else if (!y) {
    issues.push(issue('y', 'missing-y', 'Select a numeric column as the box plot value.'));
  } else {
    const yCol = byName.get(y);
    if (!yCol) {
      issues.push(issue('y', 'unknown-y', `Value column "${y}" is no longer in this result.`));
    } else if (!isNumericType(yCol.type)) {
      issues.push(issue('y', 'bad-metric', `Value column "${y}" isn't numeric; box plots need a numeric value column.`));
    }
  }
  return issues;
}

export interface ReconcileResult {
  config: ChartConfig;
  notices: string[];
  changed: boolean;
  issues: ChartIssue[];
}

export function sameChartConfig(a: ChartConfig, b: ChartConfig): boolean {
  return a.type === b.type
    && a.xColumn === b.xColumn
    && a.yColumn === b.yColumn
    && a.aggregate === b.aggregate
    && a.limit === b.limit;
}

function dedupeNotices(notices: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const n of notices) {
    if (n && !seen.has(n)) {
      seen.add(n);
      out.push(n);
    }
  }
  return out;
}

/**
 * Keep every still-valid selection and auto-adjust anything that became illegal.
 * Used when columns/result change and after manual field edits.
 */
export function reconcileChartConfig(input: ChartConfig, columns: ColumnMeta[]): ReconcileResult {
  const notices: string[] = [];
  let type: ChartType = isChartType(input.type) ? input.type : 'bar';
  if (type !== input.type) notices.push('Invalid chart type; reverted to Bar chart.');
  let aggregate: ChartAggregate = isChartAggregate(input.aggregate) ? input.aggregate : 'sum';
  if (aggregate !== input.aggregate) notices.push('Invalid aggregation; reverted to Sum.');
  let x = typeof input.xColumn === 'string' ? input.xColumn : '';
  let y = typeof input.yColumn === 'string' ? input.yColumn : '';
  let limit = normalizeLimitForType(type, input.limit);

  if (Array.isArray(columns) && columns.length > 0) {
    const byName = new Map(columns.map((c) => [c.name, c]));
    const names = new Set(byName.keys());
    const numeric = columns.filter((c) => isNumericType(c.type));

    if (type === 'bar' || type === 'line') {
      if (!names.has(x)) {
        const replacement = pickDimension(columns);
        if (x) notices.push(`Dimension column "${x}" is no longer in this result; selected "${replacement || '—'}" instead.`);
        x = replacement;
      }
      if (aggregate === 'count') {
        const yCol = byName.get(y);
        if (!yCol || !isNumericType(yCol.type)) {
          y = pickMetric(columns);
        }
      } else {
        const yCol = byName.get(y);
        if (!yCol || !isNumericType(yCol.type)) {
          const replacement = pickMetric(columns);
          if (replacement) {
            if (y) notices.push(`Metric column "${y}" doesn't fit this aggregation; switched to "${replacement}".`);
            y = replacement;
          } else {
            aggregate = 'count';
            y = '';
            notices.push('This result has no numeric column usable as a metric; switched to Count (rows).');
          }
        }
      }
      limit = normalizeLimitForType(type, limit);
    } else if (type === 'scatter') {
      const pool = scatterAutoPool(columns);
      if (numeric.length < 2) {
        const only = numeric[0]?.name ?? '';
        if (x !== only) {
          if (x) notices.push(`X axis "${x}" must be numeric; adjusted to ${only ? `"${only}"` : 'empty'}.`);
          x = only;
        }
        if (y) {
          notices.push(numeric.length === 1
            ? `Scatter plots need at least two numeric columns; this result has only one: "${only}".`
            : 'Scatter plots need at least two numeric columns; this result has none.');
          y = '';
        }
      } else {
        const xCol = byName.get(x);
        const yCol = byName.get(y);
        const xOk = Boolean(xCol && isNumericType(xCol.type));
        const yOk = Boolean(yCol && isNumericType(yCol.type));
        if (xOk && yOk && x !== y) {
          // both valid and distinct: preserve
        } else if (xOk && yOk && x === y) {
          const nextY = pool.find((c) => c.name !== x)?.name ?? '';
          if (nextY) {
            notices.push(`The X and Y axes can't use the same column; set the Y axis to "${nextY}".`);
            y = nextY;
          } else {
            notices.push('Scatter plots need two different numeric columns.');
            y = '';
          }
        } else if (xOk && !yOk) {
          const nextY = pool.find((c) => c.name !== x)?.name ?? '';
          if (nextY) {
            if (y) notices.push(`Y axis "${y}" must be numeric; adjusted to "${nextY}".`);
            else notices.push(`Selected numeric column "${nextY}" for the Y axis.`);
            y = nextY;
          } else {
            y = '';
          }
        } else if (!xOk && yOk) {
          const nextX = pool.find((c) => c.name !== y)?.name ?? '';
          if (nextX) {
            if (x) notices.push(`X axis "${x}" must be numeric; adjusted to "${nextX}".`);
            else notices.push(`Selected numeric column "${nextX}" for the X axis.`);
            x = nextX;
          } else {
            x = '';
          }
        } else {
          const a = pool[0]?.name ?? '';
          const b = pool[1]?.name ?? '';
          if (a) notices.push(`Selected numeric columns "${a}" and "${b || '—'}" for the scatter plot's X / Y axes.`);
          x = a;
          y = b;
        }
      }
      limit = normalizeLimitForType(type, limit);
    } else {
      // box
      const xCol = byName.get(x);
      if (!xCol) {
        const replacement = pickDimension(columns);
        if (x) notices.push(`Group column "${x}" is no longer in this result; selected "${replacement || '—'}" instead.`);
        x = replacement;
      }
      const yCol = byName.get(y);
      if (!yCol || !isNumericType(yCol.type)) {
        const replacement = pickMetric(columns);
        if (replacement) {
          if (y) notices.push(`Value column "${y}" isn't numeric; adjusted to "${replacement}".`);
          y = replacement;
        } else {
          if (y) notices.push(`Value column "${y}" isn't numeric.`);
          y = '';
        }
      }
      if (x && y && x === y && columns.length > 1) {
        const others = columns.filter((c) => c.name !== y);
        const replacement = pickDimension(others);
        if (replacement && replacement !== x) {
          notices.push(`Group and value columns can't be the same; set the group column to "${replacement}".`);
          x = replacement;
        }
      }
      limit = normalizeLimitForType(type, limit);
    }
  }

  const config: ChartConfig = { type, xColumn: x, yColumn: y, aggregate, limit };
  return { config, notices: dedupeNotices(notices), changed: !sameChartConfig(input, config), issues: validateChartConfig(config, columns) };
}

/**
 * Switch chart type while keeping the field selection as intact as possible.
 * Legality fixes happen in reconcileChartConfig and are surfaced as notices.
 */
export function switchChartType(current: ChartConfig, nextType: ChartType, columns: ColumnMeta[]): ReconcileResult {
  const target: ChartType = isChartType(nextType) ? nextType : 'bar';
  let candidate: ChartConfig = {
    ...current,
    type: target,
    limit: normalizeLimitForType(target, current.limit),
  };
  const find = (name: string) => columns.find((c) => c.name === name);
  if (target === 'scatter') {
    const xCol = find(current.xColumn);
    const yCol = find(current.yColumn);
    const xNum = Boolean(xCol && isNumericType(xCol.type));
    const yNum = Boolean(yCol && isNumericType(yCol.type));
    if (xNum && yNum && current.xColumn !== current.yColumn) {
      candidate = { ...candidate, xColumn: current.xColumn, yColumn: current.yColumn };
    } else if (yNum) {
      candidate = { ...candidate, xColumn: '', yColumn: current.yColumn };
    } else if (xNum) {
      candidate = { ...candidate, xColumn: current.xColumn, yColumn: '' };
    } else {
      candidate = { ...candidate, xColumn: '', yColumn: '' };
    }
  } else {
    candidate = { ...candidate, xColumn: current.xColumn, yColumn: current.yColumn };
  }
  return reconcileChartConfig(candidate, columns);
}

// ── SQL construction ─────────────────────────────────────────────────────────

/** Safely quote a DuckDB identifier (double quotes, doubled internal quotes). */
export function quoteIdent(name: string): string {
  return '"' + String(name ?? '').replace(/"/g, '""') + '"';
}

/** Trim surrounding whitespace and trailing statement terminators. */
export function stripSqlTerminator(sql: string): string {
  let s = typeof sql === 'string' ? sql.trim() : '';
  while (s.endsWith(';')) s = s.slice(0, -1).trimEnd();
  return s;
}

function positiveInt(value: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  const n = Math.floor(value);
  return n >= 1 ? n : fallback;
}

function sqlLimitFor(type: ChartType, limit: number): number {
  const fallback = type === 'scatter' ? SCATTER_MAX_POINTS : 10;
  const n = positiveInt(limit, fallback);
  return type === 'scatter' ? Math.min(n, SCATTER_MAX_POINTS) : n;
}

function aggregateExpression(aggregate: ChartAggregate, column: string): string {
  const cast = `TRY_CAST(${quoteIdent(column)} AS DOUBLE)`;
  switch (aggregate) {
    case 'sum': return `SUM(${cast})`;
    case 'avg': return `AVG(${cast})`;
    case 'count': return 'COUNT(*)';
    case 'min': return `MIN(${cast})`;
    case 'max': return `MAX(${cast})`;
    case 'median': return `MEDIAN(${cast})`;
    default: throw new Error('Unsupported aggregate: ' + String(aggregate));
  }
}

function wrapSourceSql(baseSql: string): string {
  const indented = baseSql.split('\n').map((line) => '    ' + line).join('\n');
  return `FROM (\n${indented}\n  ) AS _src`;
}

export interface ChartSqlSuccess {
  ok: true;
  sql: string;
  /** Number of rows to request with queryWindow / LIMIT. */
  rowLimit: number;
  type: ChartType;
}

export interface ChartSqlFailure {
  ok: false;
  error: string;
  issues: ChartIssue[];
  code: 'empty-sql' | 'invalid-config';
}

export type ChartSqlResult = ChartSqlSuccess | ChartSqlFailure;

/**
 * Build the DuckDB SQL for a chart. Never throws on bad configuration and never
 * interpolates anything except whitelisted aggregate functions, quoted identifiers
 * and positive integer limits.
 */
export function buildChartSql(baseSql: string, columns: ColumnMeta[], config: ChartConfig): ChartSqlResult {
  const source = stripSqlTerminator(baseSql);
  if (!source) {
    return {
      ok: false,
      error: 'No query result is available to chart yet.',
      issues: [issue('columns', 'empty-sql', 'No query result is available to chart yet.')],
      code: 'empty-sql',
    };
  }
  const issues = validateChartConfig(config, columns);
  if (issues.length > 0) {
    return { ok: false, error: issues[0].message, issues, code: 'invalid-config' };
  }
  // Defense in depth: validation already guards these, but never build SQL from
  // an unknown aggregate or chart type.
  if (!isChartType(config.type) || !isChartAggregate(config.aggregate)) {
    return { ok: false, error: 'Unsupported chart configuration.', issues: [issue('type', 'bad-config', 'Unsupported chart configuration.')], code: 'invalid-config' };
  }
  const fromClause = wrapSourceSql(source);
  const rowLimit = sqlLimitFor(config.type, config.limit);

  if (config.type === 'bar' || config.type === 'line') {
    const dim = quoteIdent(config.xColumn);
    const isCount = config.aggregate === 'count';
    const metricCast = isCount ? '' : `TRY_CAST(${quoteIdent(config.yColumn)} AS DOUBLE)`;
    const valueExpr = isCount ? 'COUNT(*)' : aggregateExpression(config.aggregate, config.yColumn);
    const where = [dim + ' IS NOT NULL'];
    if (!isCount) where.push(metricCast + ' IS NOT NULL');
    const orderBy = config.type === 'bar'
      ? `"__value" DESC NULLS LAST, ${dim} ASC NULLS LAST`
      : `${dim} ASC NULLS LAST`;
    const sql = [
      `SELECT CAST(${dim} AS VARCHAR) AS "__dim",`,
      `       ${valueExpr} AS "__value"`,
      fromClause,
      `WHERE ${where.join(' AND ')}`,
      `GROUP BY ${dim}`,
      `ORDER BY ${orderBy}`,
      `LIMIT ${rowLimit}`,
    ].join('\n');
    return { ok: true, sql, rowLimit, type: config.type };
  }

  if (config.type === 'scatter') {
    const x = quoteIdent(config.xColumn);
    const y = quoteIdent(config.yColumn);
    const xCast = `TRY_CAST(${x} AS DOUBLE)`;
    const yCast = `TRY_CAST(${y} AS DOUBLE)`;
    const sql = [
      `SELECT ${xCast} AS "__x", ${yCast} AS "__y"`,
      fromClause,
      `WHERE ${xCast} IS NOT NULL AND ${yCast} IS NOT NULL`,
      `LIMIT ${rowLimit}`,
    ].join('\n');
    return { ok: true, sql, rowLimit, type: 'scatter' };
  }

  // box plot: five-number summary per group using continuous quantiles.
  const group = quoteIdent(config.xColumn);
  const value = quoteIdent(config.yColumn);
  const valueCast = `TRY_CAST(${value} AS DOUBLE)`;
  const sql = [
    `SELECT CAST(${group} AS VARCHAR) AS "__group",`,
    `       MIN(${valueCast}) AS "__min",`,
    `       quantile_cont(${valueCast}, 0.25) AS "__q1",`,
    `       quantile_cont(${valueCast}, 0.5) AS "__median",`,
    `       quantile_cont(${valueCast}, 0.75) AS "__q3",`,
    `       MAX(${valueCast}) AS "__max"`,
    fromClause,
    `WHERE ${group} IS NOT NULL AND ${valueCast} IS NOT NULL`,
    `GROUP BY ${group}`,
    `ORDER BY COUNT(*) DESC, ${group} ASC NULLS LAST`,
    `LIMIT ${rowLimit}`,
  ].join('\n');
  return { ok: true, sql, rowLimit, type: 'box' };
}

// ── Formatting helpers ───────────────────────────────────────────────────────

export function toFiniteNumber(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'bigint') {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/** Full grouped number, e.g. 1234567.5 -> "1,234,567.5". */
export function formatFullNumber(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  const abs = Math.abs(value);
  if (abs > 0 && abs < 1e-6) return value.toExponential(2).replace('e+', 'e');
  const maxFraction = abs >= 1 ? 2 : 6;
  const fixed = value.toFixed(maxFraction);
  const [rawInt, rawFrac = ''] = fixed.split('.');
  const negative = rawInt.startsWith('-');
  const digits = negative ? rawInt.slice(1) : rawInt;
  const grouped = digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const frac = rawFrac.replace(/0+$/, '');
  return (negative ? '-' : '') + grouped + (frac ? '.' + frac : '');
}

/** Compact English number: K for >= 1e4, M for >= 1e6, B for >= 1e9, grouped digits below that. */
export function formatNumber(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  const abs = Math.abs(value);
  if (abs >= 1e9) return (value / 1e9).toFixed(2).replace(/\.?0+$/, '') + 'B';
  if (abs >= 1e6) return (value / 1e6).toFixed(2).replace(/\.?0+$/, '') + 'M';
  if (abs >= 1e4) return (value / 1e3).toFixed(2).replace(/\.?0+$/, '') + 'K';
  return formatFullNumber(value);
}

export function formatPercent(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return (value * 100).toFixed(1).replace(/\.0$/, '') + '%';
}

export function formatCorrelation(r: number | null | undefined): string {
  if (r === null || r === undefined || !Number.isFinite(r)) return '—';
  return (Math.abs(r) < 0.005 ? 0 : r).toFixed(2);
}

export function describeCorrelation(r: number | null | undefined): string {
  if (r === null || r === undefined || !Number.isFinite(r)) return 'Not available';
  const a = Math.abs(r);
  if (a < 0.3) return 'Almost no correlation';
  const dir = r > 0 ? 'positive' : 'negative';
  if (a >= 0.8) return `Strong ${dir} correlation`;
  if (a >= 0.5) return `Moderate ${dir} correlation`;
  return `Weak ${dir} correlation`;
}

/** Pearson correlation coefficient over finite points; null when undefined (<2 points / zero variance). */
export function computePearsonCorrelation(points: ReadonlyArray<{ x: number; y: number }>): number | null {
  const clean: Array<{ x: number; y: number }> = [];
  for (const p of points ?? []) {
    if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) clean.push({ x: p.x, y: p.y });
  }
  const n = clean.length;
  if (n < 2) return null;
  let sumX = 0;
  let sumY = 0;
  for (const p of clean) {
    sumX += p.x;
    sumY += p.y;
  }
  const meanX = sumX / n;
  const meanY = sumY / n;
  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  for (const p of clean) {
    const dx = p.x - meanX;
    const dy = p.y - meanY;
    sxx += dx * dx;
    syy += dy * dy;
    sxy += dx * dy;
  }
  if (!(sxx > 0) || !(syy > 0)) return null;
  const r = sxy / Math.sqrt(sxx * syy);
  if (!Number.isFinite(r)) return null;
  return Math.max(-1, Math.min(1, r));
}

// ── Normalized chart data ────────────────────────────────────────────────────

export interface BarPoint { label: string; value: number; }
export interface ScatterPoint { x: number; y: number; }
export interface BoxGroup { label: string; min: number; q1: number; median: number; q3: number; max: number; }

export type ChartData =
  | { type: 'bar' | 'line'; points: BarPoint[] }
  | { type: 'scatter'; points: ScatterPoint[] }
  | { type: 'box'; groups: BoxGroup[] };

function displayLabel(value: unknown): string {
  if (value === null || value === undefined) return '(Empty)';
  if (typeof value === 'string') return value === '' ? '(Empty)' : value;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? '(Empty)' : value.toISOString();
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }
  return String(value);
}

/** Normalize engine rows (positional arrays) into the typed series used by ECharts. */
export function normalizeChartRows(type: ChartType, rows: CellValue[][] | unknown[][]): ChartData {
  const list = Array.isArray(rows) ? rows : [];
  if (type === 'scatter') {
    const points: ScatterPoint[] = [];
    for (const row of list) {
      if (!Array.isArray(row) || row.length < 2) continue;
      const x = toFiniteNumber(row[0]);
      const y = toFiniteNumber(row[1]);
      if (x === null || y === null) continue;
      points.push({ x, y });
    }
    return { type: 'scatter', points };
  }
  if (type === 'box') {
    const groups: BoxGroup[] = [];
    for (const row of list) {
      if (!Array.isArray(row) || row.length < 6) continue;
      const min = toFiniteNumber(row[1]);
      const q1 = toFiniteNumber(row[2]);
      const median = toFiniteNumber(row[3]);
      const q3 = toFiniteNumber(row[4]);
      const max = toFiniteNumber(row[5]);
      if (min === null || q1 === null || median === null || q3 === null || max === null) continue;
      groups.push({ label: displayLabel(row[0]), min, q1, median, q3, max });
    }
    return { type: 'box', groups };
  }
  const points: BarPoint[] = [];
  for (const row of list) {
    if (!Array.isArray(row) || row.length < 2) continue;
    const value = toFiniteNumber(row[1]);
    if (value === null) continue;
    points.push({ label: displayLabel(row[0]), value });
  }
  return { type: type === 'line' ? 'line' : 'bar', points };
}

export function countChartPoints(data: ChartData | null | undefined): number {
  if (!data) return 0;
  if (data.type === 'box') return data.groups.length;
  return data.points.length;
}

// ── Titles, labels and export names ──────────────────────────────────────────

function plural(count: number, singular: string, pluralForm = singular + 's'): string {
  return `${count} ${count === 1 ? singular : pluralForm}`;
}

function joinZh(prefix: string, name: string): string {
  if (!prefix) return name;
  if (!name) return prefix;
  return prefix + ' ' + name;
}

/** Human label for the aggregated metric, e.g. Rows / Average amount. */
export function metricDisplayName(config: ChartConfig): string {
  if ((config.type === 'bar' || config.type === 'line') && config.aggregate === 'count') return 'Rows';
  const y = config.yColumn || 'Metric';
  if (config.aggregate === 'sum') return y;
  const meta = AGGREGATE_META[config.aggregate];
  if (!meta) return y;
  if (config.aggregate === 'median') return joinZh('Median', y);
  return meta.prefix ? joinZh(meta.prefix, y) : y;
}

/** Tooltip row label including the aggregate, e.g. Sales (Sum). */
export function metricTooltipLabel(config: ChartConfig): string {
  if ((config.type === 'bar' || config.type === 'line') && config.aggregate === 'count') return 'Rows';
  const meta = AGGREGATE_META[config.aggregate];
  const label = meta?.label ?? '';
  const y = config.yColumn || 'Metric';
  return label ? `${y} (${label})` : y;
}

/** Built-in chart title, e.g. "Sales · by Region". */
export function buildChartTitle(config: ChartConfig): string {
  const x = config.xColumn || 'Group';
  const y = config.yColumn || 'Value';
  if (config.type === 'scatter') return `${y} × ${x}`;
  if (config.type === 'box') return `${y} · ${joinZh('by', x)}`;
  return `${metricDisplayName(config)} · ${joinZh('by', x)}`;
}

export function buildChartAriaLabel(data: ChartData | null | undefined, config: ChartConfig): string {
  const title = buildChartTitle(config);
  if (!data) return title;
  if (data.type === 'scatter') return `Scatter plot: ${title}, ${plural(data.points.length, 'valid point')}`;
  if (data.type === 'box') return `Box plot: ${title}, ${plural(data.groups.length, 'group')}`;
  return `${data.type === 'line' ? 'Line chart' : 'Bar chart'}: ${title}, ${plural(data.points.length, 'group')}`;
}

function filenamePart(value: string, fallback: string): string {
  const cleaned = String(value ?? '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, 40);
  return cleaned || fallback;
}

/** Download name such as tablelens-bar-region-amount.png. */
export function buildChartFilename(config: ChartConfig): string {
  const x = filenamePart(config.xColumn, 'x');
  const isCount = (config.type === 'bar' || config.type === 'line') && config.aggregate === 'count';
  const y = filenamePart(isCount ? 'count' : config.yColumn, 'y');
  return `tablelens-${config.type}-${x}-${y}.png`;
}

// ── Insights ─────────────────────────────────────────────────────────────────

export type InsightTone = 'forest' | 'coral' | 'lime' | 'neutral';

export interface InsightChip {
  key: string;
  label: string;
  value: string;
  hint?: string;
  tone?: InsightTone;
}

export interface ChartInsight {
  chips: InsightChip[];
  narrative: string;
}

const EMPTY_INSIGHT: ChartInsight = { chips: [], narrative: '' };

/** Deterministic plain-language summary computed from the rendered chart data. */
export function computeChartInsight(data: ChartData | null | undefined, config: ChartConfig): ChartInsight {
  if (!data) return EMPTY_INSIGHT;
  if (data.type === 'bar' || data.type === 'line') {
    const points = data.points;
    if (points.length === 0) return EMPTY_INSIGHT;
    const n = points.length;
    const total = points.reduce((acc, p) => acc + p.value, 0);
    const mean = total / n;
    let maxPoint = points[0];
    for (let i = 1; i < n; i++) if (points[i].value > maxPoint.value) maxPoint = points[i];
    const share = total > 0 && maxPoint.value > 0 ? maxPoint.value / total : null;
    const metric = metricDisplayName(config);
    const topLabel = data.type === 'bar' ? 'Top group' : 'Peak';
    const countLabel = data.type === 'bar' ? 'Groups' : 'Data points';
    const chips: InsightChip[] = [
      { key: 'count', label: countLabel, value: String(n), hint: n >= config.limit ? `At limit ${config.limit}` : `Limit ${config.limit}`, tone: 'neutral' },
      { key: 'top', label: topLabel, value: maxPoint.label, hint: formatNumber(maxPoint.value), tone: 'coral' },
      { key: 'total', label: 'Total', value: formatNumber(total), hint: metric, tone: 'forest' },
      { key: 'mean', label: 'Mean', value: formatNumber(mean), hint: data.type === 'bar' ? 'Per group' : 'Per point', tone: 'neutral' },
    ];
    const shareText = share !== null ? `, accounting for ${formatPercent(share)} of total` : '';
    const narrative = data.type === 'bar'
      ? `Across ${plural(n, 'group')} of "${config.xColumn || 'group'}", "${maxPoint.label}" ranks first with ${metric} ${formatNumber(maxPoint.value)}${shareText}; total ${formatNumber(total)}, mean ${formatNumber(mean)}.`
      : `Across ${plural(n, 'data point')} of "${config.xColumn || 'dimension'}", ${metric} peaks at "${maxPoint.label}" (${formatNumber(maxPoint.value)})${shareText}; total ${formatNumber(total)}, mean ${formatNumber(mean)}.`;
    return { chips, narrative };
  }

  if (data.type === 'scatter') {
    const points = data.points;
    const n = points.length;
    if (n === 0) return EMPTY_INSIGHT;
    const r = computePearsonCorrelation(points);
    const meanX = points.reduce((acc, p) => acc + p.x, 0) / n;
    const meanY = points.reduce((acc, p) => acc + p.y, 0) / n;
    const atCap = n >= config.limit || n >= SCATTER_MAX_POINTS;
    const maxLabel = config.limit >= SCATTER_MAX_POINTS ? formatFullNumber(SCATTER_MAX_POINTS) : formatFullNumber(config.limit);
    const chips: InsightChip[] = [
      { key: 'count', label: 'Valid points', value: formatFullNumber(n), hint: atCap ? `At limit ${maxLabel}` : `Up to ${maxLabel} points`, tone: 'neutral' },
      { key: 'r', label: 'Correlation r', value: formatCorrelation(r), hint: describeCorrelation(r), tone: r !== null && r >= 0 ? 'coral' : 'forest' },
      { key: 'mean-x', label: 'Mean X', value: formatNumber(meanX), hint: config.xColumn || 'X axis', tone: 'neutral' },
      { key: 'mean-y', label: 'Mean Y', value: formatNumber(meanY), hint: config.yColumn || 'Y axis', tone: 'neutral' },
    ];
    const capNote = atCap ? ' (based on the points shown; point limit reached)' : ' (based on the points shown)';
    const narrative = r === null
      ? `${plural(n, 'valid point')}; "${config.xColumn || 'X'}" or "${config.yColumn || 'Y'}" shows no meaningful variation, so the Pearson correlation can't be computed.`
      : `${plural(n, 'valid point')}; Pearson correlation r = ${formatCorrelation(r)}. ${describeCorrelation(r)}${capNote}.`;
    return { chips, narrative };
  }

  // box
  if (data.type !== 'box') return EMPTY_INSIGHT;
  const groups = data.groups;
  const n = groups.length;
  if (n === 0) return EMPTY_INSIGHT;
  let topMedian = groups[0];
  let globalMin = groups[0].min;
  let globalMax = groups[0].max;
  for (const g of groups) {
    if (g.median > topMedian.median) topMedian = g;
    if (g.min < globalMin) globalMin = g.min;
    if (g.max > globalMax) globalMax = g.max;
  }
  const metric = config.yColumn || 'Value';
  const chips: InsightChip[] = [
    { key: 'count', label: 'Groups', value: String(n), hint: n >= config.limit ? `At limit ${config.limit}` : `Up to ${config.limit} groups`, tone: 'neutral' },
    { key: 'top', label: 'Top median group', value: topMedian.label, hint: formatNumber(topMedian.median), tone: 'coral' },
    { key: 'median', label: 'Highest median', value: formatNumber(topMedian.median), hint: metric, tone: 'forest' },
    { key: 'range', label: 'Overall range', value: `${formatNumber(globalMin)} – ${formatNumber(globalMax)}`, hint: 'Min – max', tone: 'neutral' },
  ];
  const narrative = `Compared ${plural(n, 'group')}; "${topMedian.label}" has the highest median for "${metric}" (${formatNumber(topMedian.median)}), with an overall range from ${formatNumber(globalMin)} to ${formatNumber(globalMax)}.`;
  return { chips, narrative };
}

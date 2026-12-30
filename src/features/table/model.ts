// Pure layout, formatting and filter helpers for the data preview grid.
// Kept free of React / DOM so the tricky parts can be unit-tested.
import type {
  ColumnMeta, ColumnTypeFamily, QuickFilter, SortState, ViewFilterOperator,
} from '../../types';
import type { CellValue } from '../../engine/types';
import { newId } from '../../lib/id';

// ── Grid geometry ────────────────────────────────────────────────────────────

export const ROW_HEIGHT = 32;
export const HEADER_HEIGHT = 42;
/** Sticky row-number column width (kept within 50–56px). */
export const ROW_NUMBER_WIDTH = 56;
export const MIN_COLUMN_WIDTH = 80;
export const MAX_COLUMN_WIDTH = 520;
export const DEFAULT_WIDTH_MIN = 120;
export const DEFAULT_WIDTH_MAX = 220;
export const MAX_FROZEN_COLUMNS = 3;
/** Rows fetched per window request. Offsets are aligned to this value. */
export const CHUNK_SIZE = 200;
/** Up to this many rows the grid scrolls continuously (32M px, under browser limits). */
export const SEGMENT_THRESHOLD = 1_000_000;
/** Larger results are split into 500k-row segments (16M px each). */
export const SEGMENT_SIZE = 500_000;
export const OVERSCAN_ROWS = 6;
export const PREFETCH_CHUNKS = 1;
export const MAX_CONCURRENT_REQUESTS = 6;
export const MAX_CACHED_CHUNKS = 80;
export const FILTER_VALUE_LIMIT = 80;
export const FILTER_DEBOUNCE_MS = 200;

export function clampValue(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function formatCount(value: number): string {
  if (!Number.isFinite(value)) return '0';
  const negative = value < 0;
  const digits = String(Math.trunc(Math.abs(value)));
  const grouped = digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return negative ? '-' + grouped : grouped;
}

/** 1-based inclusive visible row window for a segment. */
export interface VisibleRowRange {
  /** 0-based first visible row within the segment. */
  first: number;
  /** 0-based last visible row within the segment (-1 when empty). */
  last: number;
}

/**
 * The sticky header covers the first 42px of the scrollport, so the first
 * unoccluded row starts at content y = scrollTop + HEADER_HEIGHT, while the
 * row itself starts at content y = HEADER_HEIGHT + index * ROW_HEIGHT.
 */
export function computeVisibleRowRange(scrollTop: number, viewportHeight: number, rowCount: number): VisibleRowRange {
  if (!Number.isFinite(rowCount) || rowCount <= 0) return { first: 0, last: -1 };
  const top = Math.max(0, Number.isFinite(scrollTop) ? scrollTop : 0);
  const height = Number.isFinite(viewportHeight) ? Math.max(0, viewportHeight) : 0;
  const first = clampValue(Math.floor(top / ROW_HEIGHT), 0, rowCount - 1);
  // When the viewport is shorter than the header, keep at least the first row.
  const effectiveHeight = height <= HEADER_HEIGHT ? ROW_HEIGHT + HEADER_HEIGHT + 1 : height;
  const lastRaw = Math.floor((top + effectiveHeight - HEADER_HEIGHT - 1) / ROW_HEIGHT);
  const last = clampValue(Math.max(first, lastRaw), first, rowCount - 1);
  return { first, last };
}

export function formatRowSpan(startRow: number, endRow: number): string {
  return `Rows ${formatCount(startRow)}–${formatCount(endRow)}`;
}

export function formatTotalRows(totalRows: number): string {
  return `${formatCount(totalRows)} ${totalRows === 1 ? 'row' : 'rows'} total`;
}

export interface SegmentPlan {
  segmented: boolean;
  totalSegments: number;
  segmentIndex: number;
  segmentStart: number;
  segmentRowCount: number;
}

/**
 * Row counts up to 1,000,000 scroll continuously (1M × 32px = 32M px, within
 * Chrome's maximum layout height). Above that the grid renders one 500k-row
 * segment at a time so the scroll height never exceeds the browser limit.
 */
export function getSegmentPlan(rowCount: number, requestedSegment = 0): SegmentPlan {
  const total = Math.max(0, Math.floor(Number.isFinite(rowCount) ? rowCount : 0));
  if (total <= SEGMENT_THRESHOLD) {
    return { segmented: false, totalSegments: 1, segmentIndex: 0, segmentStart: 0, segmentRowCount: total };
  }
  const totalSegments = Math.ceil(total / SEGMENT_SIZE);
  const segmentIndex = clampValue(Math.floor(requestedSegment), 0, totalSegments - 1);
  const segmentStart = segmentIndex * SEGMENT_SIZE;
  return {
    segmented: true,
    totalSegments,
    segmentIndex,
    segmentStart,
    segmentRowCount: Math.min(SEGMENT_SIZE, total - segmentStart),
  };
}

export interface ChunkPlan {
  /** Global chunk indices covering the visible rows. */
  visibleChunks: number[];
  /** Adjacent chunks to prefetch (next side first, then previous). */
  prefetchChunks: number[];
  totalChunks: number;
}

/** Plan which 200-row chunks to request for an absolute visible row range. */
export function getChunkPlan(
  rowCount: number,
  firstVisibleRow: number,
  lastVisibleRow: number,
  prefetchChunks: number = PREFETCH_CHUNKS,
  chunkSize: number = CHUNK_SIZE,
): ChunkPlan {
  const total = Math.max(0, Math.floor(rowCount));
  if (total === 0 || chunkSize <= 0) return { visibleChunks: [], prefetchChunks: [], totalChunks: 0 };
  const totalChunks = Math.ceil(total / chunkSize);
  const firstRow = clampValue(Math.floor(firstVisibleRow), 0, total - 1);
  const lastRow = clampValue(Math.max(firstRow, Math.floor(lastVisibleRow)), firstRow, total - 1);
  const firstChunk = Math.min(Math.floor(firstRow / chunkSize), totalChunks - 1);
  const lastChunk = Math.min(Math.floor(lastRow / chunkSize), totalChunks - 1);
  const visibleChunks: number[] = [];
  for (let chunk = firstChunk; chunk <= lastChunk; chunk++) visibleChunks.push(chunk);
  const prefetch: number[] = [];
  const depth = Math.max(0, Math.floor(prefetchChunks));
  for (let step = 1; step <= depth; step++) {
    const next = lastChunk + step;
    if (next < totalChunks) prefetch.push(next);
  }
  for (let step = 1; step <= depth; step++) {
    const prev = firstChunk - step;
    if (prev >= 0) prefetch.push(prev);
  }
  return { visibleChunks, prefetchChunks: prefetch, totalChunks };
}

export function getChunkOffset(chunkIndex: number, chunkSize: number = CHUNK_SIZE): number {
  return chunkIndex * chunkSize;
}

export function getChunkLimit(rowCount: number, offset: number, chunkSize: number = CHUNK_SIZE): number {
  return clampValue(rowCount - offset, 0, chunkSize);
}

// ── Column widths & freeze layout ───────────────────────────────────────────

const WIDE_CHAR_RE = /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]/;

export function estimateTextWidth(text: string, latinPx = 7.2, widePx = 12.5): number {
  let total = 0;
  for (const ch of String(text ?? '')) total += WIDE_CHAR_RE.test(ch) ? widePx : latinPx;
  return total;
}

export function columnTypeFamily(type: string): ColumnTypeFamily {
  const t = String(type ?? '').toUpperCase();
  if (/BOOL/.test(t)) return 'boolean';
  // Temporal must be tested before numeric: INTERVAL contains "INT".
  if (/(TIMESTAMP|DATETIME|DATE|TIME|INTERVAL)/.test(t)) return 'temporal';
  if (/(INT|DECIMAL|NUMERIC|DOUBLE|FLOAT|REAL|HUGEINT|UBIGINT|UINTEGER|USMALLINT|UTINYINT)/.test(t)) return 'number';
  if (/(CHAR|TEXT|STRING|VARCHAR|UUID|JSON|BLOB|LIST|STRUCT|MAP|ENUM)/.test(t)) return 'string';
  return 'other';
}

const TEXT_LIKE_NAME_RE = /(name|title|description|desc|address|email|url|remark|note|comment|备注|名称|姓名|描述|地址|标题|内容|说明|详情|公司|产品|原因|反馈)/i;
const TIMESTAMP_NAME_RE = /(timestamp|datetime|created|updated|_at$|时间)/i;

/** Heuristic default width in the 120–220px range based on column name + type. */
export function computeDefaultColumnWidth(column: Pick<ColumnMeta, 'name' | 'type'>): number {
  const name = String(column?.name ?? '');
  const type = String(column?.type ?? '');
  const family = columnTypeFamily(type);
  let base: number;
  switch (family) {
    case 'number':
      base = 132;
      break;
    case 'boolean':
      base = 120;
      break;
    case 'temporal':
      if (/TIMESTAMP|DATETIME/.test(type.toUpperCase()) || TIMESTAMP_NAME_RE.test(name)) base = 188;
      else if (/DATE/.test(type.toUpperCase())) base = 142;
      else base = 132;
      break;
    case 'string':
      base = TEXT_LIKE_NAME_RE.test(name) ? 196 : 168;
      break;
    default:
      base = 160;
  }
  const nameWidth = Math.ceil(estimateTextWidth(name)) + 66; // sort icon + menu button + padding
  return clampValue(Math.max(base, nameWidth), DEFAULT_WIDTH_MIN, DEFAULT_WIDTH_MAX);
}

export function resolveColumnWidth(
  column: Pick<ColumnMeta, 'name' | 'type'>,
  columnWidths: Record<string, number>,
  defaultWidth: number = computeDefaultColumnWidth(column),
): number {
  const stored = columnWidths?.[column.name];
  if (typeof stored === 'number' && Number.isFinite(stored)) {
    return clampValue(Math.round(stored), MIN_COLUMN_WIDTH, MAX_COLUMN_WIDTH);
  }
  return defaultWidth;
}

export interface ResolvedColumn {
  name: string;
  type: string;
  family: ColumnTypeFamily;
  index: number;
  width: number;
  defaultWidth: number;
  frozen: boolean;
  /** Rightmost frozen column: draws the separating shadow. */
  freezeEdge: boolean;
  /** Sticky left offset (px) for frozen columns, null otherwise. */
  left: number | null;
}

export interface ColumnModel {
  columns: ResolvedColumn[];
  totalWidth: number;
  frozenColumns: ResolvedColumn[];
}

/** Frozen columns follow original column order, limited to 3. */
export function effectiveFrozenColumns(columns: Array<Pick<ColumnMeta, 'name'>>, frozenColumns: string[]): string[] {
  const wanted = new Set(frozenColumns ?? []);
  const result: string[] = [];
  for (const column of columns) {
    if (wanted.has(column.name)) {
      result.push(column.name);
      if (result.length >= MAX_FROZEN_COLUMNS) break;
    }
  }
  return result;
}

export function buildColumnModel(
  columns: ColumnMeta[],
  columnWidths: Record<string, number>,
  frozenColumns: string[],
): ColumnModel {
  const wanted = new Set(frozenColumns ?? []);
  let frozenTaken = 0;
  let cursor = ROW_NUMBER_WIDTH;
  let totalWidth = ROW_NUMBER_WIDTH;
  let lastFrozenIndex = -1;
  const resolved: ResolvedColumn[] = [];
  for (let i = 0; i < columns.length; i++) {
    const meta = columns[i];
    const defaultWidth = computeDefaultColumnWidth(meta);
    const width = resolveColumnWidth(meta, columnWidths, defaultWidth);
    const frozen = wanted.has(meta.name) && frozenTaken < MAX_FROZEN_COLUMNS;
    let left: number | null = null;
    if (frozen) {
      frozenTaken += 1;
      left = cursor;
      cursor += width;
      lastFrozenIndex = i;
    }
    totalWidth += width;
    resolved.push({
      name: meta.name,
      type: meta.type,
      family: columnTypeFamily(meta.type),
      index: i,
      width,
      defaultWidth,
      frozen,
      freezeEdge: false,
      left,
    });
  }
  if (lastFrozenIndex >= 0) resolved[lastFrozenIndex].freezeEdge = true;
  return { columns: resolved, totalWidth, frozenColumns: resolved.filter((c) => c.frozen) };
}

// ── Cell presentation ───────────────────────────────────────────────────────

export type CellPresentationKind = 'null' | 'boolean' | 'numeric' | 'text' | 'empty';

export interface CellPresentation {
  kind: CellPresentationKind;
  display: string;
  title: string;
  copyText: string;
  numeric: boolean;
  mono: boolean;
}

const NUMERIC_STRING_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

/**
 * Decide how a value is displayed. Engine output is JSON-safe, but we still
 * accept bigint defensively and align numeric-looking strings in numeric
 * columns (DECIMAL comes back as a precision-preserving string).
 */
export function presentCell(raw: CellValue | bigint | undefined, family: ColumnTypeFamily = 'other'): CellPresentation {
  if (raw === null || raw === undefined) {
    return { kind: 'null', display: 'NULL', title: 'Null (NULL)', copyText: '', numeric: false, mono: true };
  }
  if (typeof raw === 'boolean') {
    const text = raw ? 'true' : 'false';
    return { kind: 'boolean', display: text, title: 'Boolean: ' + text, copyText: text, numeric: false, mono: true };
  }
  if (typeof raw === 'number') {
    const text = String(raw);
    return { kind: 'numeric', display: text, title: text, copyText: text, numeric: true, mono: true };
  }
  if (typeof raw === 'bigint') {
    const text = raw.toString();
    return { kind: 'numeric', display: text, title: text, copyText: text, numeric: true, mono: true };
  }
  const text = String(raw);
  if (text.length === 0) {
    return { kind: 'empty', display: '""', title: 'Empty string (length 0)', copyText: '', numeric: false, mono: true };
  }
  if (family === 'boolean' && (text === 'true' || text === 'false')) {
    return { kind: 'boolean', display: text, title: 'Boolean: ' + text, copyText: text, numeric: false, mono: true };
  }
  if (family === 'number' && NUMERIC_STRING_RE.test(text.trim())) {
    return { kind: 'numeric', display: text, title: text, copyText: text, numeric: true, mono: true };
  }
  return {
    kind: 'text',
    display: text,
    title: text,
    copyText: text,
    numeric: false,
    mono: family === 'temporal' || family === 'other',
  };
}

// ── Quick filter helpers ────────────────────────────────────────────────────

export type ConditionOperator = Exclude<ViewFilterOperator, 'in'>;

export interface FilterOperatorOption {
  value: ConditionOperator;
  label: string;
  needsValue: boolean;
}

export const FILTER_OPERATORS: readonly FilterOperatorOption[] = [
  { value: 'eq', label: 'equals', needsValue: true },
  { value: 'neq', label: 'does not equal', needsValue: true },
  { value: 'contains', label: 'contains', needsValue: true },
  { value: 'not_contains', label: 'does not contain', needsValue: true },
  { value: 'starts_with', label: 'starts with', needsValue: true },
  { value: 'ends_with', label: 'ends with', needsValue: true },
  { value: 'gt', label: 'is greater than', needsValue: true },
  { value: 'gte', label: 'is greater than or equal to', needsValue: true },
  { value: 'lt', label: 'is less than', needsValue: true },
  { value: 'lte', label: 'is less than or equal to', needsValue: true },
  { value: 'is_null', label: 'is empty', needsValue: false },
  { value: 'is_not_null', label: 'is not empty', needsValue: false },
];

export const OPERATOR_LABELS: Record<ViewFilterOperator, string> = {
  eq: 'equals',
  neq: 'does not equal',
  contains: 'contains',
  not_contains: 'does not contain',
  starts_with: 'starts with',
  ends_with: 'ends with',
  gt: 'is greater than',
  gte: 'is greater than or equal to',
  lt: 'is less than',
  lte: 'is less than or equal to',
  is_null: 'is empty',
  is_not_null: 'is not empty',
  in: 'is one of',
};

export function filterOperatorNeedsValue(operator: ViewFilterOperator): boolean {
  return operator !== 'is_null' && operator !== 'is_not_null';
}

export function truncateChipValue(value: string, max = 18): string {
  const chars = Array.from(value);
  if (chars.length <= max) return value;
  return chars.slice(0, max).join('') + '…';
}

export interface FilterDescription {
  column: string;
  operatorLabel: string;
  valueText: string;
  full: string;
}

export function describeQuickFilter(filter: QuickFilter): FilterDescription {
  const column = filter.column;
  const operatorLabel = OPERATOR_LABELS[filter.operator] ?? filter.operator;
  if (filter.operator === 'is_null' || filter.operator === 'is_not_null') {
    return { column, operatorLabel, valueText: '', full: column + ' ' + operatorLabel };
  }
  if (filter.operator === 'in') {
    const values = Array.isArray(filter.values) ? filter.values : [];
    const display = values.map((v) => (v === '' ? '(empty string)' : v));
    const valueText = display.length === 0
      ? '(empty list)'
      : display.length <= 2
        ? display.join(', ')
        : display.slice(0, 2).join(', ') + ', and ' + (display.length - 2) + ' more';
    const full = column + ' ' + operatorLabel + ' ' + (display.length ? display.join(', ') : '(empty list)');
    return { column, operatorLabel, valueText, full };
  }
  const raw = filter.value ?? '';
  const display = raw === '' ? '(empty string)' : raw;
  return { column, operatorLabel, valueText: truncateChipValue(display), full: column + ' ' + operatorLabel + ' ' + display };
}

export interface SortDescription {
  column: string;
  directionLabel: string;
  full: string;
}

export function describeSort(sort: SortState | null): SortDescription | null {
  if (!sort) return null;
  const directionLabel = sort.direction === 'asc' ? 'ascending' : 'descending';
  return { column: sort.column, directionLabel, full: sort.column + ' ' + directionLabel };
}

export interface CreateQuickFilterInput {
  column: string;
  operator: ViewFilterOperator;
  value?: string;
  values?: string[];
}

export function createQuickFilter(input: CreateQuickFilterInput): QuickFilter {
  const filter: QuickFilter = {
    id: newId('qf'),
    column: input.column,
    operator: input.operator,
  };
  if (input.operator === 'in') filter.values = [...(input.values ?? [])];
  else if (filterOperatorNeedsValue(input.operator)) filter.value = input.value ?? '';
  return filter;
}

export interface ValueOption {
  /** Stable selection key; '\u0000null' for the null option. */
  key: string;
  value: string | null;
  count: number;
  isNull: boolean;
}

/** Normalize engine ColumnValue[] defensively (engine excludes NULLs today). */
export function normalizeColumnValues(raw: ReadonlyArray<{ value: unknown; count: unknown }> | null | undefined): ValueOption[] {
  const seen = new Set<string>();
  const result: ValueOption[] = [];
  for (const item of raw ?? []) {
    if (!item || typeof item !== 'object') continue;
    const count = typeof item.count === 'number' && Number.isFinite(item.count) ? Math.max(0, item.count) : 0;
    const rawValue = item.value;
    const isNull = rawValue === null || rawValue === undefined;
    const value = isNull ? null : String(rawValue);
    const key = isNull ? '\u0000null' : 'v:' + value;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push({ key, value, count, isNull });
  }
  return result;
}

export function displayValueOption(value: string | null): string {
  if (value === null) return 'NULL';
  if (value === '') return '(empty string)';
  return value;
}

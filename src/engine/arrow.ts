// Arrow value conversion helpers. DuckDB returns Arrow record batches; dates and
// decimals need type-aware conversion before they reach React / export writers.
import type { ColumnMeta } from '../types';
import type { CellValue } from './types';

export interface ArrowFieldLike {
  name: string;
  type: { toString(): string };
}

export interface ArrowVectorLike {
  get(index: number): unknown;
}

export interface ArrowBatchLike {
  numRows: number;
  numCols: number;
  schema: { fields: ArrowFieldLike[] };
  getChildAt(index: number): ArrowVectorLike | null;
}

const pad = (value: number, length = 2): string => String(value).padStart(length, '0');

function formatEpoch(ms: number, withTime: boolean): string {
  if (!Number.isFinite(ms)) return String(ms);
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return String(ms);
  const date = pad(d.getUTCFullYear(), 4) + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate());
  if (!withTime) return date;
  return date + ' ' + pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes()) + ':' + pad(d.getUTCSeconds());
}

function formatTimeMicros(value: number | bigint, scale: number): string {
  let micros = typeof value === 'bigint' ? value : BigInt(Math.round(value));
  if (scale === 1000 || scale === 3) micros = micros * 1000n;
  else if (scale === 1_000_000) micros = micros;
  else if (scale === 1_000_000_000) micros = micros / 1000n;
  if (micros < 0n) micros = -micros;
  const totalSeconds = Number(micros / 1_000_000n);
  const fraction = micros % 1_000_000n;
  const h = Math.floor(totalSeconds / 3600) % 24;
  const m = Math.floor((totalSeconds % 3600) / 60);
  const s = totalSeconds % 60;
  const base = pad(h) + ':' + pad(m) + ':' + pad(s);
  return fraction === 0n ? base : base + '.' + String(fraction).padStart(6, '0').replace(/0+$/, '');
}

function decimalToCell(rawValue: unknown, scale: number): CellValue {
  let raw = '';
  try {
    raw = String(rawValue);
  } catch {
    raw = '';
  }
  raw = raw.trim();
  if (!raw) return null;
  const negative = raw.startsWith('-');
  const digits = raw.replace(/^[+-]/, '').replace(/[^0-9]/g, '');
  if (!digits) return String(rawValue);
  let text: string;
  if (scale > 0) {
    const padded = digits.padStart(scale + 1, '0');
    text = padded.slice(0, padded.length - scale) + '.' + padded.slice(padded.length - scale);
  } else {
    text = digits;
  }
  if (negative) text = '-' + text;
  const num = Number(text);
  if (Number.isFinite(num) && digits.length <= 15) return num;
  return text;
}

/** Convert an Arrow value into a JSON-safe display cell. */
export function normalizeCell(value: unknown, typeString = ''): CellValue {
  if (value === null || value === undefined) return null;
  const type = String(typeString || '');
  if (value instanceof Date) {
    return formatEpoch(value.getTime(), !/^Date32|^Date64/i.test(type));
  }
  if (/^Timestamp/i.test(type) && (typeof value === 'number' || typeof value === 'bigint')) {
    return formatEpoch(Number(value), true);
  }
  if (/^Date32|^Date64/i.test(type) && (typeof value === 'number' || typeof value === 'bigint')) {
    return formatEpoch(Number(value), false);
  }
  if (/^Time64|^Time32/i.test(type)) {
    if (typeof value === 'number' || typeof value === 'bigint') {
      const scale = /MICROSECOND/i.test(type) ? 1_000_000 : /NANOSECOND/i.test(type) ? 1_000_000_000 : /MILLISECOND/i.test(type) ? 1000 : 1;
      return formatTimeMicros(value, scale);
    }
  }
  if (/^Decimal/i.test(type)) {
    const m = /^Decimal\[(\d+)e([+-]?\d+)\]/i.exec(type);
    const scale = m ? Number(m[2]) : 0;
    return decimalToCell(value, scale);
  }
  if (typeof value === 'bigint') {
    const num = Number(value);
    return Number.isSafeInteger(num) ? num : value.toString();
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return String(value);
    return value;
  }
  if (typeof value === 'boolean' || typeof value === 'string') return value;
  if (value instanceof Uint8Array) return '[BLOB ' + value.byteLength + ' bytes]';
  if (Array.isArray(value)) {
    try {
      return JSON.stringify(value, (_key, item) => (typeof item === 'bigint' ? item.toString() : item));
    } catch {
      return String(value);
    }
  }
  if (typeof value === 'object') {
    const maybe = value as { toJSON?: () => unknown; toString?: () => string };
    if (typeof maybe.toJSON === 'function') {
      try {
        const json = maybe.toJSON();
        if (json !== value) return normalizeCell(json, type);
      } catch {
        /* fallthrough */
      }
    }
    try {
      return JSON.stringify(value, (_key, item) => (typeof item === 'bigint' ? item.toString() : item));
    } catch {
      return typeof maybe.toString === 'function' ? maybe.toString() : String(value);
    }
  }
  return String(value);
}

/** Convert an Arrow value for the XLSX writer: keep real numbers and Dates, stringify unsafe values. */
export function normalizeXlsxValue(value: unknown, typeString = ''): unknown {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value;
  const type = String(typeString || '');
  if (/^Timestamp|^Date32|^Date64/i.test(type)) {
    if (typeof value === 'number' || typeof value === 'bigint') {
      const ms = Number(value);
      const d = new Date(ms);
      if (!Number.isNaN(d.getTime())) {
        // Arrow timestamps are UTC epoch ms; Excel dates are wall-clock values with no timezone.
        return new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds(), d.getUTCMilliseconds());
      }
    }
  }
  if (/^Time32|^Time64/i.test(type)) return normalizeCell(value, type);
  if (/^Decimal/i.test(type)) {
    const m = /^Decimal\[(\d+)e([+-]?\d+)\]/i.exec(type);
    const cell = decimalToCell(value, m ? Number(m[2]) : 0);
    return typeof cell === 'number' ? cell : cell ?? null;
  }
  if (typeof value === 'boolean' || typeof value === 'string') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : String(value);
  if (typeof value === 'bigint') {
    const num = Number(value);
    return Number.isSafeInteger(num) ? num : value.toString();
  }
  return normalizeCell(value, type);
}

export function mapArrowType(typeString: string): string {
  const t = String(typeString || '');
  if (/^Timestamp/i.test(t)) return 'TIMESTAMP';
  if (/^Date32|^Date64/i.test(t)) return 'DATE';
  if (/^Time32|^Time64/i.test(t)) return 'TIME';
  const m = /^Decimal\[(\d+)e([+-]?\d+)\]/i.exec(t);
  if (m) return 'DECIMAL(' + m[1] + ',' + Math.max(0, Number(m[2])) + ')';
  const map: Record<string, string> = {
    Int8: 'TINYINT', Int16: 'SMALLINT', Int32: 'INTEGER', Int64: 'BIGINT',
    Uint8: 'UTINYINT', Uint16: 'USMALLINT', Uint32: 'UINTEGER', Uint64: 'UBIGINT',
    Float32: 'FLOAT', Float64: 'DOUBLE', Bool: 'BOOLEAN',
    Utf8: 'VARCHAR', LargeUtf8: 'VARCHAR', Binary: 'BLOB', LargeBinary: 'BLOB',
    Null: 'NULL',
  };
  const base = t.replace(/<.*$/, '');
  if (map[base]) return map[base];
  if (/^List|^FixedSizeList|^LargeList/i.test(t)) return 'LIST';
  if (/^Struct/i.test(t)) return 'STRUCT';
  if (/^Map/i.test(t)) return 'MAP';
  return base || 'VARCHAR';
}

export function columnsFromBatchSchema(batch: ArrowBatchLike): ColumnMeta[] {
  return batch.schema.fields.map((field) => ({
    name: field.name,
    type: mapArrowType(String(field.type)),
    nullable: true,
  }));
}

function batchFieldTypes(batch: ArrowBatchLike): string[] {
  return batch.schema.fields.map((field) => String(field.type));
}

/** Extract all rows from Arrow batches as cell arrays (preserves column order & duplicate names). */
export function rowsFromBatches(batches: ArrowBatchLike[], maxRows = Infinity): CellValue[][] {
  const out: CellValue[][] = [];
  let remaining = maxRows;
  for (const batch of batches) {
    if (remaining <= 0) break;
    const types = batchFieldTypes(batch);
    const vectors = types.map((_, index) => batch.getChildAt(index));
    const limit = Math.min(batch.numRows, remaining);
    for (let r = 0; r < limit; r++) {
      const row: CellValue[] = new Array(vectors.length);
      for (let c = 0; c < vectors.length; c++) {
        row[c] = normalizeCell(vectors[c]?.get(r), types[c]);
      }
      out.push(row);
    }
    remaining -= limit;
  }
  return out;
}

/** Extract rows for the XLSX writer from a single batch (keeps Date/number types). */
export function xlsxRowsFromBatch(batch: ArrowBatchLike): unknown[][] {
  const types = batchFieldTypes(batch);
  const vectors = types.map((_, index) => batch.getChildAt(index));
  const rows: unknown[][] = [];
  for (let r = 0; r < batch.numRows; r++) {
    const row: unknown[] = new Array(vectors.length);
    for (let c = 0; c < vectors.length; c++) {
      row[c] = normalizeXlsxValue(vectors[c]?.get(r), types[c]);
    }
    rows.push(row);
  }
  return rows;
}

/** Normalize numbers that may arrive as BigInt from Arrow aggregates. */
export function toNumber(value: unknown, fallback = 0): number {
  if (typeof value === 'number') return Number.isFinite(value) ? value : fallback;
  if (typeof value === 'bigint') {
    const n = Number(value);
    return Number.isFinite(n) ? n : fallback;
  }
  if (typeof value === 'string') {
    const n = Number(value);
    return Number.isFinite(n) ? n : fallback;
  }
  return fallback;
}
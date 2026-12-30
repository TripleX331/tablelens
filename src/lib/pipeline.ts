// Pipeline SQL compiler for TableLens.
//
// Pure, deterministic compiler: turns pipeline steps + quick filters + sort into a
// readable, fully quoted DuckDB SQL query. Every identifier goes through quoteIdent()
// and every literal through quoteLiteral(); types/operators are whitelisted. The
// compiler also simulates the output schema step by step, so later steps can refer
// to renamed / split / merged columns, and incomplete or stale steps are skipped
// safely instead of producing broken SQL.

import type {
  CastTargetType, ColumnMeta, FilterOperator, PipelineStep, PipelineStepType,
  QuickFilter, SortState, ViewFilterOperator,
} from '../types';

// ── Metadata (shared with the clean workspace UI) ────────────────────────────

export type StepCategory = 'filter' | 'rows' | 'columns' | 'text';

export interface StepMeta {
  type: PipelineStepType;
  label: string;
  description: string;
  category: StepCategory;
}

export interface StepCategoryMeta {
  id: StepCategory;
  label: string;
  hint: string;
}

export const STEP_CATEGORIES: readonly StepCategoryMeta[] = [
  { id: 'filter', label: 'Filter', hint: 'Keep the rows you need by condition' },
  { id: 'rows', label: 'Rows', hint: 'Clean up empty rows and duplicate records' },
  { id: 'columns', label: 'Columns', hint: 'Rename, convert, drop, split, and merge' },
  { id: 'text', label: 'Text', hint: 'Trim whitespace from text columns' },
];

export const STEP_META: Record<PipelineStepType, StepMeta> = {
  filter: { type: 'filter', label: 'Filter', description: 'Keep rows that match a condition', category: 'filter' },
  removeEmptyRows: { type: 'removeEmptyRows', label: 'Remove empty rows', description: 'Remove rows where the selected columns are all empty or whitespace', category: 'rows' },
  deduplicate: { type: 'deduplicate', label: 'Deduplicate', description: 'Keep unique records by full row or selected columns', category: 'rows' },
  trim: { type: 'trim', label: 'Trim whitespace', description: 'Remove leading and trailing whitespace from text columns', category: 'text' },
  renameColumn: { type: 'renameColumn', label: 'Rename column', description: 'Give a column a clearer name', category: 'columns' },
  castColumn: { type: 'castColumn', label: 'Change type', description: 'Convert types safely with TRY_CAST; values that fail become NULL', category: 'columns' },
  splitColumn: { type: 'splitColumn', label: 'Split column', description: 'Split one column into several by a delimiter', category: 'columns' },
  mergeColumns: { type: 'mergeColumns', label: 'Merge columns', description: 'Join several columns into one, ignoring NULLs automatically', category: 'columns' },
  dropColumns: { type: 'dropColumns', label: 'Drop columns', description: 'Remove columns you no longer need from the result', category: 'columns' },
  removeEmptyColumns: { type: 'removeEmptyColumns', label: 'Drop empty columns', description: 'Remove columns that are entirely empty or whitespace', category: 'columns' },
};

export const STEP_ORDER: readonly PipelineStepType[] = [
  'filter', 'removeEmptyRows', 'deduplicate', 'trim',
  'renameColumn', 'castColumn', 'splitColumn', 'mergeColumns', 'dropColumns', 'removeEmptyColumns',
];

const STEP_TYPE_SET: ReadonlySet<string> = new Set<string>(Object.keys(STEP_META));

export const CAST_TARGET_TYPES: readonly CastTargetType[] = [
  'INTEGER', 'BIGINT', 'DOUBLE', 'DECIMAL(18,2)', 'VARCHAR', 'BOOLEAN', 'DATE', 'TIMESTAMP',
];

export const CAST_TARGET_LABELS: Record<CastTargetType, string> = {
  INTEGER: 'Whole number · INTEGER',
  BIGINT: 'Integer · BIGINT',
  DOUBLE: 'Decimal · DOUBLE',
  'DECIMAL(18,2)': 'Fixed decimal · DECIMAL(18,2)',
  VARCHAR: 'Text · VARCHAR',
  BOOLEAN: 'Boolean · BOOLEAN',
  DATE: 'Date · DATE',
  TIMESTAMP: 'Timestamp · TIMESTAMP',
};

const CAST_TARGET_SET: ReadonlySet<string> = new Set<string>(CAST_TARGET_TYPES);

export type OperatorInput = 'none' | 'single' | 'pair' | 'list';

export interface OperatorMeta {
  value: FilterOperator;
  label: string;
  hint: string;
  input: OperatorInput;
}

export const FILTER_OPERATOR_LABELS: Record<FilterOperator, string> = {
  eq: 'equals',
  neq: 'does not equal',
  gt: 'is greater than',
  gte: 'is greater than or equal to',
  lt: 'is less than',
  lte: 'is less than or equal to',
  contains: 'contains',
  not_contains: 'does not contain',
  starts_with: 'starts with',
  ends_with: 'ends with',
  is_null: 'is empty',
  is_not_null: 'is not empty',
  in: 'is one of',
  between: 'is between',
};

const OPERATOR_DEFS: ReadonlyArray<{ value: FilterOperator; input: OperatorInput; hint: string }> = [
  { value: 'eq', input: 'single', hint: 'Exactly matches the value you enter' },
  { value: 'neq', input: 'single', hint: 'Does not match the value you enter (NULLs do not match)' },
  { value: 'gt', input: 'single', hint: 'Greater than the value you enter' },
  { value: 'gte', input: 'single', hint: 'Greater than or equal to the value you enter' },
  { value: 'lt', input: 'single', hint: 'Less than the value you enter' },
  { value: 'lte', input: 'single', hint: 'Less than or equal to the value you enter' },
  { value: 'contains', input: 'single', hint: 'Text contains the fragment (case-insensitive)' },
  { value: 'not_contains', input: 'single', hint: 'Text does not contain the fragment (case-insensitive)' },
  { value: 'starts_with', input: 'single', hint: 'Text starts with the fragment (case-insensitive)' },
  { value: 'ends_with', input: 'single', hint: 'Text ends with the fragment (case-insensitive)' },
  { value: 'is_null', input: 'none', hint: 'Keep only rows where this column is NULL' },
  { value: 'is_not_null', input: 'none', hint: 'Keep only rows where this column is not NULL' },
  { value: 'in', input: 'list', hint: 'Column value matches any value in the list' },
  { value: 'between', input: 'pair', hint: 'Column value falls within the inclusive range [lower, upper]' },
];

export const FILTER_OPERATORS: readonly OperatorMeta[] = OPERATOR_DEFS.map((def) => ({
  ...def,
  label: FILTER_OPERATOR_LABELS[def.value],
}));

export const FILTER_OPERATOR_BY_VALUE: Record<FilterOperator, OperatorMeta> = Object.fromEntries(
  FILTER_OPERATORS.map((meta) => [meta.value, meta]),
) as Record<FilterOperator, OperatorMeta>;

const FILTER_OPERATOR_SET: ReadonlySet<string> = new Set<string>(Object.keys(FILTER_OPERATOR_LABELS));

export const VIEW_FILTER_OPERATORS: readonly ViewFilterOperator[] = [
  'eq', 'neq', 'contains', 'not_contains', 'starts_with', 'ends_with',
  'gt', 'gte', 'lt', 'lte', 'is_null', 'is_not_null', 'in',
];

const VIEW_FILTER_OPERATOR_SET: ReadonlySet<string> = new Set<string>(VIEW_FILTER_OPERATORS);

// ── Small runtime-safe helpers ───────────────────────────────────────────────

function asString(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === null || value === undefined) return '';
  return String(value);
}

function hasText(value: unknown): boolean {
  return asString(value).trim().length > 0;
}

function columnList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of value) {
    const name = asString(item);
    if (!name || seen.has(name)) continue;
    seen.add(name);
    out.push(name);
  }
  return out;
}

/** Strip control characters so user data can never break out of a SQL line comment. */
function hasControlChars(value: string): boolean {
  return /[\u0000-\u001f\u007f\u2028\u2029]/.test(value);
}

function commentSafe(text: string): string {
  return asString(text).replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function displayText(value: unknown, max = 26): string {
  const text = commentSafe(asString(value));
  if (!text) return '';
  return text.length > max ? text.slice(0, Math.max(1, max - 1)) + '…' : text;
}

function colRef(name: unknown): string {
  const text = displayText(name);
  return text ? '"' + text + '"' : '"no column selected"';
}

function valueRef(value: unknown): string {
  const text = displayText(value, 22);
  return text ? '"' + text + '"' : '"to be filled"';
}

function separatorRef(value: unknown): string {
  const raw = asString(value);
  if (raw === '') return 'empty separator';
  const visible = raw.replace(/\s/g, (ch) => ch === ' ' ? '␣' : ch === '\t' ? '⇥' : ch === '\n' ? '↵' : '␣');
  return '"' + displayText(visible, 16) + '"';
}

function listRef(items: string[], max = 3): string {
  if (items.length === 0) return 'no columns selected';
  const shown = items.slice(0, max).map((item) => colRef(item));
  const rest = items.length - shown.length;
  return shown.join(', ') + (rest > 0 ? `, and ${rest} more` : '');
}

function missingColumnReason(column: string): string {
  return `Column "${displayText(column) || 'unnamed'}" no longer exists`;
}

// ── SQL quoting (the only places identifiers/literals enter SQL) ─────────────

/** Quote a DuckDB identifier with double quotes (internal quotes are doubled). */
export function quoteIdent(name: string): string {
  return '"' + asString(name).replace(/\u0000/g, '').replace(/"/g, '""') + '"';
}

/** Quote a DuckDB string literal with single quotes (internal quotes are doubled). */
export function quoteLiteral(value: string): string {
  return "'" + asString(value).replace(/\u0000/g, '').replace(/'/g, "''") + "'";
}

// ── Column type helpers ──────────────────────────────────────────────────────

function baseType(type: unknown): string {
  return asString(type).trim().toUpperCase().replace(/\s+/g, ' ');
}

function isCollectionType(type: unknown): boolean {
  const t = baseType(type);
  return t.includes('[') || t.endsWith(']');
}

export function isNumericColumnType(type: string): boolean {
  const t = baseType(type);
  if (!t || isCollectionType(t)) return false;
  return /^(?:TINYINT|SMALLINT|INTEGER|INT|BIGINT|HUGEINT|UTINYINT|USMALLINT|UINTEGER|UBIGINT|UHUGEINT|INT1|INT2|INT4|INT8|FLOAT|FLOAT4|FLOAT8|REAL|DOUBLE|DECIMAL|NUMERIC)(?:\s*\(.*\))?$/.test(t);
}

export function isBooleanColumnType(type: string): boolean {
  const t = baseType(type);
  return t === 'BOOLEAN' || t === 'BOOL';
}

export function isStringColumnType(type: string): boolean {
  const t = baseType(type);
  if (!t || isCollectionType(t)) return false;
  return /^(?:VARCHAR|CHAR|BPCHAR|TEXT|STRING)(?:\s*\(.*\))?$/.test(t);
}

export function isTemporalColumnType(type: string): boolean {
  const t = baseType(type);
  if (!t || isCollectionType(t)) return false;
  return /^(?:DATE|TIME|TIMETZ|DATETIME|TIMESTAMP|TIMESTAMPTZ|TIMESTAMP WITH TIME ZONE|TIMESTAMP WITHOUT TIME ZONE|TIME WITH TIME ZONE|TIME WITHOUT TIME ZONE)(?:\s*\(.*\))?$/.test(t);
}

function isOrderableColumnType(type: string): boolean {
  const t = baseType(type);
  return !/^(?:MAP|UNION)\b/.test(t);
}

// ── Literals & conditions ────────────────────────────────────────────────────

const NUMERIC_LITERAL_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const TRUE_TOKENS = new Set(['true', 't', '1', 'yes', 'y', '是', '真']);
const FALSE_TOKENS = new Set(['false', 'f', '0', 'no', 'n', '否', '假']);

function normalizeNumericLiteral(text: string): string {
  return text.replace(/^([+-]?)\./, (_match, sign: string) => (sign || '') + '0.');
}

/**
 * Turn a user-typed value into a safe SQL literal for a column of the given type.
 * - numeric column + numeric value → bare number
 * - boolean column + recognizable value → TRUE / FALSE
 * - everything else → quoted string literal (DuckDB coerces dates/timestamps from strings)
 */
export function sqlValueLiteral(value: string, columnType?: string): string {
  const raw = asString(value);
  const trimmed = raw.trim();
  if (columnType && isNumericColumnType(columnType) && NUMERIC_LITERAL_RE.test(trimmed)) {
    return normalizeNumericLiteral(trimmed);
  }
  if (columnType && isBooleanColumnType(columnType)) {
    const lowered = trimmed.toLowerCase();
    if (TRUE_TOKENS.has(lowered)) return 'TRUE';
    if (FALSE_TOKENS.has(lowered)) return 'FALSE';
  }
  return quoteLiteral(raw);
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (char) => '\\' + char);
}

/** Resolve the candidate list for an `in` filter from `values` (preferred) or a comma-separated `value`. */
function resolveInValues(values: unknown, value: unknown): string[] {
  const fromArray = Array.isArray(values) ? values.map((item) => asString(item).trim()).filter((item) => item.length > 0) : [];
  if (fromArray.length > 0) return fromArray;
  return asString(value).split(/[,，\n]/).map((item) => item.trim()).filter((item) => item.length > 0);
}

function filterStructuralIssue(operator: string, value: unknown, value2: unknown, values: unknown): string | null {
  if (!FILTER_OPERATOR_SET.has(operator)) return 'Choose a filter operator';
  if (operator === 'is_null' || operator === 'is_not_null') return null;
  if (operator === 'in') {
    return resolveInValues(values, value).length > 0 ? null : 'Enter at least one value to match';
  }
  if (operator === 'between') {
    return hasText(value) && hasText(value2) ? null : 'Fill in both the lower and upper bounds';
  }
  return hasText(value) ? null : 'Enter a value to compare';
}

/** Build the boolean SQL expression for one filter / quick filter. Returns null when incomplete. */
function buildCondition(
  column: string,
  columnType: string,
  operator: string,
  value: unknown,
  value2: unknown,
  values: unknown,
): string | null {
  if (filterStructuralIssue(operator, value, value2, values) !== null) return null;
  const col = quoteIdent(column);
  const compare: Record<string, string> = { eq: '=', neq: '<>', gt: '>', gte: '>=', lt: '<', lte: '<=' };
  if (operator in compare) {
    return `${col} ${compare[operator]} ${sqlValueLiteral(asString(value), columnType)}`;
  }
  switch (operator) {
    case 'contains':
    case 'not_contains':
    case 'starts_with':
    case 'ends_with': {
      const escaped = escapeLike(asString(value));
      const pattern = operator === 'starts_with' ? escaped + '%'
        : operator === 'ends_with' ? '%' + escaped
          : '%' + escaped + '%';
      const liked = `CAST(${col} AS VARCHAR) ILIKE ${quoteLiteral(pattern)} ESCAPE '\\'`;
      return operator === 'not_contains' ? `NOT (${liked})` : liked;
    }
    case 'is_null':
      return `${col} IS NULL`;
    case 'is_not_null':
      return `${col} IS NOT NULL`;
    case 'in': {
      const list = resolveInValues(values, value);
      if (list.length === 0) return null;
      return `${col} IN (${list.map((item) => sqlValueLiteral(item, columnType)).join(', ')})`;
    }
    case 'between': {
      const low = sqlValueLiteral(asString(value), columnType);
      const high = sqlValueLiteral(asString(value2), columnType);
      return `${col} BETWEEN ${low} AND ${high}`;
    }
    default:
      return null;
  }
}

// ── Step metadata helpers ────────────────────────────────────────────────────

export function stepTitle(step: PipelineStep): string {
  if (!step || typeof step !== 'object') return 'Unknown step';
  const type = asString((step as { type?: unknown }).type);
  return STEP_TYPE_SET.has(type) ? STEP_META[type as PipelineStepType].label : 'Unknown step';
}

export function stepSummary(step: PipelineStep): string {
  if (!step || typeof step !== 'object') return '';
  switch (step.type) {
    case 'filter': {
      const op = asString(step.operator);
      const label = FILTER_OPERATOR_LABELS[op as FilterOperator] ?? 'matches';
      const col = colRef(step.column);
      if (op === 'is_null' || op === 'is_not_null') return `${col} ${label}`;
      if (op === 'in') {
        const values = resolveInValues(step.values, step.value);
        const shown = values.length > 0
          ? values.slice(0, 3).map((item) => valueRef(item)).join(', ') + (values.length > 3 ? `, and ${values.length - 3} more` : '')
          : '"to be filled"';
        return `${col} ${label} ${shown}`;
      }
      if (op === 'between') return `${col} ${label} ${valueRef(step.value)} and ${valueRef(step.value2)}`;
      return `${col} ${label} ${valueRef(step.value)}`;
    }
    case 'removeEmptyRows': {
      const targets = columnList(step.columns);
      return targets.length === 0 ? 'Check all columns for empty values' : `Check ${listRef(targets)} for empty values`;
    }
    case 'deduplicate': {
      const targets = columnList(step.columns);
      return targets.length === 0 ? 'Duplicate only when the entire row matches' : `Deduplicate by ${listRef(targets)}`;
    }
    case 'renameColumn': {
      const next = asString(step.newName).trim();
      return `${colRef(step.column)} → ${next ? '"' + displayText(next) + '"' : '"new name to be filled"'}`;
    }
    case 'castColumn': {
      const target = asString(step.targetType);
      const label = CAST_TARGET_LABELS[target as CastTargetType] ?? (target || 'target type to be selected');
      return `${colRef(step.column)} → ${label}`;
    }
    case 'dropColumns': {
      const targets = columnList(step.columns);
      return targets.length === 0 ? 'No columns selected to drop yet' : `Drop ${listRef(targets)}`;
    }
    case 'removeEmptyColumns': {
      const targets = columnList(step.columns);
      return targets.length === 0 ? 'Probe for empty columns or select them' : `Drop ${listRef(targets)}`;
    }
    case 'splitColumn': {
      const names = Array.isArray(step.newColumns) ? step.newColumns.map((item) => displayText(item)).filter(Boolean) : [];
      const delim = asString(step.delimiter);
      const count = names.length;
      const namesText = count > 0 ? `${count} ${count === 1 ? 'column' : 'columns'}: ${listRef(names)}` : '"new columns to be filled"';
      return `Split ${colRef(step.column)} by ${delim === '' ? '"delimiter to be filled"' : separatorRef(delim)} into ${namesText}${step.dropOriginal ? ' (drop original)' : ''}`;
    }
    case 'mergeColumns': {
      const sources = columnList(step.columns);
      const next = asString(step.newColumn).trim();
      const sep = asString(step.separator);
      return `Merge ${sources.length > 0 ? listRef(sources) : 'no columns selected'} (joined with ${separatorRef(sep)}) → ${next ? '"' + displayText(next) + '"' : '"new name to be filled"'}${step.dropSource ? ', drop source columns' : ''}`;
    }
    case 'trim': {
      const targets = columnList(step.columns);
      return targets.length === 0 ? 'Trim all text columns' : `Trim whitespace from ${listRef(targets)}`;
    }
    default:
      return '';
  }
}

// ── Structural validation ────────────────────────────────────────────────────

/**
 * Check whether a step has all the user input it needs (independent of the dataset schema).
 * Returns a human-readable reason when incomplete, or null when complete.
 */
export function stepIssue(step: PipelineStep): string | null {
  if (!step || typeof step !== 'object') return 'Invalid step';
  const type = asString((step as { type?: unknown }).type);
  if (!STEP_TYPE_SET.has(type)) return 'Unsupported step type';
  switch (step.type) {
    case 'filter':
      return filterStructuralIssue(asString(step.operator), step.value, step.value2, step.values);
    case 'removeEmptyRows':
    case 'deduplicate':
    case 'trim':
      return null;
    case 'renameColumn': {
      if (!asString(step.column)) return 'Choose a column to rename';
      const next = asString(step.newName).trim();
      if (!next) return 'Enter a new column name';
      if (hasControlChars(next)) return 'The new column name cannot contain line breaks or control characters';
      if (next === step.column) return 'The new column name is the same as the current name';
      return null;
    }
    case 'castColumn': {
      if (!asString(step.column)) return 'Choose a column to convert';
      if (!CAST_TARGET_SET.has(asString(step.targetType))) return 'Choose a valid target type';
      return null;
    }
    case 'dropColumns':
      return columnList(step.columns).length > 0 ? null : 'Choose columns to drop';
    case 'removeEmptyColumns':
      return columnList(step.columns).length > 0 ? null : 'No empty columns selected to drop yet';
    case 'splitColumn': {
      if (!asString(step.column)) return 'Choose a column to split';
      if (asString(step.delimiter) === '') return 'Enter a delimiter';
      if (!Array.isArray(step.newColumns) || step.newColumns.length === 0) return 'Add at least 1 new column';
      const names = step.newColumns.map((item) => asString(item).trim());
      if (names.some((name) => name === '')) return 'New column names cannot be empty';
      if (names.some((name) => hasControlChars(name))) return 'New column names cannot contain line breaks or control characters';
      if (new Set(names).size !== names.length) return 'New column names cannot duplicate each other';
      return null;
    }
    case 'mergeColumns': {
      if (columnList(step.columns).length < 2) return 'Choose at least 2 columns to merge';
      const next = asString(step.newColumn).trim();
      if (!next) return 'Enter a new column name';
      if (hasControlChars(next)) return 'The new column name cannot contain line breaks or control characters';
      return null;
    }
    default:
      return 'Unsupported step type';
  }
}

export function isStepComplete(step: PipelineStep): boolean {
  return stepIssue(step) === null;
}

// ── Schema simulation + SQL generation for one step ──────────────────────────

interface StepOutcome {
  applied: boolean;
  reason?: string;
  sql?: string;
  schema: ColumnMeta[];
  title: string;
  summary: string;
}

function cloneColumns(columns: ColumnMeta[]): ColumnMeta[] {
  return columns.map((column) => ({ ...column }));
}

function normalizeColumns(columns: unknown): ColumnMeta[] {
  if (!Array.isArray(columns)) return [];
  const seen = new Set<string>();
  const out: ColumnMeta[] = [];
  for (const raw of columns) {
    if (!raw || typeof raw !== 'object') continue;
    const meta = raw as ColumnMeta;
    const name = asString(meta.name);
    if (!name || seen.has(name)) continue;
    seen.add(name);
    out.push({ ...meta, name, type: asString(meta.type) || 'VARCHAR' });
  }
  return out;
}

function splitNewNames(value: unknown): { names: string[]; hasEmpty: boolean } {
  if (!Array.isArray(value)) return { names: [], hasEmpty: false };
  const raw = value.map((item) => asString(item).trim());
  return { names: raw.filter((item) => item.length > 0), hasEmpty: raw.some((item) => item.length === 0) };
}

function compileStep(step: PipelineStep, schema: ColumnMeta[], source: string): StepOutcome {
  const title = stepTitle(step);
  const summary = stepSummary(step);
  const base: StepOutcome = { applied: false, schema, title, summary };
  const issue = stepIssue(step);
  if (issue) return { ...base, reason: issue };
  const schemaMap = new Map(schema.map((column) => [column.name, column] as const));

  switch (step.type) {
    case 'filter': {
      const meta = schemaMap.get(step.column);
      if (!meta) return { ...base, reason: missingColumnReason(step.column) };
      const condition = buildCondition(meta.name, meta.type, step.operator, step.value, step.value2, step.values);
      if (!condition) return { ...base, reason: 'The filter condition is incomplete' };
      return { ...base, applied: true, sql: `SELECT *\nFROM ${source}\nWHERE ${condition}` };
    }

    case 'removeEmptyRows': {
      const requested = columnList(step.columns);
      const targets = requested.length === 0
        ? schema.map((column) => column.name)
        : requested.filter((name) => schemaMap.has(name));
      if (targets.length === 0) {
        return { ...base, reason: requested.length > 0 ? 'None of the selected columns exist anymore' : 'There are no columns to check' };
      }
      const checks = targets.map((name) => `COALESCE(TRIM(CAST(${quoteIdent(name)} AS VARCHAR)), '') = ''`);
      const where = [
        'WHERE NOT (',
        ...checks.map((check, index) => (index === 0 ? `  ${check}` : `  AND ${check}`)),
        ')',
      ].join('\n');
      return { ...base, applied: true, summary: requested.length > 0 ? `Check ${listRef(targets)} for empty values` : summary, sql: `SELECT *\nFROM ${source}\n${where}` };
    }

    case 'deduplicate': {
      if (schema.length === 0) return { ...base, reason: 'There are no columns available' };
      const requested = columnList(step.columns);
      if (requested.length === 0) {
        return { ...base, applied: true, sql: `SELECT DISTINCT *\nFROM ${source}` };
      }
      const partition = requested.filter((name) => schemaMap.has(name));
      if (partition.length === 0) return { ...base, reason: 'None of the selected dedupe columns exist anymore' };
      const orderColumns = schema.filter((column) => isOrderableColumnType(column.type)).map((column) => quoteIdent(column.name));
      const over = orderColumns.length > 0
        ? [
          'ROW_NUMBER() OVER (',
          `  PARTITION BY ${partition.map(quoteIdent).join(', ')}`,
          `  ORDER BY ${orderColumns.join(', ')}`,
          ')',
        ].join('\n')
        : `ROW_NUMBER() OVER (PARTITION BY ${partition.map(quoteIdent).join(', ')})`;
      return { ...base, applied: true, summary: `Deduplicate by ${listRef(partition)}`, sql: `SELECT *\nFROM ${source}\nQUALIFY ${over} = 1` };
    }

    case 'renameColumn': {
      if (!schemaMap.has(step.column)) return { ...base, reason: missingColumnReason(step.column) };
      const nextName = asString(step.newName).trim();
      if (!nextName) return { ...base, reason: 'Enter a new column name' };
      if (hasControlChars(nextName)) return { ...base, reason: 'The new column name cannot contain line breaks or control characters' };
      if (nextName === step.column) return { ...base, reason: 'The new column name is the same as the current name' };
      if (schema.some((column) => column.name === nextName)) {
        return { ...base, reason: `A column named "${displayText(nextName)}" already exists` };
      }
      const nextSchema = schema.map((column) => column.name === step.column ? { ...column, name: nextName } : column);
      return {
        ...base,
        applied: true,
        schema: nextSchema,
        sql: `SELECT * RENAME (${quoteIdent(step.column)} AS ${quoteIdent(nextName)})\nFROM ${source}`,
      };
    }

    case 'castColumn': {
      const target = asString(step.targetType);
      if (!CAST_TARGET_SET.has(target)) return { ...base, reason: 'Unsupported target type' };
      if (!schemaMap.has(step.column)) return { ...base, reason: missingColumnReason(step.column) };
      const nextSchema = schema.map((column) => column.name === step.column ? { ...column, type: target } : column);
      return {
        ...base,
        applied: true,
        schema: nextSchema,
        sql: `SELECT * REPLACE (TRY_CAST(${quoteIdent(step.column)} AS ${target}) AS ${quoteIdent(step.column)})\nFROM ${source}`,
      };
    }

    case 'dropColumns':
    case 'removeEmptyColumns': {
      const requested = columnList(step.columns).filter((name) => schemaMap.has(name));
      if (requested.length === 0) {
        return { ...base, reason: step.type === 'removeEmptyColumns' ? 'No empty columns selected to drop yet' : 'None of the selected columns exist anymore' };
      }
      const dropSet = new Set(requested);
      const remaining = schema.filter((column) => !dropSet.has(column.name));
      if (remaining.length === 0) return { ...base, reason: 'You cannot drop every column' };
      return {
        ...base,
        applied: true,
        summary: `Drop ${listRef(requested)}`,
        schema: remaining,
        sql: `SELECT * EXCLUDE (${requested.map(quoteIdent).join(', ')})\nFROM ${source}`,
      };
    }

    case 'trim': {
      const requested = columnList(step.columns);
      const targets = requested.length === 0
        ? schema.filter((column) => isStringColumnType(column.type)).map((column) => column.name)
        : requested.filter((name) => schemaMap.has(name));
      if (targets.length === 0) {
        return { ...base, reason: requested.length > 0 ? 'None of the selected columns exist anymore' : 'There are no text columns to trim' };
      }
      const expressions = targets.map((name) => {
        const meta = schemaMap.get(name);
        const ident = quoteIdent(name);
        return meta && isStringColumnType(meta.type)
          ? `TRIM(${ident}) AS ${ident}`
          : `TRIM(CAST(${ident} AS VARCHAR)) AS ${ident}`;
      });
      const replaceSql = expressions.length === 1
        ? `SELECT * REPLACE (${expressions[0]})`
        : ['SELECT * REPLACE (', ...expressions.map((expr, i) => `  ${expr}${i < expressions.length - 1 ? ',' : ''}`), ')'].join('\n');
      const targetSet = new Set(targets);
      const nextSchema = schema.map((column) => targetSet.has(column.name) ? { ...column, type: 'VARCHAR' } : column);
      return { ...base, applied: true, summary: requested.length > 0 ? `Trim whitespace from ${listRef(targets)}` : summary, schema: nextSchema, sql: `${replaceSql}\nFROM ${source}` };
    }

    case 'splitColumn': {
      if (!schemaMap.has(step.column)) return { ...base, reason: missingColumnReason(step.column) };
      const delimiter = asString(step.delimiter);
      if (delimiter === '') return { ...base, reason: 'Enter a delimiter' };
      const { names, hasEmpty } = splitNewNames(step.newColumns);
      if (names.length === 0) return { ...base, reason: 'Add at least 1 new column' };
      if (hasEmpty) return { ...base, reason: 'New column names cannot be empty' };
      if (names.some((name) => hasControlChars(name))) return { ...base, reason: 'New column names cannot contain line breaks or control characters' };
      if (new Set(names).size !== names.length) return { ...base, reason: 'New column names cannot duplicate each other' };
      const dropOriginal = Boolean(step.dropOriginal);
      const kept = schema.filter((column) => !(dropOriginal && column.name === step.column));
      const keptNames = new Set(kept.map((column) => column.name));
      const conflict = names.find((name) => keptNames.has(name));
      if (conflict) return { ...base, reason: `New column name "${displayText(conflict)}" duplicates an existing column` };
      const parts = `string_split(CAST(${quoteIdent(step.column)} AS VARCHAR), ${quoteLiteral(delimiter)})`;
      const expressions = names.map((name, index) => `NULLIF(${parts}[${index + 1}], '') AS ${quoteIdent(name)}`);
      const selectLines = [
        'SELECT',
        dropOriginal ? `  * EXCLUDE (${quoteIdent(step.column)}),` : '  *,',
        ...expressions.map((expr, i) => `  ${expr}${i < expressions.length - 1 ? ',' : ''}`),
        `FROM ${source}`,
      ];
      const nextSchema = [...kept, ...names.map((name) => ({ name, type: 'VARCHAR' }))];
      return { ...base, applied: true, schema: nextSchema, sql: selectLines.join('\n') };
    }

    case 'mergeColumns': {
      const sources = columnList(step.columns);
      if (sources.length < 2) return { ...base, reason: 'Choose at least 2 columns to merge' };
      const missing = sources.find((name) => !schemaMap.has(name));
      if (missing !== undefined) return { ...base, reason: missingColumnReason(missing) };
      const nextName = asString(step.newColumn).trim();
      if (!nextName) return { ...base, reason: 'Enter a new column name' };
      if (hasControlChars(nextName)) return { ...base, reason: 'The new column name cannot contain line breaks or control characters' };
      const dropSource = Boolean(step.dropSource);
      const dropSet = new Set(dropSource ? sources : []);
      const remaining = schema.filter((column) => !dropSet.has(column.name));
      if (remaining.some((column) => column.name === nextName)) {
        return { ...base, reason: `A column named "${displayText(nextName)}" already exists` };
      }
      const separator = asString(step.separator);
      const args = sources.map((name) => `CAST(${quoteIdent(name)} AS VARCHAR)`);
      const expression = `NULLIF(concat_ws(${quoteLiteral(separator)}, ${args.join(', ')}), '')`;
      const selectLines = [
        'SELECT',
        dropSource ? `  * EXCLUDE (${sources.map(quoteIdent).join(', ')}),` : '  *,',
        `  ${expression} AS ${quoteIdent(nextName)}`,
        `FROM ${source}`,
      ];
      const nextSchema = [...remaining, { name: nextName, type: 'VARCHAR' }];
      return { ...base, applied: true, schema: nextSchema, sql: selectLines.join('\n') };
    }

    default:
      return { ...base, reason: 'Unsupported step type' };
  }
}

// ── Pipeline build (schema simulation + CTE assembly) ────────────────────────

export interface StepAnalysis {
  index: number;
  id: string;
  type: PipelineStepType | 'unknown';
  disabled: boolean;
  /** Whether the step contributes a CTE to the generated SQL. */
  applied: boolean;
  /** Structural completeness, independent of schema. */
  complete: boolean;
  /** Why an enabled step is skipped (missing column, duplicate name, incomplete input, …). */
  reason?: string;
  inputColumns: ColumnMeta[];
  outputColumns: ColumnMeta[];
  title: string;
  summary: string;
}

export interface PipelineAnalysis {
  steps: StepAnalysis[];
  outputColumns: ColumnMeta[];
  appliedCount: number;
  skippedCount: number;
}

interface CompiledStep {
  index: number;
  id: string;
  title: string;
  summary: string;
  cteName: string;
  comment: string;
  sql: string;
}

interface PipelineBuild {
  ctes: CompiledStep[];
  finalSource: string;
  schema: ColumnMeta[];
  analyses: StepAnalysis[];
}

function buildPipeline(rawTable: string, columns: ColumnMeta[], steps: PipelineStep[]): PipelineBuild {
  let schema = cloneColumns(normalizeColumns(columns));
  const ctes: CompiledStep[] = [];
  const analyses: StepAnalysis[] = [];
  const safeSteps: PipelineStep[] = Array.isArray(steps) ? steps : [];
  let appliedCount = 0;
  let previousSource = quoteIdent(asString(rawTable));

  safeSteps.forEach((rawStep, index) => {
    const step = rawStep as PipelineStep | null | undefined;
    const inputColumns = schema;
    const type = step && typeof step === 'object' ? asString((step as { type?: unknown }).type) : '';
    const known = STEP_TYPE_SET.has(type);
    let outcome: StepOutcome;
    if (!known || !step || typeof step !== 'object') {
      outcome = { applied: false, reason: 'Unknown step type', schema, title: 'Unknown step', summary: '' };
    } else if (step.disabled) {
      outcome = { applied: false, reason: 'Step is disabled', schema, title: stepTitle(step), summary: stepSummary(step) };
    } else {
      outcome = compileStep(step, schema, previousSource);
    }
    const complete = known && step ? isStepComplete(step) : false;
    const id = step && typeof step.id === 'string' && step.id ? step.id : `step_${index}`;
    analyses.push({
      index,
      id,
      type: known && step ? step.type : 'unknown',
      disabled: Boolean(step?.disabled),
      applied: outcome.applied,
      complete,
      reason: outcome.reason,
      inputColumns,
      outputColumns: outcome.schema,
      title: outcome.title,
      summary: outcome.summary,
    });
    if (outcome.applied && outcome.sql) {
      appliedCount += 1;
      const cteName = `step_${appliedCount}`;
      const comment = `Step ${index + 1} · ${outcome.title}${outcome.summary ? ': ' + outcome.summary : ''}`;
      ctes.push({
        index,
        id,
        title: outcome.title,
        summary: outcome.summary,
        cteName,
        comment: commentSafe(comment),
        sql: outcome.sql,
      });
      previousSource = cteName;
      schema = outcome.schema;
    }
  });

  return { ctes, finalSource: previousSource, schema, analyses };
}

/** Simulate the pipeline without generating SQL: per-step status + output columns. */
export function analyzePipeline(columns: ColumnMeta[], steps: PipelineStep[]): PipelineAnalysis {
  const build = buildPipeline('__table__', columns, steps);
  return {
    steps: build.analyses,
    outputColumns: build.schema,
    appliedCount: build.ctes.length,
    skippedCount: build.analyses.length - build.ctes.length,
  };
}

/** Final output columns after running all steps (skipped/disabled steps have no effect). */
export function getOutputColumns(columns: ColumnMeta[], steps: PipelineStep[]): ColumnMeta[] {
  return analyzePipeline(columns, steps).outputColumns;
}

/** Columns available as *input* to the step at `index` (i.e. output of all preceding steps). */
export function getStepInputColumns(columns: ColumnMeta[], steps: PipelineStep[], index: number): ColumnMeta[] {
  const safeSteps = Array.isArray(steps) ? steps : [];
  const prefix = safeSteps.slice(0, Math.max(0, Math.min(index, safeSteps.length)));
  return analyzePipeline(columns, prefix).outputColumns;
}

/**
 * Track whether a line ends inside a single-quoted string or a double-quoted identifier.
 * SQL escapes quotes by doubling them, so pairs are skipped. Needed so we never inject
 * indentation spaces into the middle of a multi-line literal / identifier (which would
 * silently change its value).
 */
function scanSqlQuoteState(line: string, start: "'" | '"' | null): "'" | '"' | null {
  let state = start;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (state === null) {
      if (ch === "'" || ch === '"') state = ch;
    } else if (ch === state) {
      if (line[i + 1] === state) { i += 1; continue; }
      state = null;
    }
  }
  return state;
}

function indentBlock(text: string, spaces: number): string {
  const pad = ' '.repeat(spaces);
  let quote: "'" | '"' | null = null;
  return text.split('\n').map((line) => {
    const insideLiteral = quote !== null;
    quote = scanSqlQuoteState(line, quote);
    if (line.length === 0 || insideLiteral) return line;
    return pad + line;
  }).join('\n');
}

interface RenderExtras {
  quickFilterConditions: string[];
  quickFilterCount: number;
  sortClause: string | null;
}

function renderPipeline(build: PipelineBuild, extras: RenderExtras): string {
  const parts: string[] = [];
  if (build.ctes.length > 0) {
    const blocks = build.ctes.map((cte) => {
      const body = indentBlock(cte.sql, 2);
      return `${cte.cteName} AS (\n  -- ${cte.comment}\n${body}\n)`;
    });
    parts.push('WITH ' + blocks.join(',\n'));
  }
  const tail: string[] = ['SELECT *', `FROM ${build.finalSource}`];
  if (extras.quickFilterConditions.length > 0) {
    tail.push(`-- Quick filters (${extras.quickFilterCount})`);
    tail.push('WHERE');
    tail.push(...extras.quickFilterConditions.map((condition, index) => (index === 0 ? `  ${condition}` : `  AND ${condition}`)));
  }
  if (extras.sortClause) {
    tail.push('-- Sort (nulls always last)');
    tail.push(extras.sortClause);
  }
  parts.push(tail.join('\n'));
  return parts.join('\n');
}

/**
 * Compile only the cleaning pipeline (no quick filters / sort) into readable DuckDB SQL.
 * Returns a single SELECT / WITH…SELECT statement without a trailing semicolon.
 */
export function compilePipelineSql(rawTable: string, columns: ColumnMeta[], steps: PipelineStep[]): string {
  const build = buildPipeline(rawTable, columns, steps);
  return renderPipeline(build, { quickFilterConditions: [], quickFilterCount: 0, sortClause: null });
}

/**
 * Compile the effective query: pipeline CTEs + outer quick filters + outer sort.
 * Quick filters and sort operate on the pipeline output; unknown columns are ignored.
 */
export function compileEffectiveSql(
  rawTable: string,
  columns: ColumnMeta[],
  steps: PipelineStep[],
  quickFilters: QuickFilter[],
  sort: SortState | null,
): string {
  const build = buildPipeline(rawTable, columns, steps);
  const schemaMap = new Map(build.schema.map((column) => [column.name, column] as const));
  const conditions: string[] = [];
  const filters: QuickFilter[] = Array.isArray(quickFilters) ? quickFilters : [];
  for (const filter of filters) {
    if (!filter || typeof filter !== 'object') continue;
    const meta = schemaMap.get(asString(filter.column));
    if (!meta) continue;
    const operator = asString(filter.operator);
    if (!VIEW_FILTER_OPERATOR_SET.has(operator)) continue;
    const condition = buildCondition(meta.name, meta.type, operator, filter.value, undefined, filter.values);
    if (condition) conditions.push(condition);
  }
  let sortClause: string | null = null;
  if (sort && typeof sort === 'object') {
    const meta = schemaMap.get(asString(sort.column));
    if (meta && (sort.direction === 'asc' || sort.direction === 'desc')) {
      sortClause = `ORDER BY ${quoteIdent(meta.name)} ${sort.direction === 'desc' ? 'DESC' : 'ASC'} NULLS LAST`;
    }
  }
  return renderPipeline(build, {
    quickFilterConditions: conditions,
    quickFilterCount: conditions.length,
    sortClause,
  });
}

// ── Defaults for newly added steps ───────────────────────────────────────────

let stepSequence = 0;

function nextStepId(type: PipelineStepType): string {
  stepSequence += 1;
  const random = Math.random().toString(36).slice(2, 7);
  return `step_${type}_${Date.now().toString(36)}_${stepSequence.toString(36)}${random}`;
}

function shortBase(name: string, max: number): string {
  const text = asString(name);
  return text.length > max ? text.slice(0, max) : text;
}

/** Return `base`, or `base_2`, `base_3`… so it does not collide with existing names. */
export function uniqueColumnName(base: string, existing: Iterable<string>): string {
  const used = new Set<string>(existing);
  const head = asString(base).trim() || 'new_column';
  if (!used.has(head)) return head;
  for (let i = 2; i < 10000; i += 1) {
    const candidate = `${head}_${i}`;
    if (!used.has(candidate)) return candidate;
  }
  return `${head}_${Date.now().toString(36)}`;
}

/**
 * Create a step with sensible, immediately usable defaults for the given input columns.
 * (A filter still needs a value; everything else can run as soon as it is added.)
 */
export function createDefaultStep(type: PipelineStepType, columns: ColumnMeta[]): PipelineStep {
  const id = nextStepId(type);
  const names = normalizeColumns(columns).map((column) => column.name);
  const first = names[0] ?? '';
  switch (type) {
    case 'filter':
      return { id, type, column: first, operator: 'eq', value: '' };
    case 'removeEmptyRows':
      return { id, type };
    case 'deduplicate':
      return { id, type };
    case 'renameColumn': {
      const next = first ? uniqueColumnName(shortBase(first, 36) + '_new', names) : '';
      return { id, type, column: first, newName: next };
    }
    case 'castColumn':
      return { id, type, column: first, targetType: 'VARCHAR' };
    case 'dropColumns':
      return { id, type, columns: [] };
    case 'removeEmptyColumns':
      return { id, type, columns: [] };
    case 'splitColumn': {
      const base = shortBase(first || 'split', 32);
      const used = new Set(names);
      const firstNew = uniqueColumnName(base + '_1', used);
      used.add(firstNew);
      const secondNew = uniqueColumnName(base + '_2', used);
      return { id, type, column: first, delimiter: ',', newColumns: [firstNew, secondNew], dropOriginal: false };
    }
    case 'mergeColumns': {
      const sources = names.slice(0, 2);
      return { id, type, columns: sources, separator: ' ', newColumn: uniqueColumnName('merged_column', names), dropSource: false };
    }
    case 'trim':
      return { id, type };
    default:
      return { id, type: 'filter', column: first, operator: 'eq', value: '' };
  }
}

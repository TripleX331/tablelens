import { describe, expect, it } from 'vitest';
import type {
  CastTargetType, ColumnMeta, FilterOperator, PipelineStep, PipelineStepType, QuickFilter, SortState,
} from '../types';
import {
  CAST_TARGET_TYPES, FILTER_OPERATORS, FILTER_OPERATOR_LABELS, STEP_META, STEP_ORDER,
  analyzePipeline, compileEffectiveSql, compilePipelineSql, createDefaultStep, getOutputColumns,
  getStepInputColumns, isBooleanColumnType, isNumericColumnType, isStepComplete, isStringColumnType,
  isTemporalColumnType, quoteIdent, quoteLiteral, sqlValueLiteral, stepIssue, stepSummary, stepTitle,
  uniqueColumnName,
} from './pipeline';

const RAW = 'raw_orders';
const COLS: ColumnMeta[] = [
  { name: 'id', type: 'INTEGER' },
  { name: 'name', type: 'VARCHAR' },
  { name: 'amount', type: 'DOUBLE' },
  { name: 'region', type: 'VARCHAR' },
  { name: 'active', type: 'BOOLEAN' },
  { name: 'created_at', type: 'DATE' },
  { name: 'note', type: 'VARCHAR' },
];
const ALL_NAMES = COLS.map((column) => column.name);

let seq = 0;
function uid(): string {
  seq += 1;
  return 't' + seq;
}
function mk(fields: Record<string, unknown> & { type: PipelineStepType }): PipelineStep {
  return { id: uid(), ...fields } as unknown as PipelineStep;
}
function pipe(steps: PipelineStep[], columns: ColumnMeta[] = COLS): string {
  return compilePipelineSql(RAW, columns, steps);
}
function effective(
  steps: PipelineStep[],
  quickFilters: QuickFilter[] = [],
  sort: SortState | null = null,
  columns: ColumnMeta[] = COLS,
): string {
  return compileEffectiveSql(RAW, columns, steps, quickFilters, sort);
}
function cteCount(sql: string): number {
  return (sql.match(/^(?:WITH )?step_\d+ AS \($/gm) ?? []).length;
}
function commentLines(sql: string): string[] {
  return sql.split('\n').filter((line) => line.trim().startsWith('--'));
}

// ── Quoting & literals ───────────────────────────────────────────────────────

describe('quoteIdent / quoteLiteral', () => {
  it('escapes double quotes in identifiers and handles spaces / Chinese', () => {
    expect(quoteIdent('plain')).toBe('"plain"');
    expect(quoteIdent('a"b')).toBe('"a""b"');
    expect(quoteIdent('订单 编号')).toBe('"订单 编号"');
    expect(quoteIdent('bad\u0000name')).toBe('"badname"');
  });

  it('escapes single quotes in string literals and preserves backslashes', () => {
    expect(quoteLiteral("O'Reilly")).toBe("'O''Reilly'");
    expect(quoteLiteral("a''b")).toBe("'a''''b'");
    expect(quoteLiteral("C:\\temp")).toBe("'C:\\temp'");
    expect(quoteLiteral('nul\u0000byte')).toBe("'nulbyte'");
  });

  it('builds type-aware value literals', () => {
    expect(sqlValueLiteral('100', 'INTEGER')).toBe('100');
    expect(sqlValueLiteral(' 12.50 ', 'DECIMAL(18,2)')).toBe('12.50');
    expect(sqlValueLiteral('.5', 'DOUBLE')).toBe('0.5');
    expect(sqlValueLiteral('-5', 'BIGINT')).toBe('-5');
    expect(sqlValueLiteral('abc', 'INTEGER')).toBe("'abc'");
    expect(sqlValueLiteral('true', 'BOOLEAN')).toBe('TRUE');
    expect(sqlValueLiteral('否', 'BOOLEAN')).toBe('FALSE');
    expect(sqlValueLiteral('maybe', 'BOOLEAN')).toBe("'maybe'");
    expect(sqlValueLiteral('2024-01-01', 'DATE')).toBe("'2024-01-01'");
    expect(sqlValueLiteral("O'Reilly", 'VARCHAR')).toBe("'O''Reilly'");
  });
});

// ── Baseline SQL shape ───────────────────────────────────────────────────────

describe('baseline compilation', () => {
  it('returns a bare SELECT for no steps, with no trailing semicolon', () => {
    expect(pipe([])).toBe('SELECT *\nFROM "raw_orders"');
    expect(effective([])).toBe('SELECT *\nFROM "raw_orders"');
    expect(pipe([]).endsWith(';')).toBe(false);
    expect(pipe([])).toBe(pipe([]).trim());
  });

  it('quotes the raw table identifier safely', () => {
    const sql = compilePipelineSql('raw"; DROP TABLE x; --', COLS, []);
    expect(sql).toBe('SELECT *\nFROM "raw""; DROP TABLE x; --"');
  });

  it('wraps one enabled step in a commented CTE ending with SELECT * FROM step_1', () => {
    const sql = pipe([mk({ type: 'filter', column: 'amount', operator: 'gt', value: '100' })]);
    expect(sql).toBe([
      'WITH step_1 AS (',
      '  -- Step 1 · Filter: "amount" is greater than "100"',
      '  SELECT *',
      '  FROM "raw_orders"',
      '  WHERE "amount" > 100',
      ')',
      'SELECT *',
      'FROM step_1',
    ].join('\n'));
    expect(sql.endsWith(';')).toBe(false);
  });

  it('numbers CTEs contiguously and skips disabled / incomplete steps', () => {
    const steps = [
      mk({ type: 'filter', column: 'name', operator: 'eq', value: '' }),
      mk({ type: 'filter', column: 'amount', operator: 'gt', value: '10' }),
      { ...mk({ type: 'dropColumns', columns: ['note'] }), disabled: true },
      mk({ type: 'dropColumns', columns: ['note'] }),
    ];
    const sql = pipe(steps);
    expect(cteCount(sql)).toBe(2);
    expect(sql).toContain('step_1 AS (');
    expect(sql).toContain('step_2 AS (');
    expect(sql).not.toContain('step_3 AS (');
    expect(sql).toContain('FROM "raw_orders"');
    expect(sql).toContain('FROM step_1');
    expect(sql.endsWith('FROM step_2')).toBe(true);
    expect(sql.match(/EXCLUDE/g)?.length).toBe(1);
    expect(sql).toContain('-- Step 4 · Drop columns: Drop "note"');
    expect(sql).not.toContain('Step 3');
    const analysis = analyzePipeline(COLS, steps);
    expect(analysis.appliedCount).toBe(2);
    expect(analysis.skippedCount).toBe(2);
  });
});

// ── Filters ──────────────────────────────────────────────────────────────────

describe('filter steps', () => {
  it('uses bare numeric literals for numeric column types', () => {
    const numericCols: ColumnMeta[] = [
      { name: 'a', type: 'INTEGER' }, { name: 'b', type: 'BIGINT' }, { name: 'c', type: 'DOUBLE' },
      { name: 'd', type: 'DECIMAL(18,2)' }, { name: 'e', type: 'HUGEINT' }, { name: 'f', type: 'SMALLINT' },
    ];
    const sql = pipe([
      mk({ type: 'filter', column: 'a', operator: 'eq', value: ' 100.50 ' }),
      mk({ type: 'filter', column: 'd', operator: 'gte', value: '12.5' }),
      mk({ type: 'filter', column: 'e', operator: 'lt', value: '9007199254740993' }),
      mk({ type: 'filter', column: 'c', operator: 'lte', value: '1e3' }),
      mk({ type: 'filter', column: 'f', operator: 'gt', value: '.5' }),
      mk({ type: 'filter', column: 'b', operator: 'neq', value: '-5' }),
    ], numericCols);
    expect(sql).toContain('WHERE "a" = 100.50');
    expect(sql).toContain('WHERE "d" >= 12.5');
    expect(sql).toContain('WHERE "e" < 9007199254740993');
    expect(sql).toContain('WHERE "c" <= 1e3');
    expect(sql).toContain('WHERE "f" > 0.5');
    expect(sql).toContain('WHERE "b" <> -5');
  });

  it('quotes strings, escapes single quotes, and keeps non-numeric values quoted', () => {
    const sql = pipe([
      mk({ type: 'filter', column: 'name', operator: 'eq', value: "O'Reilly" }),
      mk({ type: 'filter', column: 'id', operator: 'eq', value: 'abc' }),
      mk({ type: 'filter', column: 'created_at', operator: 'gt', value: '2024-01-01' }),
    ]);
    expect(sql).toContain("WHERE \"name\" = 'O''Reilly'");
    expect(sql).toContain("WHERE \"id\" = 'abc'");
    expect(sql).toContain("WHERE \"created_at\" > '2024-01-01'");
    expect(sql).not.toContain('"id" = abc');
  });

  it('maps boolean columns to TRUE / FALSE and falls back to quoted strings', () => {
    const sql = pipe([
      mk({ type: 'filter', column: 'active', operator: 'eq', value: 'true' }),
      mk({ type: 'filter', column: 'active', operator: 'neq', value: '0' }),
      mk({ type: 'filter', column: 'active', operator: 'eq', value: '是' }),
      mk({ type: 'filter', column: 'active', operator: 'eq', value: 'maybe' }),
    ]);
    expect(sql).toContain('WHERE "active" = TRUE');
    expect(sql).toContain('WHERE "active" <> FALSE');
    expect(sql).toContain("WHERE \"active\" = 'maybe'");
    expect(sql.match(/= TRUE/g)?.length).toBe(2);
  });

  it('supports eq / neq / gt / gte / lt / lte', () => {
    const cases: Array<[FilterOperator, string]> = [
      ['eq', '='], ['neq', '<>'], ['gt', '>'], ['gte', '>='], ['lt', '<'], ['lte', '<='],
    ];
    for (const [operator, symbol] of cases) {
      const sql = pipe([mk({ type: 'filter', column: 'amount', operator, value: '10' })]);
      expect(sql).toContain('WHERE "amount" ' + symbol + ' 10');
    }
  });

  it('escapes LIKE wildcards and backslashes for contains / not_contains / starts_with / ends_with', () => {
    const sql = pipe([mk({ type: 'filter', column: 'name', operator: 'contains', value: '50%_off\\x' })]);
    expect(sql).toContain("CAST(\"name\" AS VARCHAR) ILIKE '%50\\%\\_off\\\\x%' ESCAPE '\\'");

    const notContains = pipe([mk({ type: 'filter', column: 'name', operator: 'not_contains', value: 'foo' })]);
    expect(notContains).toContain("WHERE NOT (CAST(\"name\" AS VARCHAR) ILIKE '%foo%' ESCAPE '\\')");

    const starts = pipe([mk({ type: 'filter', column: 'name', operator: 'starts_with', value: 'a%' })]);
    expect(starts).toContain("CAST(\"name\" AS VARCHAR) ILIKE 'a\\%%' ESCAPE '\\'");

    const ends = pipe([mk({ type: 'filter', column: 'name', operator: 'ends_with', value: 'bar' })]);
    expect(ends).toContain("CAST(\"name\" AS VARCHAR) ILIKE '%bar' ESCAPE '\\'");
  });

  it('supports is_null and is_not_null without a value', () => {
    expect(pipe([mk({ type: 'filter', column: 'note', operator: 'is_null' })])).toContain('WHERE "note" IS NULL');
    expect(pipe([mk({ type: 'filter', column: 'note', operator: 'is_not_null' })])).toContain('WHERE "note" IS NOT NULL');
    expect(isStepComplete(mk({ type: 'filter', column: 'note', operator: 'is_null' }))).toBe(true);
  });

  it('supports in lists with type-aware literals, trimming, and comma fallback', () => {
    const sql = pipe([mk({ type: 'filter', column: 'region', operator: 'in', values: ['华东', "O'Reilly", ' 华南 '] })]);
    expect(sql).toContain("WHERE \"region\" IN ('华东', 'O''Reilly', '华南')");
    const numeric = pipe([mk({ type: 'filter', column: 'id', operator: 'in', values: ['1', '2'] })]);
    expect(numeric).toContain('WHERE "id" IN (1, 2)');
    const fallback = pipe([mk({ type: 'filter', column: 'region', operator: 'in', value: '华东, 华南，华北' })]);
    expect(fallback).toContain("WHERE \"region\" IN ('华东', '华南', '华北')");
    const empty = analyzePipeline(COLS, [mk({ type: 'filter', column: 'region', operator: 'in', values: [] })]);
    expect(empty.steps[0].applied).toBe(false);
    expect(empty.steps[0].complete).toBe(false);
  });

  it('supports between with both bounds and skips when one is missing', () => {
    const sql = pipe([mk({ type: 'filter', column: 'amount', operator: 'between', value: '10', value2: '20' })]);
    expect(sql).toContain('WHERE "amount" BETWEEN 10 AND 20');
    const dates = pipe([mk({ type: 'filter', column: 'created_at', operator: 'between', value: '2024-01-01', value2: '2024-12-31' })]);
    expect(dates).toContain("WHERE \"created_at\" BETWEEN '2024-01-01' AND '2024-12-31'");
    const half = analyzePipeline(COLS, [mk({ type: 'filter', column: 'amount', operator: 'between', value: '10', value2: '' })]);
    expect(half.steps[0].applied).toBe(false);
    expect(half.steps[0].reason).toContain('bounds');
  });

  it('skips incomplete filters and unknown columns safely', () => {
    const steps = [
      mk({ type: 'filter', column: 'name', operator: 'eq', value: '   ' }),
      mk({ type: 'filter', column: '', operator: 'eq', value: 'x' }),
      mk({ type: 'filter', column: 'name', operator: 'eq' }),
      mk({ type: 'filter', column: 'ghost', operator: 'eq', value: 'x' }),
      mk({ type: 'filter', column: 'note', operator: 'is_null' }),
    ];
    const analysis = analyzePipeline(COLS, steps);
    expect(analysis.steps.map((step) => step.applied)).toEqual([false, false, false, false, true]);
    expect(analysis.steps[3].reason).toContain('no longer exists');
    expect(analysis.steps[4].complete).toBe(true);
    const sql = pipe(steps);
    expect(cteCount(sql)).toBe(1);
    expect(sql).toContain('WHERE "note" IS NULL');
    expect(sql).not.toContain('ghost');
  });
});

// ── Row-level steps ──────────────────────────────────────────────────────────

describe('removeEmptyRows', () => {
  it('checks every current column by default with NOT (all blank)', () => {
    const sql = pipe([mk({ type: 'removeEmptyRows' })]);
    expect(sql).toContain('WHERE NOT (');
    expect(sql).toContain("COALESCE(TRIM(CAST(\"id\" AS VARCHAR)), '') = ''");
    expect(sql).toContain("COALESCE(TRIM(CAST(\"note\" AS VARCHAR)), '') = ''");
    expect(sql.match(/COALESCE\(TRIM/g)?.length).toBe(COLS.length);
    expect(sql).toContain("  AND COALESCE(TRIM(CAST(\"name\" AS VARCHAR)), '') = ''");
  });

  it('honours a column subset and ignores missing columns', () => {
    const subset = pipe([mk({ type: 'removeEmptyRows', columns: ['name', 'note'] })]);
    expect(subset.match(/COALESCE\(TRIM/g)?.length).toBe(2);
    expect(subset).not.toContain('"id" AS VARCHAR');
    const mixed = pipe([mk({ type: 'removeEmptyRows', columns: ['name', 'ghost'] })]);
    expect(mixed.match(/COALESCE\(TRIM/g)?.length).toBe(1);
    const none = analyzePipeline(COLS, [mk({ type: 'removeEmptyRows', columns: ['ghost'] })]);
    expect(none.steps[0].applied).toBe(false);
    expect(none.steps[0].reason).toContain('exist');
    expect(pipe([mk({ type: 'removeEmptyRows', columns: [] })])).toContain('WHERE NOT (');
  });
});

describe('deduplicate', () => {
  it('uses SELECT DISTINCT * when no columns are given', () => {
    const sql = pipe([mk({ type: 'deduplicate' })]);
    expect(sql).toContain('SELECT DISTINCT *');
    expect(sql).toContain('FROM "raw_orders"');
    expect(sql).not.toContain('QUALIFY');
  });

  it('uses QUALIFY ROW_NUMBER with deterministic ordering for a subset', () => {
    const sql = pipe([mk({ type: 'deduplicate', columns: ['name', 'region'] })]);
    expect(sql).toContain('QUALIFY ROW_NUMBER() OVER (');
    expect(sql).toContain('    PARTITION BY "name", "region"');
    expect(sql).toContain('    ORDER BY "id", "name", "amount", "region", "active", "created_at", "note"');
    expect(sql).toContain('  ) = 1');
    expect(sql).toContain('SELECT *\n  FROM "raw_orders"');
  });

  it('ignores missing dedupe columns, excludes MAP columns from ORDER BY, and handles partial subsets', () => {
    expect(analyzePipeline(COLS, [mk({ type: 'deduplicate', columns: ['ghost'] })]).steps[0].applied).toBe(false);
    const partial = pipe([mk({ type: 'deduplicate', columns: ['name', 'ghost'] })]);
    expect(partial).toContain('PARTITION BY "name"');
    const mapCols: ColumnMeta[] = [
      { name: 'id', type: 'INTEGER' }, { name: 'attrs', type: 'MAP(VARCHAR, VARCHAR)' },
    ];
    const sql = pipe([mk({ type: 'deduplicate', columns: ['id'] })], mapCols);
    expect(sql).toContain('PARTITION BY "id"');
    expect(sql).toContain('ORDER BY "id"');
    expect(sql).not.toContain('ORDER BY "id", "attrs"');
  });
});

// ── Column transforms & schema tracking ──────────────────────────────────────

describe('renameColumn', () => {
  it('uses * RENAME, keeps column order, and tracks the new name for later steps', () => {
    const rename = mk({ type: 'renameColumn', column: 'name', newName: 'full_name' });
    const sql = pipe([rename]);
    expect(sql).toContain('SELECT * RENAME ("name" AS "full_name")');
    expect(getOutputColumns(COLS, [rename]).map((column) => column.name)).toEqual([
      'id', 'full_name', 'amount', 'region', 'active', 'created_at', 'note',
    ]);
    expect(getOutputColumns(COLS, [rename])[1].type).toBe('VARCHAR');

    const steps = [
      rename,
      mk({ type: 'filter', column: 'full_name', operator: 'eq', value: 'Ada' }),
      mk({ type: 'filter', column: 'name', operator: 'eq', value: 'Ada' }),
    ];
    const analysis = analyzePipeline(COLS, steps);
    expect(analysis.steps.map((step) => step.applied)).toEqual([true, true, false]);
    expect(analysis.steps[2].reason).toContain('no longer exists');
    expect(pipe(steps)).toContain("WHERE \"full_name\" = 'Ada'");
  });

  it('skips colliding, empty, and same-name renames with clear reasons', () => {
    const collision = analyzePipeline(COLS, [mk({ type: 'renameColumn', column: 'name', newName: 'amount' })]);
    expect(collision.steps[0].applied).toBe(false);
    expect(collision.steps[0].reason).toContain('already exists');
    expect(collision.outputColumns.map((column) => column.name)).toEqual(ALL_NAMES);

    const empty = mk({ type: 'renameColumn', column: 'name', newName: '  ' });
    expect(isStepComplete(empty)).toBe(false);
    expect(stepIssue(empty)).toContain('column name');

    const same = mk({ type: 'renameColumn', column: 'name', newName: ' name ' });
    const analysis = analyzePipeline(COLS, [same]);
    expect(analysis.steps[0].applied).toBe(false);
    expect(analysis.steps[0].reason).toContain('same');

    const missing = analyzePipeline(COLS, [mk({ type: 'renameColumn', column: 'ghost', newName: 'x' })]);
    expect(missing.steps[0].reason).toContain('no longer exists');
  });

  it('trims new names before use', () => {
    const rename = mk({ type: 'renameColumn', column: 'name', newName: '  customer  ' });
    expect(pipe([rename])).toContain('AS "customer"');
    expect(getOutputColumns(COLS, [rename]).map((column) => column.name)).toContain('customer');
  });
});

describe('castColumn', () => {
  it('uses TRY_CAST, updates the schema type, and affects literal typing downstream', () => {
    const cast = mk({ type: 'castColumn', column: 'id', targetType: 'VARCHAR' });
    expect(pipe([cast])).toContain('SELECT * REPLACE (TRY_CAST("id" AS VARCHAR) AS "id")');
    expect(getOutputColumns(COLS, [cast])[0].type).toBe('VARCHAR');
    const sql = pipe([cast, mk({ type: 'filter', column: 'id', operator: 'eq', value: '42' })]);
    expect(sql).toContain("WHERE \"id\" = '42'");

    const decimal = mk({ type: 'castColumn', column: 'amount', targetType: 'DECIMAL(18,2)' });
    expect(pipe([decimal])).toContain('TRY_CAST("amount" AS DECIMAL(18,2))');
    expect(getOutputColumns(COLS, [decimal])[2].type).toBe('DECIMAL(18,2)');

    const numText: ColumnMeta[] = [{ name: 'qty', type: 'VARCHAR' }, { name: 'fallback', type: 'INTEGER' }];
    const toNumber = mk({ type: 'castColumn', column: 'qty', targetType: 'INTEGER' });
    const filtered = pipe([toNumber, mk({ type: 'filter', column: 'qty', operator: 'gte', value: '5' })], numText);
    expect(filtered).toContain('TRY_CAST("qty" AS INTEGER)');
    expect(filtered).toContain('WHERE "qty" >= 5');
  });

  it('rejects non-whitelisted target types (injection guard) and missing columns', () => {
    const evil = mk({ type: 'castColumn', column: 'id', targetType: 'INTEGER); DROP TABLE raw_orders; --' });
    const analysis = analyzePipeline(COLS, [evil]);
    expect(analysis.steps[0].applied).toBe(false);
    expect(analysis.steps[0].complete).toBe(false);
    const sql = pipe([evil]);
    expect(sql).not.toContain('DROP TABLE');
    expect(cteCount(sql)).toBe(0);

    const missing = analyzePipeline(COLS, [mk({ type: 'castColumn', column: 'ghost', targetType: 'INTEGER' })]);
    expect(missing.steps[0].applied).toBe(false);
    expect(missing.steps[0].reason).toContain('no longer exists');
  });

  it('exposes every whitelisted target type', () => {
    const expected: CastTargetType[] = ['INTEGER', 'BIGINT', 'DOUBLE', 'DECIMAL(18,2)', 'VARCHAR', 'BOOLEAN', 'DATE', 'TIMESTAMP'];
    expect([...CAST_TARGET_TYPES]).toEqual(expected);
  });
});

describe('dropColumns / removeEmptyColumns', () => {
  it('drops existing columns with EXCLUDE and updates the schema', () => {
    const drop = mk({ type: 'dropColumns', columns: ['note', 'region'] });
    expect(pipe([drop])).toContain('SELECT * EXCLUDE ("note", "region")');
    expect(getOutputColumns(COLS, [drop]).map((column) => column.name)).toEqual([
      'id', 'name', 'amount', 'active', 'created_at',
    ]);
  });

  it('skips dropping all columns, empty selections, and missing-only selections', () => {
    const all = analyzePipeline(COLS, [mk({ type: 'dropColumns', columns: ALL_NAMES })]);
    expect(all.steps[0].applied).toBe(false);
    expect(all.steps[0].reason).toContain('cannot drop every column');
    expect(all.outputColumns).toHaveLength(COLS.length);

    expect(stepIssue(mk({ type: 'dropColumns', columns: [] }))).toContain('Choose');
    const unknown = analyzePipeline(COLS, [mk({ type: 'dropColumns', columns: ['ghost'] })]);
    expect(unknown.steps[0].applied).toBe(false);
    expect(unknown.steps[0].reason).toContain('exist');

    const partial = pipe([mk({ type: 'dropColumns', columns: ['note', 'ghost'] })]);
    expect(partial).toContain('SELECT * EXCLUDE ("note")');
    expect(partial).not.toContain('ghost');
  });

  it('skips removeEmptyColumns when no columns are known, and behaves like dropColumns when they are', () => {
    const noCols = mk({ type: 'removeEmptyColumns', columns: [] });
    const analysis = analyzePipeline(COLS, [noCols]);
    expect(analysis.steps[0].applied).toBe(false);
    expect(analysis.steps[0].complete).toBe(false);
    expect(cteCount(pipe([noCols]))).toBe(0);
    expect(cteCount(pipe([mk({ type: 'removeEmptyColumns' })]))).toBe(0);

    const withCols = pipe([mk({ type: 'removeEmptyColumns', columns: ['note'] })]);
    expect(withCols).toContain('SELECT * EXCLUDE ("note")');
    expect(withCols).not.toContain('DROP');

    const all = analyzePipeline(COLS, [mk({ type: 'removeEmptyColumns', columns: ALL_NAMES })]);
    expect(all.steps[0].applied).toBe(false);
    expect(all.steps[0].reason).toContain('cannot drop every column');
  });
});

describe('splitColumn', () => {
  it('splits with string_split indexing and NULLIF, optionally excluding the original', () => {
    const split = mk({
      type: 'splitColumn', column: 'name', delimiter: '-', newColumns: ['first', 'last'], dropOriginal: true,
    });
    const sql = pipe([split]);
    expect(sql).toContain('    * EXCLUDE ("name"),');
    expect(sql).toContain("    NULLIF(string_split(CAST(\"name\" AS VARCHAR), '-')[1], '') AS \"first\",");
    expect(sql).toContain("    NULLIF(string_split(CAST(\"name\" AS VARCHAR), '-')[2], '') AS \"last\"");
    expect(getOutputColumns(COLS, [split]).map((column) => column.name)).toEqual([
      'id', 'amount', 'region', 'active', 'created_at', 'note', 'first', 'last',
    ]);
    expect(getOutputColumns(COLS, [split]).at(-1)?.type).toBe('VARCHAR');
  });

  it('keeps the original column when dropOriginal is false', () => {
    const split = mk({ type: 'splitColumn', column: 'name', delimiter: '-', newColumns: ['first', 'last'] });
    const sql = pipe([split]);
    expect(sql).toContain('    *,');
    expect(sql).not.toContain('EXCLUDE');
    expect(getOutputColumns(COLS, [split]).map((column) => column.name)).toEqual([...ALL_NAMES, 'first', 'last']);
  });

  it('skips invalid splits: missing column, empty delimiter, duplicate names, or collisions', () => {
    const missing = analyzePipeline(COLS, [mk({ type: 'splitColumn', column: 'ghost', delimiter: '-', newColumns: ['a', 'b'] })]);
    expect(missing.steps[0].applied).toBe(false);
    expect(missing.steps[0].reason).toContain('no longer exists');

    const emptyDelimiter = mk({ type: 'splitColumn', column: 'name', delimiter: '', newColumns: ['a', 'b'] });
    expect(isStepComplete(emptyDelimiter)).toBe(false);
    expect(stepIssue(emptyDelimiter)).toContain('delimiter');

    const collision = analyzePipeline(COLS, [mk({ type: 'splitColumn', column: 'name', delimiter: '-', newColumns: ['amount', 'b'] })]);
    expect(collision.steps[0].applied).toBe(false);
    expect(collision.steps[0].reason).toContain('duplicates');

    const dup = mk({ type: 'splitColumn', column: 'name', delimiter: '-', newColumns: ['x', 'x'] });
    expect(isStepComplete(dup)).toBe(false);
    expect(stepIssue(dup)).toContain('duplicate');

    const emptyName = mk({ type: 'splitColumn', column: 'name', delimiter: '-', newColumns: ['x', '  '] });
    expect(isStepComplete(emptyName)).toBe(false);

    const noNames = mk({ type: 'splitColumn', column: 'name', delimiter: '-', newColumns: [] });
    expect(isStepComplete(noNames)).toBe(false);
  });

  it('allows reusing the dropped original name and escapes quoted delimiters', () => {
    const reuse = mk({ type: 'splitColumn', column: 'name', delimiter: '-', newColumns: ['name'], dropOriginal: true });
    const analysis = analyzePipeline(COLS, [reuse]);
    expect(analysis.steps[0].applied).toBe(true);
    expect(analysis.outputColumns.filter((column) => column.name === 'name')).toHaveLength(1);
    expect(analysis.outputColumns.at(-1)?.name).toBe('name');
    const sql = pipe([reuse]);
    expect(sql).toContain('* EXCLUDE ("name")');
    expect(sql).toContain('AS "name"');

    const quoted = pipe([mk({ type: 'splitColumn', column: 'name', delimiter: "'", newColumns: ['a', 'b'] })]);
    expect(quoted).toContain("string_split(CAST(\"name\" AS VARCHAR), '''')");
  });
});

describe('mergeColumns', () => {
  it('concatenates with concat_ws + NULLIF and drops sources when requested', () => {
    const merge = mk({
      type: 'mergeColumns', columns: ['name', 'region'], separator: ' / ', newColumn: 'name_region', dropSource: true,
    });
    const sql = pipe([merge]);
    expect(sql).toContain('    * EXCLUDE ("name", "region"),');
    expect(sql).toContain("    NULLIF(concat_ws(' / ', CAST(\"name\" AS VARCHAR), CAST(\"region\" AS VARCHAR)), '') AS \"name_region\"");
    expect(getOutputColumns(COLS, [merge]).map((column) => column.name)).toEqual([
      'id', 'amount', 'active', 'created_at', 'note', 'name_region',
    ]);
    expect(getOutputColumns(COLS, [merge]).at(-1)?.type).toBe('VARCHAR');
  });

  it('keeps source columns when dropSource is false and escapes separators', () => {
    const keep = mk({ type: 'mergeColumns', columns: ['name', 'region'], separator: ' / ', newColumn: 'name_region' });
    const sql = pipe([keep]);
    expect(sql).toContain('    *,');
    expect(sql).not.toContain('EXCLUDE');
    expect(getOutputColumns(COLS, [keep]).map((column) => column.name)).toEqual([...ALL_NAMES, 'name_region']);

    const quoted = pipe([mk({ type: 'mergeColumns', columns: ['name', 'region'], separator: "'", newColumn: 'x' })]);
    expect(quoted).toContain("concat_ws('''', CAST(\"name\" AS VARCHAR), CAST(\"region\" AS VARCHAR))");

    const emptySep = pipe([mk({ type: 'mergeColumns', columns: ['name', 'region'], separator: '', newColumn: 'x' })]);
    expect(emptySep).toContain("concat_ws('', CAST(\"name\" AS VARCHAR), CAST(\"region\" AS VARCHAR))");
  });

  it('skips invalid merges: too few columns, missing sources, or name collisions', () => {
    expect(isStepComplete(mk({ type: 'mergeColumns', columns: ['name'], separator: ' ', newColumn: 'x' }))).toBe(false);
    expect(isStepComplete(mk({ type: 'mergeColumns', columns: ['name', 'name'], separator: ' ', newColumn: 'x' }))).toBe(false);
    expect(isStepComplete(mk({ type: 'mergeColumns', columns: ['name', 'region'], separator: ' ', newColumn: '   ' }))).toBe(false);

    const missing = analyzePipeline(COLS, [mk({ type: 'mergeColumns', columns: ['name', 'ghost'], separator: ' ', newColumn: 'x' })]);
    expect(missing.steps[0].applied).toBe(false);
    expect(missing.steps[0].reason).toContain('no longer exists');

    const collision = analyzePipeline(COLS, [mk({ type: 'mergeColumns', columns: ['name', 'region'], separator: ' ', newColumn: 'amount' })]);
    expect(collision.steps[0].applied).toBe(false);
    expect(collision.steps[0].reason).toContain('already exists');

    const sourceCollision = analyzePipeline(COLS, [mk({ type: 'mergeColumns', columns: ['name', 'region'], separator: ' ', newColumn: 'name' })]);
    expect(sourceCollision.steps[0].applied).toBe(false);
    expect(sourceCollision.steps[0].reason).toContain('already exists');

    const reuse = analyzePipeline(COLS, [mk({ type: 'mergeColumns', columns: ['name', 'region'], separator: ' ', newColumn: 'name', dropSource: true })]);
    expect(reuse.steps[0].applied).toBe(true);
    expect(reuse.outputColumns.filter((column) => column.name === 'name')).toHaveLength(1);
  });
});

describe('trim', () => {
  it('trims every VARCHAR column by default and leaves other types untouched', () => {
    const sql = pipe([mk({ type: 'trim' })]);
    expect(sql).toContain('SELECT * REPLACE (');
    expect(sql).toContain('    TRIM("name") AS "name",');
    expect(sql).toContain('    TRIM("region") AS "region",');
    expect(sql).toContain('    TRIM("note") AS "note"');
    expect(sql).not.toContain('TRIM("id")');
    expect(sql).not.toContain('TRIM("amount")');
    expect(sql).not.toContain('TRIM("created_at")');
    expect(sql.match(/TRIM\(/g)?.length).toBe(3);
  });

  it('casts explicitly selected non-string columns and updates their schema type to VARCHAR', () => {
    const mixed = mk({ type: 'trim', columns: ['id', 'name'] });
    const sql = pipe([mixed]);
    expect(sql).toContain('TRIM(CAST("id" AS VARCHAR)) AS "id"');
    expect(sql).toContain('TRIM("name") AS "name"');
    const out = getOutputColumns(COLS, [mixed]);
    expect(out[0].type).toBe('VARCHAR');
    expect(out[1].type).toBe('VARCHAR');
    expect(out[2].type).toBe('DOUBLE');
    expect(out[4].type).toBe('BOOLEAN');
  });

  it('skips when nothing is trimmable and ignores missing columns', () => {
    const missing = analyzePipeline(COLS, [mk({ type: 'trim', columns: ['ghost'] })]);
    expect(missing.steps[0].applied).toBe(false);
    expect(missing.steps[0].reason).toContain('exist');

    const numericOnly: ColumnMeta[] = [{ name: 'a', type: 'INTEGER' }, { name: 'b', type: 'DATE' }];
    const none = analyzePipeline(numericOnly, [mk({ type: 'trim' })]);
    expect(none.steps[0].applied).toBe(false);
    expect(none.steps[0].reason).toContain('no text columns');

    const castOnly = analyzePipeline(numericOnly, [mk({ type: 'trim', columns: ['a'] })]);
    expect(castOnly.steps[0].applied).toBe(true);
    expect(castOnly.outputColumns[0].type).toBe('VARCHAR');
    expect(castOnly.outputColumns[1].type).toBe('DATE');
  });
});

// ── Disabled / malformed steps, chaining, schema tracking ────────────────────

describe('disabled, unknown, and incomplete steps', () => {
  it('skips disabled steps without affecting the schema or CTE numbering', () => {
    const disabledRename = { ...mk({ type: 'renameColumn', column: 'name', newName: 'full_name' }), disabled: true };
    const steps = [disabledRename, mk({ type: 'filter', column: 'name', operator: 'is_not_null' })];
    const analysis = analyzePipeline(COLS, steps);
    expect(analysis.steps[0].applied).toBe(false);
    expect(analysis.steps[0].disabled).toBe(true);
    expect(analysis.steps[0].reason).toContain('disabled');
    expect(analysis.steps[1].applied).toBe(true);
    expect(analysis.outputColumns.some((column) => column.name === 'full_name')).toBe(false);
    const sql = pipe(steps);
    expect(cteCount(sql)).toBe(1);
    expect(sql).toContain('-- Step 2 · Filter: "name" is not empty');
    expect(sql).toContain('WITH step_1 AS (');
    expect(sql).not.toContain('full_name');
  });

  it('does not throw on null, unknown, or malformed steps and data', () => {
    const weird = [
      null,
      { id: 'x', type: 'mystery' },
      { id: 'y', type: 'filter', column: 'name' },
      { id: 'z', type: 'deduplicate', columns: 'name' },
    ] as unknown as PipelineStep[];
    const analysis = analyzePipeline(COLS, weird);
    expect(analysis.steps.map((step) => step.applied)).toEqual([false, false, false, true]);
    expect(analysis.steps[1].reason).toBe('Unknown step type');
    expect(analysis.steps[2].complete).toBe(false);
    const sql = compilePipelineSql(RAW, COLS, weird);
    expect(cteCount(sql)).toBe(1);
    expect(sql).toContain('SELECT DISTINCT *');
    expect(sql.endsWith(';')).toBe(false);

    expect(() => compilePipelineSql(RAW, COLS, undefined as unknown as PipelineStep[])).not.toThrow();
    expect(compilePipelineSql(RAW, undefined as unknown as ColumnMeta[], [])).toBe('SELECT *\nFROM "raw_orders"');
    expect(() => compileEffectiveSql(RAW, COLS, [], undefined as unknown as QuickFilter[], null)).not.toThrow();
  });

  it('tracks schema across a long chain of transforms and references each previous CTE', () => {
    const steps = [
      mk({ type: 'trim' }),
      mk({ type: 'filter', column: 'region', operator: 'starts_with', value: '华' }),
      mk({ type: 'renameColumn', column: 'name', newName: '客户' }),
      mk({ type: 'castColumn', column: 'id', targetType: 'BIGINT' }),
      mk({ type: 'splitColumn', column: 'region', delimiter: '-', newColumns: ['province', 'city'], dropOriginal: true }),
      mk({ type: 'mergeColumns', columns: ['客户', 'city'], separator: ' / ', newColumn: 'label' }),
      mk({ type: 'deduplicate', columns: ['客户'] }),
      mk({ type: 'dropColumns', columns: ['note'] }),
    ];
    const analysis = analyzePipeline(COLS, steps);
    expect(analysis.appliedCount).toBe(8);
    expect(analysis.skippedCount).toBe(0);
    expect(analysis.outputColumns.map((column) => column.name)).toEqual([
      'id', '客户', 'amount', 'active', 'created_at', 'province', 'city', 'label',
    ]);
    expect(analysis.outputColumns[0].type).toBe('BIGINT');
    expect(analysis.steps[6].inputColumns.map((column) => column.name)).toContain('客户');

    const sql = pipe(steps);
    expect(cteCount(sql)).toBe(8);
    expect(sql).toContain('WITH step_1 AS (');
    expect(sql).toContain('FROM "raw_orders"');
    expect(sql).toContain('FROM step_1\n  WHERE');
    expect(sql.match(/FROM step_\d+/g)).toEqual([
      'FROM step_1', 'FROM step_2', 'FROM step_3', 'FROM step_4',
      'FROM step_5', 'FROM step_6', 'FROM step_7', 'FROM step_8',
    ]);
    expect(sql.endsWith('FROM step_8')).toBe(true);
    expect(sql).not.toContain(';');
    expect(sql).toContain('-- Step 1 · Trim whitespace: Trim all text columns');
    expect(sql).toContain('-- Step 3 · Rename column: "name" → "客户"');
    expect(sql).toContain('PARTITION BY "客户"');
    expect(sql).toContain('ORDER BY "id", "客户"');
  });
});

// ── Quick filters & sort (outer layer) ───────────────────────────────────────

describe('quick filters', () => {
  it('applies quick filters on the pipeline output using the same safe literals', () => {
    const steps = [mk({ type: 'renameColumn', column: 'name', newName: 'full_name' })];
    const filters: QuickFilter[] = [
      { id: 'q1', column: 'full_name', operator: 'contains', value: 'Ada' },
      { id: 'q2', column: 'amount', operator: 'gte', value: '100' },
      { id: 'q3', column: 'note', operator: 'is_null' },
      { id: 'q4', column: 'active', operator: 'eq', value: 'true' },
      { id: 'q5', column: 'id', operator: 'in', values: ['1', '2'] },
      { id: 'q6', column: 'region', operator: 'not_contains', value: 'x' },
      { id: 'q7', column: 'created_at', operator: 'lt', value: '2025-01-01' },
      { id: 'q8', column: 'name', operator: 'eq', value: 'ghost' },
    ];
    const sql = effective(steps, filters);
    expect(sql).toContain('-- Quick filters (7)');
    expect(sql).toContain("CAST(\"full_name\" AS VARCHAR) ILIKE '%Ada%' ESCAPE '\\'");
    expect(sql).toContain('"amount" >= 100');
    expect(sql).toContain('"note" IS NULL');
    expect(sql).toContain('"active" = TRUE');
    expect(sql).toContain('"id" IN (1, 2)');
    expect(sql).toContain("NOT (CAST(\"region\" AS VARCHAR) ILIKE '%x%' ESCAPE '\\')");
    expect(sql).toContain("\"created_at\" < '2025-01-01'");
    expect(sql).not.toContain('ghost');
    expect(sql).toContain('\n  AND "note" IS NULL');
    expect(sql.indexOf('SELECT *\nFROM step_1')).toBeLessThan(sql.indexOf('-- Quick filters'));
    expect(sql.endsWith(';')).toBe(false);
  });

  it('supports starts_with / ends_with / eq / neq / gt / lt / lte / is_not_null and escaping', () => {
    const filters: QuickFilter[] = [
      { id: 'a', column: 'name', operator: 'starts_with', value: 'A' },
      { id: 'b', column: 'region', operator: 'ends_with', value: '北' },
      { id: 'c', column: 'name', operator: 'eq', value: "O'Reilly" },
      { id: 'd', column: 'name', operator: 'neq', value: 'x' },
      { id: 'e', column: 'amount', operator: 'gt', value: '1' },
      { id: 'f', column: 'amount', operator: 'lt', value: '99' },
      { id: 'g', column: 'amount', operator: 'lte', value: '100' },
      { id: 'h', column: 'note', operator: 'is_not_null' },
      { id: 'i', column: 'region', operator: 'in', value: '华东, 华南' },
    ];
    const sql = effective([], filters);
    expect(sql).toContain('-- Quick filters (9)');
    expect(sql).toContain("CAST(\"name\" AS VARCHAR) ILIKE 'A%' ESCAPE '\\'");
    expect(sql).toContain("CAST(\"region\" AS VARCHAR) ILIKE '%北' ESCAPE '\\'");
    expect(sql).toContain("\"name\" = 'O''Reilly'");
    expect(sql).toContain("\"name\" <> 'x'");
    expect(sql).toContain('"amount" > 1');
    expect(sql).toContain('"amount" < 99');
    expect(sql).toContain('"amount" <= 100');
    expect(sql).toContain('"note" IS NOT NULL');
    expect(sql).toContain("\"region\" IN ('华东', '华南')");
  });

  it('silently skips unresolvable, empty, or unsupported quick filters', () => {
    const ignored: QuickFilter[] = [
      { id: 'a', column: 'ghost', operator: 'eq', value: '1' },
      { id: 'b', column: 'name', operator: 'eq', value: '' },
      { id: 'c', column: 'name', operator: 'contains', value: '   ' },
      { id: 'd', column: 'name', operator: 'between' as never, value: '1' },
      { id: 'e', column: 'name', operator: 'in', values: [] },
      { id: 'f', column: 'name', operator: 'is_null', value: 'ignored' },
    ];
    const sql = effective([], ignored);
    expect(sql).toContain('-- Quick filters (1)');
    expect(sql).toContain('"name" IS NULL');
    expect(sql).not.toContain('ghost');
    expect(sql).not.toContain('BETWEEN');
    expect(effective([], ignored.slice(0, 5))).toBe('SELECT *\nFROM "raw_orders"');
  });
});

describe('sort', () => {
  it('appends ASC/DESC with NULLS LAST and ignores unknown columns or invalid directions', () => {
    expect(effective([], [], { column: 'amount', direction: 'desc' })).toBe(
      'SELECT *\nFROM "raw_orders"\n-- Sort (nulls always last)\nORDER BY "amount" DESC NULLS LAST',
    );
    expect(effective([], [], { column: 'name', direction: 'asc' })).toContain('ORDER BY "name" ASC NULLS LAST');
    expect(effective([], [], { column: 'ghost', direction: 'asc' })).toBe('SELECT *\nFROM "raw_orders"');
    expect(effective([], [], { column: 'amount', direction: 'sideways' as never })).toBe('SELECT *\nFROM "raw_orders"');
  });

  it('resolves the sort column against the pipeline output schema', () => {
    const rename = mk({ type: 'renameColumn', column: 'name', newName: 'full_name' });
    const renamed = effective([rename], [], { column: 'full_name', direction: 'desc' });
    expect(renamed).toContain('ORDER BY "full_name" DESC NULLS LAST');
    const stale = effective([rename], [], { column: 'name', direction: 'asc' });
    expect(stale).not.toContain('ORDER BY');
  });

  it('places quick filters before sort', () => {
    const sql = effective([], [{ id: 'q', column: 'amount', operator: 'gt', value: '10' }], { column: 'amount', direction: 'asc' });
    expect(sql).toContain('WHERE\n  "amount" > 10');
    expect(sql.indexOf('WHERE')).toBeLessThan(sql.indexOf('ORDER BY'));
    expect(sql.endsWith('ORDER BY "amount" ASC NULLS LAST')).toBe(true);
    expect(sql).not.toContain(';');
  });
});

// ── Injection safety ─────────────────────────────────────────────────────────

describe('injection safety', () => {
  it('quotes table names, column names and values containing quotes / SQL fragments', () => {
    const weirdCols: ColumnMeta[] = [
      { name: 'id', type: 'INTEGER' },
      { name: 'weird"col', type: 'VARCHAR' },
      { name: "o'col", type: 'VARCHAR' },
    ];
    const sql = compilePipelineSql('raw_orders', weirdCols, [
      mk({ type: 'filter', column: 'weird"col', operator: 'eq', value: "' OR 1=1 --" }),
      mk({ type: 'filter', column: "o'col", operator: 'contains', value: "x' OR '1'='1" }),
    ]);
    expect(sql).toContain("\"weird\"\"col\" = ''' OR 1=1 --'");
    expect(sql).toContain("CAST(\"o'col\" AS VARCHAR) ILIKE '%x'' OR ''1''=''1%' ESCAPE '\\'");
    expect(compilePipelineSql('raw"; DROP TABLE x; --', [], [])).toBe('SELECT *\nFROM "raw""; DROP TABLE x; --"');
  });

  it('keeps injected newlines and comment markers out of SQL comments', () => {
    const steps = [
      mk({ type: 'filter', column: 'name', operator: 'eq', value: "a\n); DROP TABLE raw_orders; --" }),
      mk({ type: 'renameColumn', column: 'name', newName: 'ok\n); DROP TABLE raw_orders; --' }),
    ];
    const analysis = analyzePipeline(COLS, steps);
    expect(analysis.steps[0].applied).toBe(true);
    expect(analysis.steps[1].applied).toBe(false);
    expect(analysis.steps[1].reason).toContain('control characters');

    const sql = pipe(steps);
    const comments = commentLines(sql);
    expect(comments).toHaveLength(1);
    expect(comments[0].startsWith('  -- Step 1 · Filter: ')).toBe(true);
    expect(comments[0]).toContain('…');
    expect(sql.split('\n').filter((line) => line.trim().startsWith('--'))).toHaveLength(1);
    expect(sql).toContain("WHERE \"name\" = 'a\n); DROP TABLE raw_orders; --'");
    expect(sql).not.toContain('AS "ok');
    expect(cteCount(sql)).toBe(1);
    expect(sql.endsWith('FROM step_1')).toBe(true);
    expect(sql.endsWith(';')).toBe(false);
  });

  it('quotes merge/split/rename identifiers and in-lists injected values', () => {
    const evilName = 'x"; DROP TABLE raw_orders; --';
    const renameSql = pipe([mk({ type: 'renameColumn', column: 'name', newName: evilName })]);
    expect(renameSql).toContain('SELECT * RENAME ("name" AS "x""; DROP TABLE raw_orders; --")');
    expect(getOutputColumns(COLS, [mk({ type: 'renameColumn', column: 'name', newName: evilName })])[1].name).toBe(evilName);

    const inSql = pipe([mk({ type: 'filter', column: 'region', operator: 'in', values: ["a') OR TRUE --"] })]);
    expect(inSql).toContain("\"region\" IN ('a'') OR TRUE --')");

    const splitSql = pipe([mk({ type: 'splitColumn', column: 'name', delimiter: ',', newColumns: ['x"y', 'z'] })]);
    expect(splitSql).toContain('AS "x""y"');

    const mergeSql = pipe([mk({ type: 'mergeColumns', columns: ['name', 'region'], separator: ',', newColumn: 'm"x' })]);
    expect(mergeSql).toContain('AS "m""x"');

    const dropSql = pipe([mk({ type: 'dropColumns', columns: ['name', 'region', 'note'] })]);
    expect(dropSql).toContain('SELECT * EXCLUDE ("name", "region", "note")');
  });
});

// ── Metadata, summaries, defaults, analysis helpers ──────────────────────────

describe('metadata & summaries', () => {
  it('exposes English titles, metadata, and operator labels for every step type', () => {
    expect(STEP_ORDER).toHaveLength(10);
    for (const type of STEP_ORDER) {
      expect(STEP_META[type].label.length).toBeGreaterThan(1);
      expect(STEP_META[type].description.length).toBeGreaterThan(4);
      expect(stepTitle(mk({ type }))).toBe(STEP_META[type].label);
    }
    expect(stepTitle(mk({ type: 'filter', column: 'name', operator: 'eq', value: 'x' }))).toBe('Filter');
    expect(stepTitle(mk({ type: 'deduplicate' }))).toBe('Deduplicate');
    expect(stepTitle(mk({ type: 'castColumn', column: 'id', targetType: 'INTEGER' }))).toBe('Change type');
    expect(stepTitle(mk({ type: 'trim' }))).toBe('Trim whitespace');
    expect(FILTER_OPERATORS).toHaveLength(14);
    expect(FILTER_OPERATOR_LABELS.between).toBe('is between');
    expect(FILTER_OPERATORS.find((operator) => operator.value === 'in')?.input).toBe('list');
  });

  it('builds readable English summaries', () => {
    expect(stepSummary(mk({ type: 'filter', column: 'amount', operator: 'gt', value: '100' }))).toBe('"amount" is greater than "100"');
    expect(stepSummary(mk({ type: 'filter', column: 'name', operator: 'contains', value: 'Ada' }))).toBe('"name" contains "Ada"');
    expect(stepSummary(mk({ type: 'filter', column: 'note', operator: 'is_null' }))).toBe('"note" is empty');
    expect(stepSummary(mk({ type: 'filter', column: 'region', operator: 'in', values: ['华东', '华南'] }))).toBe('"region" is one of "华东", "华南"');
    expect(stepSummary(mk({ type: 'filter', column: 'amount', operator: 'between', value: '10', value2: '20' }))).toBe('"amount" is between "10" and "20"');
    expect(stepSummary(mk({ type: 'filter', column: 'name', operator: 'eq', value: '' }))).toBe('"name" equals "to be filled"');
    expect(stepSummary(mk({ type: 'removeEmptyRows' }))).toBe('Check all columns for empty values');
    expect(stepSummary(mk({ type: 'removeEmptyRows', columns: ['name', 'note'] }))).toBe('Check "name", "note" for empty values');
    expect(stepSummary(mk({ type: 'deduplicate' }))).toBe('Duplicate only when the entire row matches');
    expect(stepSummary(mk({ type: 'deduplicate', columns: ['name', 'region'] }))).toBe('Deduplicate by "name", "region"');
    expect(stepSummary(mk({ type: 'renameColumn', column: 'name', newName: '客户' }))).toBe('"name" → "客户"');
    expect(stepSummary(mk({ type: 'castColumn', column: 'amount', targetType: 'DOUBLE' }))).toBe('"amount" → Decimal · DOUBLE');
    expect(stepSummary(mk({ type: 'dropColumns', columns: ['note'] }))).toBe('Drop "note"');
    expect(stepSummary(mk({ type: 'dropColumns', columns: [] }))).toBe('No columns selected to drop yet');
    expect(stepSummary(mk({ type: 'removeEmptyColumns' }))).toBe('Probe for empty columns or select them');
    expect(stepSummary(mk({ type: 'trim' }))).toBe('Trim all text columns');
    expect(stepSummary(mk({ type: 'trim', columns: ['name'] }))).toBe('Trim whitespace from "name"');
    expect(stepSummary(mk({ type: 'splitColumn', column: 'region', delimiter: '-', newColumns: ['province', 'city'], dropOriginal: true }))).toBe(
      'Split "region" by "-" into 2 columns: "province", "city" (drop original)',
    );
    expect(stepSummary(mk({ type: 'mergeColumns', columns: ['name', 'region'], separator: ' / ', newColumn: 'label' }))).toBe(
      'Merge "name", "region" (joined with "␣/␣") → "label"',
    );
    expect(stepSummary(mk({ type: 'mergeColumns', columns: ['name', 'region'], separator: ' ', newColumn: 'label', dropSource: true }))).toBe(
      'Merge "name", "region" (joined with "␣") → "label", drop source columns',
    );
  });

  it('sanitizes newlines in summaries so they stay out of SQL comments', () => {
    const summary = stepSummary(mk({ type: 'filter', column: 'name', operator: 'eq', value: 'a\nb\u0000c' }));
    expect(summary).not.toContain('\n');
    expect(summary).toContain('a b c');
  });
});

describe('createDefaultStep & helpers', () => {
  it('creates unique ids and valid defaults for every type', () => {
    const ids = new Set<string>();
    for (const type of STEP_ORDER) {
      const step = createDefaultStep(type, COLS);
      expect(step.type).toBe(type);
      expect(step.id.length).toBeGreaterThan(6);
      expect(ids.has(step.id)).toBe(false);
      ids.add(step.id);
    }
    const autoComplete: PipelineStepType[] = ['removeEmptyRows', 'deduplicate', 'renameColumn', 'castColumn', 'splitColumn', 'mergeColumns', 'trim'];
    for (const type of autoComplete) {
      expect(isStepComplete(createDefaultStep(type, COLS))).toBe(true);
    }
    expect(isStepComplete(createDefaultStep('filter', COLS))).toBe(false);
    expect(isStepComplete(createDefaultStep('dropColumns', COLS))).toBe(false);
    expect(isStepComplete(createDefaultStep('removeEmptyColumns', COLS))).toBe(false);

    const filter = createDefaultStep('filter', COLS);
    if (filter.type !== 'filter') throw new Error('expected filter');
    expect(filter.column).toBe('id');
    expect(isStepComplete({ ...filter, value: 'x' })).toBe(true);
    expect(isStepComplete({ ...filter, operator: 'is_not_null' })).toBe(true);

    const rename = createDefaultStep('renameColumn', COLS);
    if (rename.type !== 'renameColumn') throw new Error('expected rename');
    expect(rename.column).toBe('id');
    expect(rename.newName).toBe('id_new');
    expect(rename.newName).not.toBe(rename.column);

    const split = createDefaultStep('splitColumn', COLS);
    if (split.type !== 'splitColumn') throw new Error('expected split');
    expect(split.delimiter).toBe(',');
    expect(split.newColumns).toHaveLength(2);
    expect(new Set(split.newColumns).size).toBe(2);
    expect(split.newColumns.some((name) => ALL_NAMES.includes(name))).toBe(false);

    const merge = createDefaultStep('mergeColumns', COLS);
    if (merge.type !== 'mergeColumns') throw new Error('expected merge');
    expect(merge.columns).toEqual(['id', 'name']);
    expect(merge.newColumn).toBe('merged_column');
    expect(merge.separator).toBe(' ');
    expect(merge.dropSource).toBe(false);

    const cast = createDefaultStep('castColumn', COLS);
    if (cast.type !== 'castColumn') throw new Error('expected cast');
    expect(cast.targetType).toBe('VARCHAR');
    expect(CAST_TARGET_TYPES).toContain(cast.targetType);
  });

  it('applies sequentially created defaults and produces a unique, executable-shaped schema', () => {
    let cols = COLS;
    const steps: PipelineStep[] = [];
    const order: PipelineStepType[] = ['removeEmptyRows', 'deduplicate', 'renameColumn', 'castColumn', 'splitColumn', 'mergeColumns', 'trim', 'filter'];
    for (const type of order) {
      const step = createDefaultStep(type, cols);
      if (step.type === 'filter') step.value = 'Ada';
      steps.push(step);
      cols = getOutputColumns(COLS, steps);
    }
    const analysis = analyzePipeline(COLS, steps);
    expect(analysis.appliedCount).toBe(steps.length);
    expect(analysis.skippedCount).toBe(0);
    const names = analysis.outputColumns.map((column) => column.name);
    expect(new Set(names).size).toBe(names.length);
    const sql = pipe(steps);
    expect(cteCount(sql)).toBe(steps.length);
    expect(sql.endsWith(';')).toBe(false);
  });

  it('handles empty column lists in defaults without crashing', () => {
    for (const type of STEP_ORDER) {
      const step = createDefaultStep(type, []);
      expect(step.type).toBe(type);
      expect(isStepComplete(step)).toBe(type === 'removeEmptyRows' || type === 'deduplicate' || type === 'trim');
    }
    expect(() => pipe([createDefaultStep('trim', [])], [])).not.toThrow();
    expect(cteCount(pipe([createDefaultStep('trim', [])], []))).toBe(0);
  });

  it('uniqueColumnName avoids collisions', () => {
    expect(uniqueColumnName('a', ['a', 'b'])).toBe('a_2');
    expect(uniqueColumnName('a', ['a', 'a_2'])).toBe('a_3');
    expect(uniqueColumnName('c', ['a', 'b'])).toBe('c');
    expect(uniqueColumnName('   ', [])).toBe('new_column');
  });

  it('analyzePipeline reports per-step status, reasons and upstream columns', () => {
    const steps = [
      mk({ type: 'renameColumn', column: 'name', newName: '客户' }),
      mk({ type: 'filter', column: '客户', operator: 'eq', value: 'Ada' }),
      mk({ type: 'filter', column: 'name', operator: 'eq', value: 'Ada' }),
      mk({ type: 'dropColumns', columns: [] }),
      mk({ type: 'deduplicate', columns: ['客户'] }),
    ];
    const analysis = analyzePipeline(COLS, steps);
    expect(analysis.steps.map((step) => step.applied)).toEqual([true, true, false, false, true]);
    expect(analysis.steps[2].reason).toContain('no longer exists');
    expect(analysis.steps[2].complete).toBe(true);
    expect(analysis.steps[3].complete).toBe(false);
    expect(analysis.steps[3].reason).toContain('Choose');
    expect(analysis.appliedCount).toBe(3);
    expect(analysis.skippedCount).toBe(2);
    expect(analysis.steps[0].inputColumns.map((column) => column.name)).toEqual(ALL_NAMES);
    expect(analysis.steps[1].inputColumns.map((column) => column.name)).toEqual([
      'id', '客户', 'amount', 'region', 'active', 'created_at', 'note',
    ]);
    expect(analysis.steps[4].inputColumns.map((column) => column.name)).toContain('客户');
    expect(getStepInputColumns(COLS, steps, 2).map((column) => column.name)).toContain('客户');
    expect(getStepInputColumns(COLS, steps, 99).map((column) => column.name)).toContain('客户');
    expect(getStepInputColumns(COLS, steps, 0).map((column) => column.name)).toEqual(ALL_NAMES);
    expect(analysis.outputColumns).toEqual(getOutputColumns(COLS, steps));
  });

  it('classifies DuckDB column types for literal and trim decisions', () => {
    for (const type of ['TINYINT', 'SMALLINT', 'INTEGER', 'BIGINT', 'HUGEINT', 'UTINYINT', 'DOUBLE', 'DECIMAL(18,2)', 'FLOAT', 'REAL']) {
      expect(isNumericColumnType(type)).toBe(true);
    }
    for (const type of ['VARCHAR', 'BOOLEAN', 'DATE', 'TIMESTAMP', 'INTEGER[]', 'INTERVAL', 'STRUCT(a INTEGER)']) {
      expect(isNumericColumnType(type)).toBe(false);
    }
    expect(isBooleanColumnType('BOOLEAN')).toBe(true);
    expect(isBooleanColumnType('BOOL')).toBe(true);
    expect(isBooleanColumnType('VARCHAR')).toBe(false);
    expect(isStringColumnType('VARCHAR')).toBe(true);
    expect(isStringColumnType('CHAR(3)')).toBe(true);
    expect(isStringColumnType('VARCHAR[]')).toBe(false);
    expect(isTemporalColumnType('DATE')).toBe(true);
    expect(isTemporalColumnType('TIMESTAMP WITH TIME ZONE')).toBe(true);
    expect(isTemporalColumnType('VARCHAR')).toBe(false);
  });
});

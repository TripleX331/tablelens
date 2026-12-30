import { describe, expect, it } from 'vitest';
import type { ChartAggregate, ChartConfig, ChartType, ColumnMeta } from '../../types';
import {
  AGGREGATE_META,
  CHART_LIMITS,
  SCATTER_MAX_POINTS,
  aggregateOptionLabel,
  buildChartAriaLabel,
  buildChartFilename,
  buildChartSql,
  buildChartTitle,
  computeChartInsight,
  computePearsonCorrelation,
  countChartPoints,
  defaultChartConfig,
  describeCorrelation,
  formatCorrelation,
  formatFullNumber,
  formatNumber,
  formatPercent,
  isBooleanType,
  isChartAggregate,
  isChartType,
  isIdLikeColumn,
  isNumericType,
  isTemporalType,
  limitOptionLabel,
  metricDisplayName,
  metricHintRank,
  metricTooltipLabel,
  normalizeChartRows,
  normalizeLimitForType,
  pickDimension,
  pickMetric,
  quoteIdent,
  reconcileChartConfig,
  stripSqlTerminator,
  switchChartType,
  validateChartConfig,
  type ChartData,
  type ReconcileResult,
} from './chartBuilder';

const ordersColumns: ColumnMeta[] = [
  { name: 'order_id', type: 'BIGINT' },
  { name: 'order_date', type: 'DATE' },
  { name: 'order_month', type: 'VARCHAR' },
  { name: 'region', type: 'VARCHAR' },
  { name: 'channel', type: 'VARCHAR' },
  { name: 'customer_name', type: 'VARCHAR' },
  { name: 'product_category', type: 'VARCHAR' },
  { name: 'quantity', type: 'BIGINT' },
  { name: 'unit_price', type: 'DECIMAL(18,2)' },
  { name: 'discount', type: 'DOUBLE' },
  { name: 'amount', type: 'DOUBLE' },
  { name: 'payment_status', type: 'VARCHAR' },
  { name: 'sales_rep', type: 'VARCHAR' },
];

const eventsColumns: ColumnMeta[] = [
  { name: 'event_id', type: 'BIGINT' },
  { name: 'user_id', type: 'VARCHAR' },
  { name: 'event', type: 'VARCHAR' },
  { name: 'event_time', type: 'TIMESTAMP' },
  { name: 'device', type: 'VARCHAR' },
  { name: 'city', type: 'VARCHAR' },
  { name: 'duration_ms', type: 'BIGINT' },
  { name: 'revenue', type: 'DOUBLE' },
  { name: 'experiment_group', type: 'VARCHAR' },
];

const customerColumns: ColumnMeta[] = [
  { name: 'customer_id', type: 'BIGINT' },
  { name: 'name', type: 'VARCHAR' },
  { name: 'gender', type: 'VARCHAR' },
  { name: 'age', type: 'BIGINT' },
  { name: 'city', type: 'VARCHAR' },
  { name: 'member_level', type: 'VARCHAR' },
  { name: 'registered_at', type: 'TIMESTAMP' },
  { name: 'total_spend', type: 'DOUBLE' },
  { name: 'preferred_channel', type: 'VARCHAR' },
  { name: 'note', type: 'VARCHAR' },
];

const logisticsColumns: ColumnMeta[] = [
  { name: 'shipment_id', type: 'BIGINT' },
  { name: 'ship_date', type: 'DATE' },
  { name: 'carrier', type: 'VARCHAR' },
  { name: 'status', type: 'VARCHAR' },
  { name: 'weight_kg', type: 'DOUBLE' },
  { name: 'freight_fee', type: 'DECIMAL(12,2)' },
];

const regionAmountColumns: ColumnMeta[] = [
  { name: 'region', type: 'VARCHAR' },
  { name: 'amount', type: 'DOUBLE' },
];

function cfg(partial: Partial<ChartConfig> = {}): ChartConfig {
  return { type: 'bar', xColumn: 'region', yColumn: 'amount', aggregate: 'sum', limit: 10, ...partial };
}

function expectOk(result: ReturnType<typeof buildChartSql>) {
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(result.error);
  return result;
}

describe('type recognition', () => {
  it('recognizes DuckDB numeric families and decimal precision', () => {
    for (const t of [
      'TINYINT', 'SMALLINT', 'INTEGER', 'BIGINT', 'HUGEINT', 'UTINYINT', 'USMALLINT',
      'UINTEGER', 'UBIGINT', 'FLOAT', 'DOUBLE', 'REAL', 'NUMERIC', 'DECIMAL(18,2)',
      'DECIMAL(38, 10)', 'DOUBLE PRECISION', 'INT64', 'UInt32', 'Float64', 'Decimal128(10, 2)',
    ]) {
      expect(isNumericType(t), t).toBe(true);
    }
  });

  it('never treats bool, temporal, text or nested types as numeric', () => {
    for (const t of ['BOOLEAN', 'BOOL', 'DATE', 'TIME', 'TIMESTAMP', 'TIMESTAMP WITH TIME ZONE', 'VARCHAR', 'ENUM', 'INTERVAL', 'BIGINT[]', 'STRUCT(a INT)', '']) {
      expect(isNumericType(t), t).toBe(false);
    }
    expect(isBooleanType('BOOLEAN')).toBe(true);
    expect(isBooleanType('BOOL')).toBe(true);
    expect(isBooleanType('BIGINT')).toBe(false);
  });

  it('recognizes temporal types including timezone and Arrow forms', () => {
    for (const t of ['DATE', 'TIME', 'TIMESTAMP', 'TIMESTAMP WITH TIME ZONE', 'TIMESTAMPTZ', 'DateTime', 'DATE32', 'Time64', 'Timestamp']) {
      expect(isTemporalType(t), t).toBe(true);
    }
    for (const t of ['INTERVAL', 'VARCHAR', 'BIGINT', 'BOOLEAN']) {
      expect(isTemporalType(t), t).toBe(false);
    }
  });

  it('identifies ID-like columns', () => {
    for (const n of ['id', 'order_id', 'event_id', '订单编号', '订单号', 'ID']) {
      expect(isIdLikeColumn(n), n).toBe(true);
    }
    for (const n of ['idea', 'region', 'order_id_count', 'valid']) {
      expect(isIdLikeColumn(n), n).toBe(false);
    }
  });
});

describe('default inference', () => {
  it('infers bar defaults for the orders sample: region x amount, sum, top 10', () => {
    expect(defaultChartConfig(ordersColumns)).toEqual({
      type: 'bar', xColumn: 'region', yColumn: 'amount', aggregate: 'sum', limit: 10,
    });
  });

  it('uses dimension and metric business hints ahead of column order', () => {
    const cfgEvents = defaultChartConfig(eventsColumns);
    expect(cfgEvents.xColumn).toBe('event');
    expect(cfgEvents.yColumn).toBe('revenue');

    const cfgCustomers = defaultChartConfig(customerColumns);
    expect(cfgCustomers.yColumn).toBe('total_spend');
    expect(cfgCustomers.yColumn).not.toBe('age');

    const cfgLogistics = defaultChartConfig(logisticsColumns);
    expect(cfgLogistics.yColumn).toBe('freight_fee');
    expect(cfgLogistics.yColumn).not.toBe('weight_kg');
  });

  it('ranks metric hints by priority, not merely column order', () => {
    expect(metricHintRank('total_spend')).toBeLessThan(metricHintRank('age'));
    expect(metricHintRank('freight_fee')).toBeLessThan(metricHintRank('weight_kg'));
    expect(metricHintRank('amount')).toBeLessThan(metricHintRank('unit_price'));
    expect(metricHintRank('revenue')).toBeLessThan(metricHintRank('duration_ms'));
  });

  it('skips ID columns and falls back to the first non-numeric / numeric column', () => {
    const cols: ColumnMeta[] = [
      { name: 'order_id', type: 'BIGINT' },
      { name: 'code', type: 'VARCHAR' },
      { name: 'value', type: 'DOUBLE' },
    ];
    expect(pickDimension(cols)).toBe('code');
    expect(pickMetric(cols)).toBe('value');
    const c = defaultChartConfig(cols);
    expect(c.xColumn).toBe('code');
    expect(c.yColumn).toBe('value');
    expect(c.aggregate).toBe('sum');

    const lowCard: ColumnMeta[] = [
      { name: 'customer_name', type: 'VARCHAR' },
      { name: 'region', type: 'VARCHAR' },
      { name: 'amount', type: 'DOUBLE' },
    ];
    expect(pickDimension(lowCard)).toBe('region');
  });

  it('falls back to count for all-text results (and skips numeric IDs as metrics)', () => {
    const textOnly: ColumnMeta[] = [
      { name: 'chat_id', type: 'BIGINT' },
      { name: 'content', type: 'VARCHAR' },
      { name: 'status', type: 'VARCHAR' },
    ];
    const c = defaultChartConfig(textOnly);
    expect(c.xColumn).toBe('status');
    expect(c.yColumn).toBe('');
    expect(c.aggregate).toBe('count');
    expect(validateChartConfig(c, textOnly)).toEqual([]);

    const idOnly: ColumnMeta[] = [
      { name: 'id', type: 'BIGINT' },
      { name: 'region', type: 'VARCHAR' },
    ];
    expect(defaultChartConfig(idOnly).aggregate).toBe('count');
  });

  it('infers scatter defaults from two numeric columns, preferring non-ID and hint-ranked columns', () => {
    const c = defaultChartConfig(ordersColumns, 'scatter');
    expect(c).toEqual({ type: 'scatter', xColumn: 'amount', yColumn: 'unit_price', aggregate: 'sum', limit: 5000 });
    expect(SCATTER_MAX_POINTS).toBe(5000);

    const oneNumeric: ColumnMeta[] = [
      { name: 'region', type: 'VARCHAR' },
      { name: 'amount', type: 'DOUBLE' },
    ];
    const s = defaultChartConfig(oneNumeric, 'scatter');
    expect(s.xColumn).toBe('amount');
    expect(s.yColumn).toBe('');
    expect(s.limit).toBe(5000);
    expect(validateChartConfig(s, oneNumeric)[0].message).toContain('at least two numeric columns');

    const noNumeric: ColumnMeta[] = [{ name: 'region', type: 'VARCHAR' }, { name: 'channel', type: 'VARCHAR' }];
    const s2 = defaultChartConfig(noNumeric, 'scatter');
    expect(s2.xColumn).toBe('');
    expect(s2.yColumn).toBe('');
  });

  it('infers box defaults with a non-numeric group and a numeric value', () => {
    expect(defaultChartConfig(ordersColumns, 'box')).toEqual({
      type: 'box', xColumn: 'region', yColumn: 'amount', aggregate: 'sum', limit: 10,
    });
    const numericOnly: ColumnMeta[] = [
      { name: 'amount', type: 'DOUBLE' },
      { name: 'quantity', type: 'BIGINT' },
    ];
    const c = defaultChartConfig(numericOnly, 'box');
    expect(c.yColumn).toBe('amount');
    expect(c.xColumn).toBe('quantity');
    expect(validateChartConfig(c, numericOnly)).toEqual([]);
  });

  it('returns empty selections for empty columns without throwing', () => {
    const c = defaultChartConfig([]);
    expect(c.xColumn).toBe('');
    expect(c.yColumn).toBe('');
    expect(validateChartConfig(c, [])[0].code).toBe('no-columns');
  });
});

describe('SQL construction', () => {
  const base = 'SELECT * FROM "orders_raw"';

  it('builds a safe bar query wrapped around the current result SQL', () => {
    const res = expectOk(buildChartSql(base + ';', ordersColumns, cfg()));
    expect(res.rowLimit).toBe(10);
    expect(res.sql).toBe([
      'SELECT CAST("region" AS VARCHAR) AS "__dim",',
      '       SUM(TRY_CAST("amount" AS DOUBLE)) AS "__value"',
      'FROM (',
      '    SELECT * FROM "orders_raw"',
      '  ) AS _src',
      'WHERE "region" IS NOT NULL AND TRY_CAST("amount" AS DOUBLE) IS NOT NULL',
      'GROUP BY "region"',
      'ORDER BY "__value" DESC NULLS LAST, "region" ASC NULLS LAST',
      'LIMIT 10',
    ].join('\n'));
    expect(res.sql).not.toContain(';');
  });

  it('strips trailing semicolons and keeps manual ORDER BY / CTE subqueries intact', () => {
    const manual = 'WITH x AS (SELECT * FROM t) SELECT * FROM x ORDER BY a DESC;; ';
    const res = expectOk(buildChartSql(manual, regionAmountColumns, cfg()));
    expect(res.sql).toContain('    WITH x AS (SELECT * FROM t) SELECT * FROM x ORDER BY a DESC');
    expect(res.sql).toContain(') AS _src');
    expect(stripSqlTerminator('  SELECT 1 ; ; ')).toBe('SELECT 1');
  });

  it('quotes identifiers and escapes embedded double quotes and SQL metacharacters', () => {
    const cols: ColumnMeta[] = [
      { name: '地 区', type: 'VARCHAR' },
      { name: 'weird"name', type: 'DOUBLE' },
      { name: 'select', type: 'DOUBLE' },
      { name: 'a; DROP TABLE x;--', type: 'DOUBLE' },
    ];
    expect(quoteIdent('a"b')).toBe('"a""b"');
    const res = expectOk(buildChartSql(base, cols, {
      type: 'bar', xColumn: '地 区', yColumn: 'weird"name', aggregate: 'sum', limit: 15,
    }));
    expect(res.sql).toContain('CAST("地 区" AS VARCHAR) AS "__dim"');
    expect(res.sql).toContain('SUM(TRY_CAST("weird""name" AS DOUBLE))');
    expect(res.sql).toContain('GROUP BY "地 区"');
    expect(res.sql).toContain('LIMIT 15');

    const res2 = expectOk(buildChartSql(base, cols, {
      type: 'bar', xColumn: 'select', yColumn: 'a; DROP TABLE x;--', aggregate: 'avg', limit: 10,
    }));
    expect(res2.sql).toContain('"select"');
    expect(res2.sql).toContain('"a; DROP TABLE x;--"');
    // The metacharacter column name stays inside quoted identifiers only.
    expect(res2.sql.split('"a; DROP TABLE x;--"').length).toBeGreaterThanOrEqual(3);
  });

  it('whitelists every aggregate function and uses TRY_CAST for numeric metrics', () => {
    const expected: Record<Exclude<ChartAggregate, 'count'>, string> = {
      sum: 'SUM(TRY_CAST("amount" AS DOUBLE))',
      avg: 'AVG(TRY_CAST("amount" AS DOUBLE))',
      min: 'MIN(TRY_CAST("amount" AS DOUBLE))',
      max: 'MAX(TRY_CAST("amount" AS DOUBLE))',
      median: 'MEDIAN(TRY_CAST("amount" AS DOUBLE))',
    };
    for (const aggregate of ['sum', 'avg', 'min', 'max', 'median'] as const) {
      const res = expectOk(buildChartSql(base, ordersColumns, cfg({ aggregate })));
      expect(res.sql).toContain(expected[aggregate] + ' AS "__value"');
      expect(res.sql).toContain('WHERE "region" IS NOT NULL AND TRY_CAST("amount" AS DOUBLE) IS NOT NULL');
    }
  });

  it('uses COUNT(*) and ignores the metric column for count aggregation', () => {
    const res = expectOk(buildChartSql(base, ordersColumns, cfg({ aggregate: 'count', yColumn: '' })));
    expect(res.sql).toContain('COUNT(*) AS "__value"');
    expect(res.sql).not.toContain('TRY_CAST');
    expect(res.sql).toContain('WHERE "region" IS NOT NULL\n');
    expect(res.sql).not.toContain('amount');
    expect(metricTooltipLabel(cfg({ aggregate: 'count' }))).toBe('Rows');
    expect(metricDisplayName(cfg({ aggregate: 'count' }))).toBe('Rows');

    // Even a non-numeric or missing y is harmless in count mode.
    const res2 = expectOk(buildChartSql(base, ordersColumns, cfg({ aggregate: 'count', yColumn: 'region' })));
    expect(res2.sql).toContain('COUNT(*)');
  });

  it('sorts line charts by the raw dimension ascending (temporal preserved) and keeps the limit', () => {
    const res = expectOk(buildChartSql(base, ordersColumns, {
      type: 'line', xColumn: 'order_date', yColumn: 'amount', aggregate: 'avg', limit: 15,
    }));
    expect(res.type).toBe('line');
    expect(res.rowLimit).toBe(15);
    expect(res.sql).toContain('SELECT CAST("order_date" AS VARCHAR) AS "__dim",');
    expect(res.sql).toContain('AVG(TRY_CAST("amount" AS DOUBLE)) AS "__value"');
    expect(res.sql).toContain('GROUP BY "order_date"');
    expect(res.sql).toContain('ORDER BY "order_date" ASC NULLS LAST');
    expect(res.sql).toContain('LIMIT 15');
    expect(res.sql).not.toContain('ORDER BY "__value"');
  });

  it('orders bar charts by aggregate descending then dimension ascending', () => {
    const res = expectOk(buildChartSql(base, ordersColumns, cfg({ limit: 30 })));
    expect(res.sql).toContain('ORDER BY "__value" DESC NULLS LAST, "region" ASC NULLS LAST');
    expect(res.sql).toContain('LIMIT 30');
    expect(res.rowLimit).toBe(30);
  });

  it('builds scatter SQL with numeric casts, null filtering and a 5,000 point cap', () => {
    const res = expectOk(buildChartSql(base, ordersColumns, {
      type: 'scatter', xColumn: 'unit_price', yColumn: 'amount', aggregate: 'sum', limit: 12000,
    }));
    expect(res.sql).toBe([
      'SELECT TRY_CAST("unit_price" AS DOUBLE) AS "__x", TRY_CAST("amount" AS DOUBLE) AS "__y"',
      'FROM (',
      '    SELECT * FROM "orders_raw"',
      '  ) AS _src',
      'WHERE TRY_CAST("unit_price" AS DOUBLE) IS NOT NULL AND TRY_CAST("amount" AS DOUBLE) IS NOT NULL',
      'LIMIT 5000',
    ].join('\n'));
    expect(res.rowLimit).toBe(5000);
    expect(res.sql).not.toContain('GROUP BY');
    expect(res.sql).not.toContain('ORDER BY');

    const custom = expectOk(buildChartSql(base, ordersColumns, {
      type: 'scatter', xColumn: 'unit_price', yColumn: 'amount', aggregate: 'sum', limit: 1000,
    }));
    expect(custom.sql).toContain('LIMIT 1000');
    expect(custom.rowLimit).toBe(1000);
  });

  it('builds box plot SQL with five-number summary quantiles and frequency ordered groups', () => {
    const res = expectOk(buildChartSql(base, ordersColumns, {
      type: 'box', xColumn: 'region', yColumn: 'amount', aggregate: 'sum', limit: 15,
    }));
    expect(res.sql).toBe([
      'SELECT CAST("region" AS VARCHAR) AS "__group",',
      '       MIN(TRY_CAST("amount" AS DOUBLE)) AS "__min",',
      '       quantile_cont(TRY_CAST("amount" AS DOUBLE), 0.25) AS "__q1",',
      '       quantile_cont(TRY_CAST("amount" AS DOUBLE), 0.5) AS "__median",',
      '       quantile_cont(TRY_CAST("amount" AS DOUBLE), 0.75) AS "__q3",',
      '       MAX(TRY_CAST("amount" AS DOUBLE)) AS "__max"',
      'FROM (',
      '    SELECT * FROM "orders_raw"',
      '  ) AS _src',
      'WHERE "region" IS NOT NULL AND TRY_CAST("amount" AS DOUBLE) IS NOT NULL',
      'GROUP BY "region"',
      'ORDER BY COUNT(*) DESC, "region" ASC NULLS LAST',
      'LIMIT 15',
    ].join('\n'));
    expect(res.rowLimit).toBe(15);
  });

  it('rejects empty SQL and invalid configurations without emitting partial SQL', () => {
    for (const empty of ['', '   ', ';;;', '  ;  ']) {
      const res = buildChartSql(empty, ordersColumns, cfg());
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.code).toBe('empty-sql');
        expect(res.issues.length).toBeGreaterThan(0);
      }
    }
    const noCols = buildChartSql(base, [], cfg());
    expect(noCols.ok).toBe(false);

    const badType = buildChartSql(base, ordersColumns, { ...cfg(), type: 'pie' as ChartType });
    expect(badType.ok).toBe(false);
    if (!badType.ok) expect(badType.issues[0].code).toBe('bad-type');

    const badAgg = buildChartSql(base, ordersColumns, { ...cfg(), aggregate: 'sum; DROP TABLE x' as ChartAggregate });
    expect(badAgg.ok).toBe(false);
    if (!badAgg.ok) expect(badAgg.issues[0].code).toBe('bad-aggregate');
  });

  it('rejects illegal scatter / box / bar combinations and never builds bad SQL', () => {
    // scatter with non-numeric X
    let res = buildChartSql(base, ordersColumns, { type: 'scatter', xColumn: 'region', yColumn: 'amount', aggregate: 'sum', limit: 5000 });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error).toContain('numeric');
      expect(JSON.stringify(res)).not.toContain('SELECT');
    }
    // scatter with identical axes
    res = buildChartSql(base, ordersColumns, { type: 'scatter', xColumn: 'amount', yColumn: 'amount', aggregate: 'sum', limit: 5000 });
    expect(res.ok).toBe(false);
    // scatter with only one numeric column
    res = buildChartSql(base, regionAmountColumns, { type: 'scatter', xColumn: 'amount', yColumn: '', aggregate: 'sum', limit: 5000 });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toContain('at least two numeric columns');
    // box without a numeric column
    res = buildChartSql(base, [{ name: 'region', type: 'VARCHAR' }, { name: 'channel', type: 'VARCHAR' }], {
      type: 'box', xColumn: 'region', yColumn: '', aggregate: 'sum', limit: 10,
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toContain('numeric column');
    // box with a text value column
    res = buildChartSql(base, ordersColumns, { type: 'box', xColumn: 'region', yColumn: 'channel', aggregate: 'sum', limit: 10 });
    expect(res.ok).toBe(false);
    // box without a group
    res = buildChartSql(base, ordersColumns, { type: 'box', xColumn: '', yColumn: 'amount', aggregate: 'sum', limit: 10 });
    expect(res.ok).toBe(false);
    // bar with non-numeric metric for sum
    res = buildChartSql(base, ordersColumns, cfg({ yColumn: 'region' }));
    expect(res.ok).toBe(false);
    // bar with a missing dimension
    res = buildChartSql(base, ordersColumns, cfg({ xColumn: 'nope' }));
    expect(res.ok).toBe(false);
    res = buildChartSql(base, ordersColumns, cfg({ xColumn: '' }));
    expect(res.ok).toBe(false);
    // bar without metric for sum
    res = buildChartSql(base, ordersColumns, cfg({ yColumn: '' }));
    expect(res.ok).toBe(false);
    // unknown column
    res = buildChartSql(base, ordersColumns, cfg({ yColumn: 'missing' }));
    expect(res.ok).toBe(false);
  });
});

describe('configuration validation and reconciliation', () => {
  it('validates complete configurations cleanly', () => {
    expect(validateChartConfig(cfg(), ordersColumns)).toEqual([]);
    expect(validateChartConfig(cfg({ aggregate: 'count', yColumn: '' }), ordersColumns)).toEqual([]);
    expect(validateChartConfig({ type: 'scatter', xColumn: 'amount', yColumn: 'unit_price', aggregate: 'sum', limit: 5000 }, ordersColumns)).toEqual([]);
    expect(validateChartConfig({ type: 'box', xColumn: 'region', yColumn: 'amount', aggregate: 'sum', limit: 10 }, ordersColumns)).toEqual([]);
  });

  it('reports inline-friendly issues for each illegal combination', () => {
    const scatterBad = validateChartConfig({ type: 'scatter', xColumn: 'region', yColumn: 'amount', aggregate: 'sum', limit: 5000 }, ordersColumns);
    expect(scatterBad.map((i) => i.field)).toContain('x');
    expect(scatterBad[0].message).toContain("isn't numeric");

    const scatterSame = validateChartConfig({ type: 'scatter', xColumn: 'amount', yColumn: 'amount', aggregate: 'sum', limit: 5000 }, ordersColumns);
    expect(scatterSame.some((i) => i.code === 'same-axis')).toBe(true);

    const boxNoNumeric = validateChartConfig({ type: 'box', xColumn: 'region', yColumn: '', aggregate: 'sum', limit: 10 }, regionAmountColumns.filter((c) => c.name === 'region'));
    expect(boxNoNumeric.some((i) => i.code === 'no-numeric')).toBe(true);

    const badAgg = validateChartConfig({ ...cfg(), aggregate: 'evil' as ChartAggregate }, ordersColumns);
    expect(badAgg.some((i) => i.code === 'bad-aggregate')).toBe(true);

    const badType = validateChartConfig({ ...cfg(), type: 'radar' as ChartType }, ordersColumns);
    expect(badType[0].code).toBe('bad-type');
  });

  it('keeps valid selections when columns are renamed and only fixes missing fields', () => {
    const columns: ColumnMeta[] = ordersColumns.map((c) => c.name === 'region' ? { ...c, name: 'region_name' } : c);
    const res = reconcileChartConfig(cfg(), columns);
    expect(res.config.xColumn).toBe('region_name');
    expect(res.config.yColumn).toBe('amount');
    expect(res.config.limit).toBe(10);
    expect(res.changed).toBe(true);
    expect(res.issues).toEqual([]);
    expect(res.notices.join(' ')).toContain('region_name');
    expect(res.notices.join(' ')).toContain('Dimension column');

    const renamedMetric = ordersColumns.map((c) => c.name === 'amount' ? { ...c, name: 'amount_cny' } : c);
    const res2 = reconcileChartConfig(cfg(), renamedMetric);
    expect(res2.config.xColumn).toBe('region');
    expect(res2.config.yColumn).toBe('amount_cny');
    expect(res2.issues).toEqual([]);
  });

  it('falls back to count when no numeric metric survives a column change', () => {
    const textOnly: ColumnMeta[] = [
      { name: 'region', type: 'VARCHAR' },
      { name: 'channel', type: 'VARCHAR' },
    ];
    const res = reconcileChartConfig(cfg(), textOnly);
    expect(res.config.aggregate).toBe('count');
    expect(res.config.yColumn).toBe('');
    expect(res.config.xColumn).toBe('region');
    expect(res.notices.join(' ')).toContain('Count');
    expect(res.issues).toEqual([]);
  });

  it('auto-selects numeric scatter axes when current columns are non-numeric, preserving a valid Y', () => {
    const res = reconcileChartConfig(cfg(), ordersColumns);
    expect(res.config.type).toBe('bar');
    const scatter = reconcileChartConfig({ ...cfg(), type: 'scatter', limit: 5000 }, ordersColumns);
    expect(scatter.issues).toEqual([]);
    expect(scatter.config.yColumn).toBe('amount');
    expect(scatter.config.xColumn).toBe('unit_price');
    expect(scatter.config.xColumn).not.toBe(scatter.config.yColumn);
    expect(scatter.notices.join(' ')).toContain('X axis');
  });

  it('collapses scatter axes gently when only one numeric column exists', () => {
    const res = reconcileChartConfig({ type: 'scatter', xColumn: '', yColumn: 'amount', aggregate: 'sum', limit: 5000 }, regionAmountColumns);
    expect(res.config.xColumn).toBe('amount');
    expect(res.config.yColumn).toBe('');
    expect(res.issues.some((i) => i.code === 'not-enough-numeric')).toBe(true);
    expect(res.notices.join(' ')).toContain('at least two numeric columns');
    expect(validateChartConfig(res.config, regionAmountColumns)[0].message).toContain('at least two numeric columns');
  });

  it('repairs duplicate scatter axes and non-numeric axes', () => {
    const dup = reconcileChartConfig({ type: 'scatter', xColumn: 'amount', yColumn: 'amount', aggregate: 'sum', limit: 5000 }, ordersColumns);
    expect(dup.config.xColumn).toBe('amount');
    expect(dup.config.yColumn).not.toBe(dup.config.xColumn);
    expect(dup.issues).toEqual([]);
    expect(dup.notices.join(' ')).toContain('same column');

    const nonNum = reconcileChartConfig({ type: 'scatter', xColumn: 'region', yColumn: 'amount', aggregate: 'sum', limit: 5000 }, ordersColumns);
    expect(nonNum.issues).toEqual([]);
    expect(nonNum.config.xColumn).not.toBe('region');
    expect(nonNum.notices.join(' ')).toContain('X axis');
  });

  it('switches types while preserving legal column choices', () => {
    const bar = cfg();
    const box = switchChartType(bar, 'box', ordersColumns);
    expect(box.config).toEqual({ type: 'box', xColumn: 'region', yColumn: 'amount', aggregate: 'sum', limit: 10 });
    expect(box.issues).toEqual([]);

    const line = switchChartType(bar, 'line', ordersColumns);
    expect(line.config).toEqual({ type: 'line', xColumn: 'region', yColumn: 'amount', aggregate: 'sum', limit: 10 });
    expect(line.issues).toEqual([]);

    const scatter = switchChartType(bar, 'scatter', ordersColumns);
    expect(scatter.config.type).toBe('scatter');
    expect(scatter.config.limit).toBe(5000);
    expect(scatter.config.yColumn).toBe('amount');
    expect(scatter.config.xColumn).not.toBe('amount');
    expect(scatter.issues).toEqual([]);
    expect(scatter.notices.length).toBeGreaterThan(0);

    const boxFromScatter = switchChartType(scatter.config, 'box', ordersColumns);
    expect(boxFromScatter.config.xColumn).toBe(scatter.config.xColumn);
    expect(boxFromScatter.config.yColumn).toBe('amount');
    expect(boxFromScatter.config.limit).toBe(10);
    expect(boxFromScatter.issues).toEqual([]);

    const barFromScatter = switchChartType(scatter.config, 'bar', ordersColumns);
    expect(barFromScatter.config.xColumn).toBe(scatter.config.xColumn);
    expect(barFromScatter.config.yColumn).toBe('amount');
    expect(barFromScatter.config.limit).toBe(10);
    expect(barFromScatter.issues).toEqual([]);
  });

  it('auto-adjusts scatter when only one numeric column is available on type switch', () => {
    const bar = cfg();
    const res = switchChartType(bar, 'scatter', regionAmountColumns);
    expect(res.config.xColumn).toBe('amount');
    expect(res.config.yColumn).toBe('');
    expect(res.issues.some((i) => i.code === 'not-enough-numeric')).toBe(true);
    expect(res.notices.join(' ')).toContain('at least two numeric columns');
  });

  it('repairs box configurations when the value becomes non-numeric or equals the group', () => {
    const box = { type: 'box' as const, xColumn: 'region', yColumn: 'channel', aggregate: 'sum' as const, limit: 10 };
    const res = reconcileChartConfig(box, ordersColumns);
    expect(res.config.yColumn).toBe('amount');
    expect(res.config.xColumn).toBe('region');
    expect(res.issues).toEqual([]);
    expect(res.notices.join(' ')).toContain('Value column');

    const same = reconcileChartConfig({ type: 'box', xColumn: 'amount', yColumn: 'amount', aggregate: 'sum', limit: 10 }, ordersColumns);
    expect(same.config.yColumn).toBe('amount');
    expect(same.config.xColumn).toBe('region');
    expect(same.issues).toEqual([]);
    expect(same.notices.join(' ')).toContain('group column');

    const single: ColumnMeta[] = [{ name: 'amount', type: 'DOUBLE' }];
    const singleBox = reconcileChartConfig({ type: 'box', xColumn: 'amount', yColumn: 'amount', aggregate: 'sum', limit: 10 }, single);
    expect(singleBox.config.xColumn).toBe('amount');
    expect(singleBox.issues).toEqual([]);
  });

  it('keeps count aggregation when switching back to sum is impossible', () => {
    const textOnly: ColumnMeta[] = [
      { name: 'region', type: 'VARCHAR' },
      { name: 'channel', type: 'VARCHAR' },
    ];
    const countCfg = cfg({ aggregate: 'count', yColumn: '' });
    const res = reconcileChartConfig({ ...countCfg, aggregate: 'sum' }, textOnly);
    expect(res.config.aggregate).toBe('count');
    expect(res.issues).toEqual([]);
    expect(res.notices.join(' ')).toContain('Count');
  });

  it('is idempotent once reconciled and handles invalid type/aggregate inputs', () => {
    const first = reconcileChartConfig(cfg(), ordersColumns);
    const second = reconcileChartConfig(first.config, ordersColumns);
    expect(second.changed).toBe(false);
    expect(second.notices).toEqual([]);

    const bad = reconcileChartConfig({ type: 'radar' as ChartType, xColumn: 'region', yColumn: 'amount', aggregate: 'evil' as ChartAggregate, limit: 10 }, ordersColumns);
    expect(bad.config.type).toBe('bar');
    expect(bad.config.aggregate).toBe('sum');
    expect(bad.notices.join(' ')).toContain('chart type');
    expect(bad.notices.join(' ')).toContain('aggregation');
  });

  it('normalizes limits and aggregate labels for the UI', () => {
    expect(normalizeLimitForType('bar', 25)).toBe(10);
    expect(normalizeLimitForType('bar', 30)).toBe(30);
    expect(normalizeLimitForType('scatter', 30)).toBe(5000);
    expect(normalizeLimitForType('scatter', 1000)).toBe(1000);
    expect(CHART_LIMITS.bar).toEqual([10, 15, 20, 30, 50]);
    expect(limitOptionLabel('bar', 10)).toBe('Top 10');
    expect(limitOptionLabel('scatter', 5000)).toBe('Up to 5,000 points');
    expect(aggregateOptionLabel('sum')).toContain('SUM');
    expect(aggregateOptionLabel('count')).toContain('COUNT(*)');
    expect(AGGREGATE_META.median.label).toBe('Median');
    expect(isChartType('box')).toBe(true);
    expect(isChartType('pie')).toBe(false);
    expect(isChartAggregate('median')).toBe(true);
    expect(isChartAggregate('mode')).toBe(false);
  });
});

describe('formatting, correlation and insights', () => {
  it('formats compact English numbers and grouped full numbers', () => {
    expect(formatNumber(null)).toBe('—');
    expect(formatNumber(Number.NaN)).toBe('—');
    expect(formatNumber(0)).toBe('0');
    expect(formatNumber(999)).toBe('999');
    expect(formatNumber(1234.5)).toBe('1,234.5');
    expect(formatNumber(9999)).toBe('9,999');
    expect(formatNumber(10000)).toBe('10K');
    expect(formatNumber(12345)).toBe('12.35K');
    expect(formatNumber(125000)).toBe('125K');
    expect(formatNumber(1e8)).toBe('100M');
    expect(formatNumber(123456789)).toBe('123.46M');
    expect(formatNumber(-15000)).toBe('-15K');
    expect(formatNumber(-123456789)).toBe('-123.46M');
    expect(formatNumber(0.00012)).toBe('0.00012');

    expect(formatFullNumber(1234567.5)).toBe('1,234,567.5');
    expect(formatFullNumber(-1234.567)).toBe('-1,234.57');
    expect(formatFullNumber(1000)).toBe('1,000');
    expect(formatFullNumber(null)).toBe('—');
  });

  it('formats percentages and correlations', () => {
    expect(formatPercent(0.235)).toBe('23.5%');
    expect(formatPercent(0.2)).toBe('20%');
    expect(formatPercent(0)).toBe('0%');
    expect(formatPercent(null)).toBe('—');
    expect(formatCorrelation(0.8234)).toBe('0.82');
    expect(formatCorrelation(-0.996)).toBe('-1.00');
    expect(formatCorrelation(0.001)).toBe('0.00');
    expect(formatCorrelation(null)).toBe('—');
    expect(describeCorrelation(0.85)).toBe('Strong positive correlation');
    expect(describeCorrelation(-0.85)).toBe('Strong negative correlation');
    expect(describeCorrelation(0.55)).toBe('Moderate positive correlation');
    expect(describeCorrelation(-0.35)).toBe('Weak negative correlation');
    expect(describeCorrelation(0.1)).toBe('Almost no correlation');
    expect(describeCorrelation(0)).toBe('Almost no correlation');
    expect(describeCorrelation(null)).toBe('Not available');
  });

  it('computes Pearson r and returns null for degenerate input', () => {
    expect(computePearsonCorrelation([{ x: 1, y: 2 }, { x: 2, y: 4 }, { x: 3, y: 6 }])).toBeCloseTo(1, 12);
    expect(computePearsonCorrelation([{ x: 1, y: 6 }, { x: 2, y: 4 }, { x: 3, y: 2 }])).toBeCloseTo(-1, 12);
    expect(computePearsonCorrelation([{ x: 1, y: 1 }, { x: 2, y: 1 }, { x: 3, y: 1 }])).toBeNull();
    expect(computePearsonCorrelation([{ x: 1, y: 2 }])).toBeNull();
    expect(computePearsonCorrelation([])).toBeNull();
    expect(computePearsonCorrelation([{ x: 1, y: 1 }, { x: 2, y: 2 }, { x: 3, y: 4 }])).toBeCloseTo(0.98198, 4);
    // Large offsets should not destroy the mean-centered computation.
    expect(computePearsonCorrelation([{ x: 1e9 + 1, y: 1e9 + 1 }, { x: 1e9 + 2, y: 1e9 + 2 }, { x: 1e9 + 3, y: 1e9 + 3 }])).toBeCloseTo(1, 8);
    expect(computePearsonCorrelation([{ x: 1, y: 2 }, { x: 2, y: Number.NaN }, { x: 3, y: 6 }])).toBeCloseTo(1, 12);
  });

  it('normalizes positional rows for bar/line, scatter and box', () => {
    const bar = normalizeChartRows('bar', [
      ['East China', 120], ['North China', 80], ['Southwest', null], ['', 50], ['bad', 'not-a-number'], ['', ''], ['only-label'],
    ]);
    expect(bar).toEqual({
      type: 'bar',
      points: [
        { label: 'East China', value: 120 },
        { label: 'North China', value: 80 },
        { label: '(Empty)', value: 50 },
      ],
    });
    expect(countChartPoints(bar)).toBe(3);

    const line = normalizeChartRows('line', [['2025-01', '10.5'], ['2025-02', 20], ['2025-03', null]]);
    expect(line).toEqual({ type: 'line', points: [{ label: '2025-01', value: 10.5 }, { label: '2025-02', value: 20 }] });

    const scatter = normalizeChartRows('scatter', [['1', 2], [2, '3.5'], [null, 4], [4, null], ['bad', 5], [5, 6]]);
    expect(scatter).toEqual({ type: 'scatter', points: [{ x: 1, y: 2 }, { x: 2, y: 3.5 }, { x: 5, y: 6 }] });
    expect(countChartPoints(scatter)).toBe(3);

    const box = normalizeChartRows('box', [
      ['East China', 1, 2, 3, 4, 5],
      ['North China', '10', '20', null, '40', '50'],
      ['South China', 1, 2, 3, 4],
    ]);
    expect(box).toEqual({ type: 'box', groups: [{ label: 'East China', min: 1, q1: 2, median: 3, q3: 4, max: 5 }] });
    expect(countChartPoints(box)).toBe(1);
    expect(countChartPoints(null)).toBe(0);
  });

  it('computes bar / line insight chips and narrative from results', () => {
    const data: ChartData = { type: 'bar', points: [{ label: 'East China', value: 300 }, { label: 'North China', value: 200 }, { label: 'South China', value: 100 }] };
    const insight = computeChartInsight(data, cfg());
    const byKey = Object.fromEntries(insight.chips.map((c) => [c.key, c]));
    expect(byKey.count).toMatchObject({ label: 'Groups', value: '3' });
    expect(byKey.top).toMatchObject({ label: 'Top group', value: 'East China', hint: '300' });
    expect(byKey.total).toMatchObject({ value: '600' });
    expect(byKey.mean).toMatchObject({ value: '200' });
    expect(byKey.top.tone).toBe('coral');
    expect(insight.narrative).toContain('"East China" ranks first');
    expect(insight.narrative).toContain('50% of total');
    expect(insight.narrative).toContain('total 600');
    expect(insight.narrative).toContain('mean 200');

    const lineData: ChartData = { type: 'line', points: [{ label: '2025-01', value: 10 }, { label: '2025-02', value: 30 }, { label: '2025-03', value: 20 }] };
    const lineInsight = computeChartInsight(lineData, cfg({ type: 'line', xColumn: 'order_month' }));
    const lineChips = Object.fromEntries(lineInsight.chips.map((c) => [c.key, c]));
    expect(lineChips.count.label).toBe('Data points');
    expect(lineChips.top).toMatchObject({ label: 'Peak', value: '2025-02', hint: '30' });
    expect(lineInsight.narrative).toContain('peaks at "2025-02"');

    const countInsight = computeChartInsight(data, cfg({ aggregate: 'count' }));
    expect(countInsight.chips.find((c) => c.key === 'top')?.hint).toBe('300');
  });

  it('computes scatter insight with Pearson r, cap hint and degenerate fallback', () => {
    const points = Array.from({ length: 6 }, (_, i) => ({ x: i + 1, y: (i + 1) * 2 }));
    const scatterCfg = { type: 'scatter' as const, xColumn: 'unit_price', yColumn: 'amount', aggregate: 'sum' as const, limit: 5000 };
    const insight = computeChartInsight({ type: 'scatter', points }, scatterCfg);
    const byKey = Object.fromEntries(insight.chips.map((c) => [c.key, c]));
    expect(byKey.count).toMatchObject({ label: 'Valid points', value: '6' });
    expect(byKey.r).toMatchObject({ label: 'Correlation r', value: '1.00', hint: 'Strong positive correlation' });
    expect(byKey['mean-x'].value).toBe('3.5');
    expect(byKey['mean-y'].value).toBe('7');
    expect(insight.narrative).toContain('Pearson correlation r = 1.00');
    expect(insight.narrative).toContain('Strong positive correlation');
    expect(insight.narrative).toContain('based on the points shown');

    const capped = computeChartInsight({ type: 'scatter', points }, { ...scatterCfg, limit: 2 });
    expect(capped.chips.find((c) => c.key === 'count')?.hint).toBe('At limit 2');
    expect(capped.narrative).toContain('point limit reached');

    const flat = computeChartInsight({ type: 'scatter', points: [{ x: 1, y: 5 }, { x: 2, y: 5 }, { x: 3, y: 5 }] }, scatterCfg);
    expect(flat.chips.find((c) => c.key === 'r')).toMatchObject({ value: '—', hint: 'Not available' });
    expect(flat.narrative).toContain("Pearson correlation can't be computed");
  });

  it('computes box insight with group count, top median group and range', () => {
    const data: ChartData = {
      type: 'box',
      groups: [
        { label: 'East China', min: 10, q1: 20, median: 30, q3: 40, max: 50 },
        { label: 'North China', min: 5, q1: 25, median: 35, q3: 60, max: 90 },
      ],
    };
    const boxCfg = { type: 'box' as const, xColumn: 'region', yColumn: 'amount', aggregate: 'sum' as const, limit: 10 };
    const insight = computeChartInsight(data, boxCfg);
    const byKey = Object.fromEntries(insight.chips.map((c) => [c.key, c]));
    expect(byKey.count).toMatchObject({ label: 'Groups', value: '2' });
    expect(byKey.top).toMatchObject({ label: 'Top median group', value: 'North China', hint: '35' });
    expect(byKey.median).toMatchObject({ value: '35' });
    expect(byKey.range.value).toBe('5 – 90');
    expect(insight.narrative).toContain('Compared 2 groups');
    expect(insight.narrative).toContain('"North China"');
    expect(insight.narrative).toContain('35');
    expect(insight.narrative).toContain('from 5 to 90');
  });

  it('returns empty insights for empty data', () => {
    expect(computeChartInsight(null, cfg())).toEqual({ chips: [], narrative: '' });
    expect(computeChartInsight({ type: 'bar', points: [] }, cfg())).toEqual({ chips: [], narrative: '' });
    expect(computeChartInsight({ type: 'scatter', points: [] }, cfg({ type: 'scatter' }))).toEqual({ chips: [], narrative: '' });
    expect(computeChartInsight({ type: 'box', groups: [] }, cfg({ type: 'box' }))).toEqual({ chips: [], narrative: '' });
  });
});

describe('titles, aria and export filenames', () => {
  it('builds editorial titles for every chart type', () => {
    const labels = { region: 'Region', amount: 'Sales', price: 'Unit price' };
    const baseTitle = cfg({ xColumn: labels.region, yColumn: labels.amount });
    expect(buildChartTitle(baseTitle)).toBe('Sales · by Region');
    expect(buildChartTitle({ ...baseTitle, type: 'line' })).toBe('Sales · by Region');
    expect(buildChartTitle({ ...baseTitle, aggregate: 'avg' })).toBe('Average Sales · by Region');
    expect(buildChartTitle({ ...baseTitle, aggregate: 'count', yColumn: '' })).toBe('Rows · by Region');
    expect(buildChartTitle({ ...baseTitle, aggregate: 'median' })).toBe('Median Sales · by Region');
    expect(buildChartTitle({ ...baseTitle, type: 'box' })).toBe('Sales · by Region');
    expect(buildChartTitle({ ...baseTitle, type: 'scatter', xColumn: labels.price, yColumn: labels.amount })).toBe('Sales × Unit price');
    expect(metricDisplayName({ ...baseTitle, aggregate: 'min' })).toBe('Min Sales');
    expect(metricDisplayName({ ...baseTitle, aggregate: 'max' })).toBe('Max Sales');
    expect(metricTooltipLabel(baseTitle)).toBe('Sales (Sum)');
  });

  it('builds accessible labels and safe PNG filenames', () => {
    const titleCfg = cfg({ xColumn: 'Region', yColumn: 'Sales' });
    expect(buildChartAriaLabel({ type: 'bar', points: [{ label: 'East China', value: 1 }] }, titleCfg)).toBe('Bar chart: Sales · by Region, 1 group');
    expect(buildChartAriaLabel(null, titleCfg)).toBe('Sales · by Region');
    expect(buildChartAriaLabel({ type: 'scatter', points: [] }, { ...titleCfg, type: 'scatter' })).toContain('Scatter plot');
    expect(buildChartAriaLabel({ type: 'box', groups: [] }, { ...titleCfg, type: 'box' })).toContain('Box plot');

    expect(buildChartFilename(cfg())).toBe('tablelens-bar-region-amount.png');
    expect(buildChartFilename(cfg({ aggregate: 'count' }))).toBe('tablelens-bar-region-count.png');
    expect(buildChartFilename({ type: 'scatter', xColumn: 'unit price', yColumn: 'amount', aggregate: 'sum', limit: 5000 })).toBe('tablelens-scatter-unit-price-amount.png');
    // Unicode names and path characters still collapse into a safe file name.
    expect(buildChartFilename({ type: 'box', xColumn: '地/区', yColumn: '销售:额', aggregate: 'sum', limit: 10 })).toBe('tablelens-box-地-区-销售-额.png');
    expect(buildChartFilename({ type: 'bar', xColumn: '  ', yColumn: '', aggregate: 'count', limit: 10 })).toBe('tablelens-bar-x-count.png');
    expect(buildChartFilename({ type: 'line', xColumn: 'month', yColumn: 'sales amount', aggregate: 'sum', limit: 10 })).toBe('tablelens-line-month-sales-amount.png');
  });
});

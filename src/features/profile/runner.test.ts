import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ColumnMeta, ColumnProfile, Dataset } from '../../types';
import type { ProfileBaseOverview, QueryEngine } from '../../engine/types';
import { normalizeColumnProfile, useProfileStore } from './profileStore';
import { buildRawTableSql, resetProfile, startProfile } from './useProfileRunner';

function makeDataset(
  id: string,
  columns: Array<[string, string]> = [['a', 'BIGINT'], ['b', 'VARCHAR']],
  rowCount = 100,
): Dataset {
  return {
    id,
    name: id + '.csv',
    rawTable: 'raw_' + id,
    files: [{ name: id + '.csv', size: 100, format: 'csv' }],
    format: 'csv',
    columns: columns.map(([name, type]) => ({ name, type })),
    rowCount,
    sizeBytes: 100,
    merged: false,
    rejectedCount: 0,
    rejectedRows: [],
    warnings: [],
    createdAt: 1,
    sourceKind: 'file',
  };
}

function makeProfile(column: string, type: string, rowCount = 100, overrides: Partial<ColumnProfile> = {}): ColumnProfile {
  return {
    column,
    type,
    kind: type === 'VARCHAR' ? 'categorical' : 'numeric',
    rowCount,
    nonNullCount: rowCount,
    nullCount: 0,
    nullRate: 0,
    distinctCount: Math.min(20, rowCount),
    min: '1',
    max: '99',
    q1: 20,
    median: 50,
    q3: 80,
    quartileLabels: ['20', '50', '80'],
    mean: 50,
    std: 12,
    histogram: [{ label: '1 – 99', count: rowCount, lower: 1, upper: 99 }],
    topValues: [{ value: '1', count: 3 }],
    outlierCount: 0,
    elapsedMs: 1,
    ...overrides,
  };
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function overviewOf(rowCount: number, duplicateRows: number | null = 0, elapsedMs = 3): ProfileBaseOverview {
  return { rowCount, columnCount: 2, duplicateRows, elapsedMs };
}

function fakeEngine(handlers: {
  overview?: (sql: string) => Promise<ProfileBaseOverview>;
  column?: (sql: string, column: ColumnMeta, rowCount: number) => Promise<ColumnProfile>;
}): QueryEngine {
  return {
    profileOverview: vi.fn(handlers.overview ?? (async () => overviewOf(100))),
    profileColumn: vi.fn(handlers.column ?? (async (_sql: string, column: ColumnMeta, rowCount: number) => makeProfile(column.name, column.type, rowCount))),
  } as unknown as QueryEngine;
}

function columnMock(engine: QueryEngine) {
  return engine.profileColumn as unknown as ReturnType<typeof vi.fn>;
}

function overviewMock(engine: QueryEngine) {
  return engine.profileOverview as unknown as ReturnType<typeof vi.fn>;
}

beforeEach(() => {
  resetProfile();
});

describe('buildRawTableSql', () => {
  it('quotes identifiers safely and rejects empty table names', () => {
    expect(buildRawTableSql('ds_abc_raw')).toBe('SELECT * FROM "ds_abc_raw"');
    expect(buildRawTableSql('weird"name')).toBe('SELECT * FROM "weird""name"');
    expect(() => buildRawTableSql('   ')).toThrow();
  });
});

describe('startProfile — raw-table scan lifecycle', () => {
  it('profiles columns sequentially in dataset order and updates the store after each column', async () => {
    const pending = new Map<string, Deferred<ColumnProfile>>();
    const engine = fakeEngine({
      overview: async (sql) => {
        expect(sql).toBe('SELECT * FROM "raw_ds"');
        return overviewOf(100, 4, 7);
      },
      column: (_sql, column, rowCount) => {
        const d = deferred<ColumnProfile>();
        pending.set(column.name, d);
        expect(rowCount).toBe(100);
        return d.promise;
      },
    });
    const dataset = makeDataset('ds');
    const run = startProfile(engine, dataset);

    // Begin state is synchronous so the page can render its skeleton immediately.
    let state = useProfileStore.getState();
    expect(state.status).toBe('loading');
    expect(state.phase).toBe('overview');
    expect(state.datasetId).toBe('ds');
    expect(state.order).toEqual(['a', 'b']);
    expect(state.selectedColumn).toBe('a');
    expect(state.completedColumns).toBe(0);

    await flush();
    state = useProfileStore.getState();
    expect(overviewMock(engine)).toHaveBeenCalledWith('SELECT * FROM "raw_ds"');
    expect(state.overviewReady).toBe(true);
    expect(state.phase).toBe('columns');
    expect(state.rowCount).toBe(100);
    expect(state.duplicateRows).toBe(4);
    expect(columnMock(engine)).toHaveBeenCalledTimes(1);
    expect(columnMock(engine).mock.calls[0][1]).toMatchObject({ name: 'a', type: 'BIGINT' });
    expect(state.profiles.a).toBeUndefined();

    // First column resolves -> immediately visible, second column starts.
    pending.get('a')!.resolve(makeProfile('a', 'BIGINT', 100));
    await flush();
    state = useProfileStore.getState();
    expect(state.profiles.a?.column).toBe('a');
    expect(state.completedColumns).toBe(1);
    expect(state.status).toBe('loading');
    expect(columnMock(engine)).toHaveBeenCalledTimes(2);
    expect(columnMock(engine).mock.calls[1][1]).toMatchObject({ name: 'b', type: 'VARCHAR' });

    pending.get('b')!.resolve(makeProfile('b', 'VARCHAR', 100));
    await run;
    state = useProfileStore.getState();
    expect(state.status).toBe('done');
    expect(state.phase).toBe('done');
    expect(state.completedColumns).toBe(2);
    expect(state.failedColumns).toBe(0);
    expect(state.order).toEqual(['a', 'b']);
    expect(Object.keys(state.profiles)).toEqual(['a', 'b']);
    expect(state.elapsedMs).toBeGreaterThanOrEqual(0);
    expect(state.emptyReason).toBeNull();
  });

  it('uses overview rowCount for per-column calls and keeps duplicateRows = null', async () => {
    const engine = fakeEngine({
      overview: async () => overviewOf(250, null, 12),
      column: async (_sql, column, rowCount) => makeProfile(column.name, column.type, rowCount),
    });
    const dataset = makeDataset('big', [['x', 'DOUBLE']], 100);
    await startProfile(engine, dataset);
    const state = useProfileStore.getState();
    expect(state.rowCount).toBe(250);
    expect(state.duplicateRows).toBeNull();
    expect(columnMock(engine)).toHaveBeenCalledWith('SELECT * FROM "raw_big"', { name: 'x', type: 'DOUBLE' }, 250);
    expect(state.profiles.x.rowCount).toBe(250);
    expect(state.status).toBe('done');
  });
});

describe('startProfile — token isolation & cancellation', () => {
  it('ignores late results from an older run after a new startProfile call', async () => {
    const oldColumn = deferred<ColumnProfile>();
    const engine = fakeEngine({
      overview: async (sql) => {
        if (sql.includes('raw_old')) return overviewOf(100, 10);
        return overviewOf(55, 2);
      },
      column: (sql, column, rowCount) => {
        if (sql.includes('raw_old')) return oldColumn.promise;
        return Promise.resolve(makeProfile(column.name, column.type, rowCount));
      },
    });
    const oldDataset = makeDataset('old', [['a1', 'BIGINT'], ['a2', 'BIGINT']]);
    const newDataset = makeDataset('new', [['b1', 'VARCHAR']], 55);

    const oldRun = startProfile(engine, oldDataset);
    await flush();
    expect(useProfileStore.getState().datasetId).toBe('old');
    expect(columnMock(engine)).toHaveBeenCalledTimes(1);

    const newRun = startProfile(engine, newDataset);
    await newRun;
    let state = useProfileStore.getState();
    expect(state.status).toBe('done');
    expect(state.datasetId).toBe('new');
    expect(state.order).toEqual(['b1']);
    expect(Object.keys(state.profiles)).toEqual(['b1']);
    expect(state.completedColumns).toBe(1);
    expect(state.rowCount).toBe(55);

    // Late result from the superseded run must be discarded completely.
    oldColumn.resolve(makeProfile('a1', 'BIGINT', 100, { nullCount: 100, nullRate: 1 }));
    await oldRun;
    await flush();
    state = useProfileStore.getState();
    expect(state.datasetId).toBe('new');
    expect(state.order).toEqual(['b1']);
    expect(state.profiles.a1).toBeUndefined();
    expect(state.profiles.b1?.column).toBe('b1');
    expect(state.completedColumns).toBe(1);
    expect(state.status).toBe('done');
  });

  it('resetProfile clears state and invalidates in-flight updates', async () => {
    const overview = deferred<ProfileBaseOverview>();
    const engine = fakeEngine({ overview: () => overview.promise });
    const run = startProfile(engine, makeDataset('ds'));
    resetProfile();
    let state = useProfileStore.getState();
    expect(state.status).toBe('idle');
    expect(state.datasetId).toBeNull();
    expect(state.order).toEqual([]);

    overview.resolve(overviewOf(100));
    await run;
    await flush();
    state = useProfileStore.getState();
    expect(state.status).toBe('idle');
    expect(state.datasetId).toBeNull();
    expect(state.profiles).toEqual({});
    expect(columnMock(engine)).not.toHaveBeenCalled();
  });

  it('de-duplicates identical in-flight starts and supports force restart', async () => {
    const firstOverview = deferred<ProfileBaseOverview>();
    const secondOverview = deferred<ProfileBaseOverview>();
    let calls = 0;
    const engine = fakeEngine({
      overview: () => {
        calls += 1;
        return calls === 1 ? firstOverview.promise : secondOverview.promise;
      },
      column: async (_sql, column, rowCount) => makeProfile(column.name, column.type, rowCount),
    });
    const dataset = makeDataset('same', [['a', 'BIGINT']], 100);

    const p1 = startProfile(engine, dataset);
    const p2 = startProfile(engine, dataset);
    expect(p2).toBe(p1);
    await flush();
    expect(overviewMock(engine)).toHaveBeenCalledTimes(1);

    // Force restart supersedes the first scan.
    const p3 = startProfile(engine, dataset, { force: true });
    expect(p3).not.toBe(p1);
    expect(overviewMock(engine)).toHaveBeenCalledTimes(2);
    firstOverview.resolve(overviewOf(999));
    secondOverview.resolve(overviewOf(100, 3));
    await Promise.all([p1, p2, p3]);
    const state = useProfileStore.getState();
    expect(state.status).toBe('done');
    expect(state.rowCount).toBe(100);
    expect(state.duplicateRows).toBe(3);
    expect(state.profiles.a?.rowCount).toBe(100);
    expect(state.completedColumns).toBe(1);
  });
});

describe('startProfile — error handling', () => {
  it('isolates a failing column while other columns complete', async () => {
    const engine = fakeEngine({
      column: async (_sql, column, rowCount) => {
        if (column.name === 'bad') throw new Error('Column stats timed out');
        return makeProfile(column.name, column.type, rowCount);
      },
    });
    const dataset = makeDataset('ds', [['ok1', 'BIGINT'], ['bad', 'VARCHAR'], ['ok2', 'BIGINT']]);
    await startProfile(engine, dataset);
    const state = useProfileStore.getState();
    expect(state.status).toBe('done');
    expect(state.completedColumns).toBe(3);
    expect(state.failedColumns).toBe(1);
    expect(state.profiles.ok1?.error).toBeUndefined();
    expect(state.profiles.ok2?.error).toBeUndefined();
    expect(state.profiles.bad?.error).toContain('Column stats timed out');
    expect(state.profiles.bad?.column).toBe('bad');
    expect(state.profiles.bad?.histogram).toEqual([]);
  });

  it('handles synchronously thrown errors from profileColumn', async () => {
    const engine = fakeEngine({
      column: (_sql, column, rowCount) => {
        if (column.name === 'b') throw new Error('Synchronous failure');
        return Promise.resolve(makeProfile(column.name, column.type, rowCount));
      },
    });
    await startProfile(engine, makeDataset('ds'));
    const state = useProfileStore.getState();
    expect(state.status).toBe('done');
    expect(state.failedColumns).toBe(1);
    expect(state.profiles.b?.error).toContain('Synchronous failure');
  });

  it('enters error state with failed-column details when every column fails', async () => {
    const engine = fakeEngine({
      column: async (_sql, column) => {
        throw new Error('Cannot read ' + column.name);
      },
    });
    const dataset = makeDataset('ds', [['a', 'BIGINT'], ['b', 'VARCHAR']]);
    await expect(startProfile(engine, dataset)).resolves.toBeUndefined();
    const state = useProfileStore.getState();
    expect(state.status).toBe('error');
    expect(state.phase).toBe('error');
    expect(state.failedColumns).toBe(2);
    expect(state.completedColumns).toBe(2);
    expect(state.fatalError).toContain('All 2 columns failed to profile');
    expect(state.profiles.a?.error).toContain('Cannot read a');
    expect(state.profiles.b?.error).toContain('Cannot read b');
  });

  it('reports an overview failure and never calls profileColumn', async () => {
    const engine = fakeEngine({
      overview: async () => {
        throw new Error('engine offline');
      },
    });
    await startProfile(engine, makeDataset('ds'));
    const state = useProfileStore.getState();
    expect(state.status).toBe('error');
    expect(state.fatalError).toContain('Failed to read the data overview');
    expect(state.fatalError).toContain('engine offline');
    expect(columnMock(engine)).not.toHaveBeenCalled();
    expect(state.profiles).toEqual({});
  });

  it('treats a null/empty overview response as an error instead of crashing', async () => {
    const engine = fakeEngine({ overview: async () => null as unknown as ProfileBaseOverview });
    await startProfile(engine, makeDataset('ds'));
    const state = useProfileStore.getState();
    expect(state.status).toBe('error');
    expect(state.fatalError).toContain('Failed to read the data overview');
    expect(columnMock(engine)).not.toHaveBeenCalled();
  });

  it('fails gracefully when the raw table name is missing', async () => {
    const engine = fakeEngine({});
    const dataset = makeDataset('ds');
    dataset.rawTable = '   ';
    await startProfile(engine, dataset);
    const state = useProfileStore.getState();
    expect(state.status).toBe('error');
    expect(state.fatalError).toContain('Failed to build the raw table query');
    expect(overviewMock(engine)).not.toHaveBeenCalled();
  });
});

describe('startProfile — empty datasets', () => {
  it('finishes with emptyReason = no-rows when overview reports 0 rows', async () => {
    const engine = fakeEngine({ overview: async () => overviewOf(0, 0, 1) });
    await startProfile(engine, makeDataset('empty', [['a', 'BIGINT'], ['b', 'VARCHAR']], 0));
    const state = useProfileStore.getState();
    expect(state.status).toBe('done');
    expect(state.emptyReason).toBe('no-rows');
    expect(state.rowCount).toBe(0);
    expect(state.completedColumns).toBe(0);
    expect(columnMock(engine)).not.toHaveBeenCalled();
    expect(state.overviewReady).toBe(true);
  });

  it('finishes with emptyReason = no-columns when the dataset has no columns', async () => {
    const engine = fakeEngine({ overview: async () => overviewOf(5, 0, 1) });
    await startProfile(engine, makeDataset('nocols', [], 5));
    const state = useProfileStore.getState();
    expect(state.status).toBe('done');
    expect(state.emptyReason).toBe('no-columns');
    expect(columnMock(engine)).not.toHaveBeenCalled();
  });
});

describe('normalizeColumnProfile & store helpers', () => {
  const meta: ColumnMeta = { name: 'amount', type: 'DOUBLE' };

  it('repairs missing arrays, rates and scalar types defensively', () => {
    const normalized = normalizeColumnProfile(
      {
        column: 'ignored', kind: 'numeric', rowCount: 10, nullCount: 2, nonNullCount: 8,
        distinctCount: 3, min: 1, max: 9, histogram: undefined, topValues: undefined, elapsedMs: 2,
      } as unknown as ColumnProfile,
      meta,
      100,
    );
    expect(normalized.column).toBe('amount');
    expect(normalized.type).toBe('DOUBLE');
    expect(normalized.rowCount).toBe(10);
    expect(normalized.nullRate).toBe(0.2);
    expect(normalized.min).toBe('1');
    expect(normalized.max).toBe('9');
    expect(normalized.histogram).toEqual([]);
    expect(normalized.topValues).toEqual([]);
    expect(normalized.outlierCount).toBeNull();
    expect(normalized.mean).toBeNull();
    expect(normalized.error).toBeUndefined();
  });

  it('derives kind from type when missing, clamps rates and keeps error messages', () => {
    const normalized = normalizeColumnProfile(
      {
        column: 'x', kind: 'bogus', type: 'VARCHAR', rowCount: 10, nullCount: 20, nonNullCount: 10,
        nullRate: 5, distinctCount: -3, quartileLabels: ['a', 'b', 'c'], error: 'boom', elapsedMs: 0,
        histogram: [{ label: 'ok', count: 2, lower: 1, upper: 2 }, { label: 'bad', count: Number.NaN }] as never,
        topValues: [{ value: 5, count: 2 }] as never,
      } as unknown as ColumnProfile,
      { name: 'name_col', type: 'VARCHAR' },
      10,
    );
    expect(normalized.kind).toBe('categorical');
    expect(normalized.nullCount).toBe(10);
    expect(normalized.nonNullCount).toBe(10);
    expect(normalized.nullRate).toBe(1);
    expect(normalized.distinctCount).toBe(0);
    expect(normalized.quartileLabels).toEqual(['a', 'b', 'c']);
    expect(normalized.error).toBe('boom');
    expect(normalized.histogram).toEqual([{ label: 'ok', count: 2, lower: 1, upper: 2 }, { label: 'bad', count: 0 }]);
    expect(normalized.topValues).toEqual([{ value: '5', count: 2 }]);
  });

  it('selectColumn only accepts known columns and clearRun restores the initial state', () => {
    const store = useProfileStore.getState();
    store.beginRun(makeDataset('ds'));
    store.selectColumn('b');
    expect(useProfileStore.getState().selectedColumn).toBe('b');
    store.selectColumn('missing');
    expect(useProfileStore.getState().selectedColumn).toBe('b');
    store.clearRun();
    const state = useProfileStore.getState();
    expect(state.status).toBe('idle');
    expect(state.selectedColumn).toBeNull();
    expect(state.order).toEqual([]);
  });
});

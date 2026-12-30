// Independent state for the data profiling page.
// The main app store owns the dataset; this store owns the scan lifecycle and progressive column results.
import { create } from 'zustand';
import type { ColumnMeta, ColumnProfile, ColumnValue, Dataset, HistogramBin, ProfileKind } from '../../types';
import { kindFromType } from './format';

export type ProfileStatus = 'idle' | 'loading' | 'done' | 'error';
export type ProfilePhase = 'idle' | 'overview' | 'columns' | 'done' | 'error';
export type ProfileEmptyReason = 'no-rows' | 'no-columns' | null;

const PROFILE_KINDS: ProfileKind[] = ['numeric', 'temporal', 'categorical', 'boolean', 'other'];

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now();
}

function finiteNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function finiteOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function normalizeHistogram(input: unknown): HistogramBin[] {
  if (!Array.isArray(input)) return [];
  const result: HistogramBin[] = [];
  for (const raw of input) {
    if (!raw || typeof raw !== 'object') continue;
    const bin = raw as Partial<HistogramBin>;
    const count = Math.max(0, Math.round(finiteNumber(bin.count, 0)));
    const label = bin.label == null ? '' : String(bin.label);
    const lower = finiteOrNull(bin.lower);
    const upper = finiteOrNull(bin.upper);
    result.push({
      label,
      count,
      ...(lower != null ? { lower } : {}),
      ...(upper != null ? { upper } : {}),
    });
  }
  return result;
}

function normalizeTopValues(input: unknown): ColumnValue[] {
  if (!Array.isArray(input)) return [];
  const result: ColumnValue[] = [];
  for (const raw of input) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Partial<ColumnValue>;
    result.push({
      value: item.value == null ? '' : String(item.value),
      count: Math.max(0, Math.round(finiteNumber(item.count, 0))),
    });
  }
  return result;
}

/**
 * Defensive normalisation of engine output so a slightly malformed column result can never crash the UI.
 * The engine is still expected to supply all fields; missing arrays become empty and rates are recomputed.
 */
export function normalizeColumnProfile(
  raw: ColumnProfile | null | undefined,
  meta: ColumnMeta,
  fallbackRowCount: number,
): ColumnProfile {
  const source = (raw && typeof raw === 'object' ? raw : {}) as Partial<ColumnProfile>;
  const rowCount = Math.max(0, Math.round(finiteNumber(source.rowCount, fallbackRowCount)));
  const nullCount = Math.min(rowCount, Math.max(0, Math.round(finiteNumber(source.nullCount, 0))));
  const nonNullCount = Math.min(rowCount, Math.max(0, Math.round(finiteNumber(source.nonNullCount, rowCount - nullCount))));
  const nullRate = clamp01(finiteNumber(source.nullRate, rowCount > 0 ? nullCount / rowCount : 0));
  const kind: ProfileKind = source.kind && PROFILE_KINDS.includes(source.kind) ? source.kind : kindFromType(source.type ?? meta.type);
  const rawLabels = source.quartileLabels;
  const quartileLabels: [string, string, string] | undefined = Array.isArray(rawLabels) && rawLabels.length >= 3
    ? [String(rawLabels[0]), String(rawLabels[1]), String(rawLabels[2])]
    : undefined;

  return {
    column: meta.name,
    type: source.type == null || source.type === '' ? meta.type : String(source.type),
    kind,
    rowCount,
    nonNullCount,
    nullCount,
    nullRate,
    distinctCount: Math.max(0, Math.round(finiteNumber(source.distinctCount, 0))),
    min: source.min == null ? null : String(source.min),
    max: source.max == null ? null : String(source.max),
    q1: finiteOrNull(source.q1),
    median: finiteOrNull(source.median),
    q3: finiteOrNull(source.q3),
    ...(quartileLabels ? { quartileLabels } : {}),
    mean: finiteOrNull(source.mean),
    std: finiteOrNull(source.std),
    histogram: normalizeHistogram(source.histogram),
    topValues: normalizeTopValues(source.topValues),
    outlierCount: finiteOrNull(source.outlierCount),
    elapsedMs: Math.max(0, finiteNumber(source.elapsedMs, 0)),
    ...(source.error ? { error: String(source.error) } : {}),
  };
}

export interface ProfileStoreData {
  status: ProfileStatus;
  phase: ProfilePhase;
  datasetId: string | null;
  datasetName: string | null;
  rawTable: string | null;
  rowCount: number;
  /** Dataset column count (from dataset.columns at scan start). */
  totalColumns: number;
  /** Columns processed so far (successful + failed). */
  completedColumns: number;
  failedColumns: number;
  overviewReady: boolean;
  duplicateRows: number | null;
  overviewElapsedMs: number;
  profiles: Record<string, ColumnProfile>;
  order: string[];
  selectedColumn: string | null;
  fatalError: string | null;
  emptyReason: ProfileEmptyReason;
  startedAt: number;
  elapsedMs: number;
}

export interface ProfileStoreActions {
  beginRun: (dataset: Dataset) => void;
  applyOverview: (overview: { rowCount: number; duplicateRows: number | null; elapsedMs?: number }) => void;
  applyColumnProfile: (profile: ColumnProfile, meta: ColumnMeta) => void;
  completeRun: (options?: { emptyReason?: ProfileEmptyReason }) => void;
  failRun: (message: string) => void;
  selectColumn: (column: string | null) => void;
  clearRun: () => void;
}

export type ProfileStore = ProfileStoreData & ProfileStoreActions;

export function createInitialProfileData(): ProfileStoreData {
  return {
    status: 'idle',
    phase: 'idle',
    datasetId: null,
    datasetName: null,
    rawTable: null,
    rowCount: 0,
    totalColumns: 0,
    completedColumns: 0,
    failedColumns: 0,
    overviewReady: false,
    duplicateRows: null,
    overviewElapsedMs: 0,
    profiles: {},
    order: [],
    selectedColumn: null,
    fatalError: null,
    emptyReason: null,
    startedAt: 0,
    elapsedMs: 0,
  };
}

export const useProfileStore = create<ProfileStore>()((set) => ({
  ...createInitialProfileData(),

  beginRun: (dataset) => {
    const columns = Array.isArray(dataset.columns) ? dataset.columns : [];
    const order = columns.map((c) => c.name);
    set({
      ...createInitialProfileData(),
      status: 'loading',
      phase: 'overview',
      datasetId: dataset.id ?? null,
      datasetName: dataset.name ?? null,
      rawTable: dataset.rawTable ?? null,
      rowCount: Math.max(0, Math.round(finiteNumber(dataset.rowCount, 0))),
      totalColumns: order.length,
      order,
      selectedColumn: order[0] ?? null,
      startedAt: nowMs(),
    });
  },

  applyOverview: (overview) => set((state) => {
    if (state.status !== 'loading') return state;
    const fallbackRows = state.rowCount;
    const rowCount = Math.max(0, Math.round(finiteNumber(overview?.rowCount, fallbackRows)));
    const rawDup = overview?.duplicateRows;
    const duplicateRows = rawDup != null && Number.isFinite(rawDup) ? Math.max(0, Math.round(rawDup)) : null;
    return {
      ...state,
      overviewReady: true,
      phase: 'columns',
      rowCount,
      duplicateRows,
      overviewElapsedMs: Math.max(0, finiteNumber(overview?.elapsedMs, 0)),
    };
  }),

  applyColumnProfile: (profile, meta) => set((state) => {
    if (state.status !== 'loading') return state;
    if (!meta || !state.order.includes(meta.name)) return state;
    const normalized = normalizeColumnProfile(profile, meta, state.rowCount);
    const previous = state.profiles[meta.name];
    const isNew = !previous;
    const wasFailed = Boolean(previous?.error);
    const nowFailed = Boolean(normalized.error);
    return {
      ...state,
      profiles: { ...state.profiles, [meta.name]: normalized },
      completedColumns: isNew ? state.completedColumns + 1 : state.completedColumns,
      failedColumns: isNew
        ? state.failedColumns + (nowFailed ? 1 : 0)
        : state.failedColumns - (wasFailed ? 1 : 0) + (nowFailed ? 1 : 0),
    };
  }),

  completeRun: (options) => set((state) => {
    if (state.status !== 'loading') return state;
    const elapsedMs = Math.max(0, Math.round(nowMs() - state.startedAt));
    const emptyReason: ProfileEmptyReason = options?.emptyReason ?? (state.totalColumns === 0 ? 'no-columns' : null);
    if (emptyReason) {
      return { ...state, status: 'done', phase: 'done', emptyReason, elapsedMs, overviewReady: true };
    }
    if (state.totalColumns > 0 && state.completedColumns >= state.totalColumns && state.failedColumns === state.totalColumns) {
      return {
        ...state,
        status: 'error',
        phase: 'error',
        elapsedMs,
        fatalError: `All ${state.totalColumns} columns failed to profile — the data source or query engine may be unhealthy. Try again.`,
      };
    }
    return { ...state, status: 'done', phase: 'done', emptyReason: null, elapsedMs };
  }),

  failRun: (message) => set((state) => ({
    ...state,
    status: 'error',
    phase: 'error',
    fatalError: message && message.trim() ? message.trim() : 'Profiling did not finish. Try again in a moment.',
    elapsedMs: state.startedAt > 0 ? Math.max(0, Math.round(nowMs() - state.startedAt)) : 0,
  })),

  selectColumn: (column) => set((state) => {
    if (column == null) return state.selectedColumn == null ? state : { ...state, selectedColumn: null };
    if (!state.order.includes(column)) return state;
    return state.selectedColumn === column ? state : { ...state, selectedColumn: column };
  }),

  clearRun: () => set(createInitialProfileData()),
}));

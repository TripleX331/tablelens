// Profile scan orchestration: token-guarded sequential column profiling with progressive store updates.
// Contract:
//   startProfile(engine, dataset): resets the scan and profiles the RAW imported table in dataset.columns order.
//   resetProfile(): invalidates any in-flight scan and clears the profile store.
// A newer startProfile / resetProfile invalidates older runs: their late results are ignored and never touch the store.
// Calls for the exact same dataset while a scan is already in flight are de-duplicated (React StrictMode, parent + page
// fallback effects); callers can pass { force: true } to force a restart. The refresh button does not need it because it
// is disabled while loading and only fires once the previous run has settled.
import { useEffect } from 'react';
import type { ColumnMeta, ColumnProfile, Dataset } from '../../types';
import type { ProfileBaseOverview, QueryEngine } from '../../engine/types';
import { kindFromType } from './format';
import { useProfileStore } from './profileStore';

let token = 0;
let activeRun: { token: number; engine: QueryEngine; signature: string; promise: Promise<void> } | null = null;

export interface StartProfileOptions {
  force?: boolean;
}

function finiteNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now();
}

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === 'string') return error;
  try {
    const text = JSON.stringify(error);
    if (text && text !== '{}') return text;
  } catch {
    // ignore
  }
  return String(error ?? 'Unknown error');
}

/** Safely quote the raw table identifier. Profiling always reads the original imported table, not the cleaned view. */
export function buildRawTableSql(rawTable: string): string {
  const name = String(rawTable ?? '').trim();
  if (!name) throw new Error('Dataset is missing its raw table name');
  return 'SELECT * FROM "' + name.replace(/"/g, '""') + '"';
}

export function createErrorProfile(column: ColumnMeta, rowCount: number, message: string, elapsedMs = 0): ColumnProfile {
  return {
    column: column.name,
    type: column.type,
    kind: kindFromType(column.type),
    rowCount: Math.max(0, Math.round(rowCount)),
    nonNullCount: 0,
    nullCount: 0,
    nullRate: 0,
    distinctCount: 0,
    min: null,
    max: null,
    histogram: [],
    topValues: [],
    outlierCount: null,
    elapsedMs: Math.max(0, elapsedMs),
    error: message || 'Unknown error',
  };
}

function datasetSignature(dataset: Dataset): string {
  const columns = Array.isArray(dataset.columns) ? dataset.columns : [];
  return [
    dataset.id ?? '',
    dataset.rawTable ?? '',
    String(dataset.rowCount ?? ''),
    columns.map((c) => c.name + ':' + c.type).join('\u0001'),
  ].join('\u0000');
}

/**
 * Start (or restart) a profile scan of the raw imported table.
 * Safe to call repeatedly and from React effects: older runs are token-invalidated and ignored.
 */
export function startProfile(engine: QueryEngine, dataset: Dataset, options: StartProfileOptions = {}): Promise<void> {
  if (!engine || !dataset) return Promise.resolve();
  const signature = datasetSignature(dataset);
  const current = useProfileStore.getState();
  if (!options.force && activeRun && activeRun.engine === engine && activeRun.signature === signature && current.status === 'loading') {
    return activeRun.promise;
  }

  const runToken = ++token;
  useProfileStore.getState().beginRun(dataset);
  const promise = executeRun(runToken, engine, dataset).finally(() => {
    if (activeRun && activeRun.token === runToken) activeRun = null;
  });
  activeRun = { token: runToken, engine, signature, promise };
  return promise;
}

/** Invalidate any in-flight scan and clear all profile state. */
export function resetProfile(): void {
  token += 1;
  activeRun = null;
  useProfileStore.getState().clearRun();
}

async function executeRun(runToken: number, engine: QueryEngine, dataset: Dataset): Promise<void> {
  const isStale = () => runToken !== token;
  const read = () => useProfileStore.getState();
  const columns = Array.isArray(dataset.columns) ? dataset.columns : [];

  let sql = '';
  try {
    sql = buildRawTableSql(dataset.rawTable);
  } catch (error) {
    if (isStale()) return;
    read().failRun('Failed to build the raw table query: ' + errorMessage(error));
    return;
  }

  // 1) Overview: row count + duplicate rows (may be skipped by the engine for huge tables -> null).
  let overview: ProfileBaseOverview;
  try {
    overview = await engine.profileOverview(sql);
  } catch (error) {
    if (isStale()) return;
    read().failRun('Failed to read the data overview: ' + errorMessage(error));
    return;
  }
  if (isStale()) return;
  if (!overview || typeof overview !== 'object') {
    read().failRun('Failed to read the data overview: the engine returned an empty result.');
    return;
  }
  const rowCount = Math.max(0, Math.round(finiteNumber(overview.rowCount, finiteNumber(dataset.rowCount, 0))));
  const duplicateRows = overview.duplicateRows == null || !Number.isFinite(overview.duplicateRows)
    ? null
    : Math.max(0, Math.round(overview.duplicateRows));
  read().applyOverview({ rowCount, duplicateRows, elapsedMs: finiteNumber(overview.elapsedMs, 0) });
  if (isStale()) return;

  // Empty table / no columns: finish early with a friendly empty state; no per-column queries needed.
  if (columns.length === 0) {
    read().completeRun({ emptyReason: 'no-columns' });
    return;
  }
  if (rowCount === 0) {
    read().completeRun({ emptyReason: 'no-rows' });
    return;
  }

  // 2) Columns: strictly sequential, in dataset.columns order. Each finished column is pushed immediately.
  for (const column of columns) {
    if (isStale()) return;
    const startedAt = nowMs();
    let profile: ColumnProfile;
    try {
      const raw = await engine.profileColumn(sql, column, rowCount);
      if (!raw || typeof raw !== 'object') throw new Error('The engine returned no profile result for this column');
      profile = { ...raw, elapsedMs: Math.max(0, finiteNumber(raw.elapsedMs, nowMs() - startedAt)) };
    } catch (error) {
      if (isStale()) return;
      profile = createErrorProfile(column, rowCount, errorMessage(error), Math.max(0, nowMs() - startedAt));
    }
    if (isStale()) return;
    read().applyColumnProfile(profile, column);
  }

  if (isStale()) return;
  read().completeRun();
}

/**
 * Fallback auto-start used by ProfilePage when the app shell has not already started the scan:
 * starts when idle, or when the store still belongs to a different dataset. It never auto-retries an
 * errored scan for the current dataset (the retry button handles that) and never interrupts an active scan.
 */
export function useProfileAutoStart(engine: QueryEngine | undefined, dataset: Dataset | null): void {
  const status = useProfileStore((s) => s.status);
  const datasetId = useProfileStore((s) => s.datasetId);

  useEffect(() => {
    if (!engine || !dataset) return;
    const shouldStart = status === 'idle' || (datasetId !== dataset.id && status !== 'loading');
    if (shouldStart) void startProfile(engine, dataset);
  }, [engine, dataset, status, datasetId]);
}

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import {
  ArrowRight, Check, Clock3, Database, Info, RefreshCw, RotateCcw, ScanLine,
  ShieldCheck, Table2, TriangleAlert,
} from 'lucide-react';
import type { ColumnProfile, Dataset, ProfileIssue } from '../../types';
import type { QueryEngine } from '../../engine/types';
import { useAppStore } from '../../store/useAppStore';
import { AllColumnsTable } from './AllColumnsTable';
import { ColumnDetail } from './ColumnDetail';
import { ColumnList, type ColumnFilter } from './ColumnList';
import { ProfileHero } from './ProfileHero';
import { assessProfiles } from './scoring';
import {
  useProfileStore, type ProfileEmptyReason, type ProfileStatus,
} from './profileStore';
import { startProfile, useProfileAutoStart } from './useProfileRunner';
import {
  escapeAttrValue, formatCount, formatDuration, formatInt, formatLabel,
} from './format';
import './profile.css';

export interface ProfilePageProps {
  engine?: QueryEngine;
}

// ── Progress strip ────────────────────────────────────────────────────────────

interface ProgressStripProps {
  status: ProfileStatus;
  preparing?: boolean;
  overviewReady: boolean;
  totalColumns: number;
  completedColumns: number;
  failedColumns: number;
  elapsedMs: number;
  emptyReason: ProfileEmptyReason;
  fatalError: string | null;
}

function ProgressStrip({
  status, preparing = false, overviewReady, totalColumns, completedColumns,
  failedColumns, elapsedMs, emptyReason, fatalError,
}: ProgressStripProps) {
  const isLoading = preparing || status === 'loading';
  const isError = !preparing && status === 'error';
  const indeterminate = isLoading && !overviewReady;
  const pct = preparing || isError
    ? 100
    : status === 'done'
      ? 100
      : !overviewReady
        ? 8
        : totalColumns > 0
          ? Math.min(99, Math.max(8, Math.round((completedColumns / totalColumns) * 100)))
          : 100;

  let title: string;
  let sub: string;
  if (preparing) {
    title = 'Preparing the profile…';
    sub = 'The raw imported table will be read next';
  } else if (status === 'loading') {
    if (!overviewReady) {
      title = 'Reading the data overview…';
      sub = 'Counting rows and duplicate rows, then profiling columns one by one in raw column order';
    } else {
      title = `Profiling column distributions… ${completedColumns} of ${totalColumns} columns done`;
      sub = 'Computing missing values, unique values, quartiles, outliers, and histograms per column — each column updates as soon as it finishes';
    }
  } else if (status === 'done') {
    if (emptyReason === 'no-rows') {
      title = 'Profile complete · raw table is empty';
      sub = `0 rows · ${formatInt(totalColumns)} cols · skipped per-column stats`;
    } else if (emptyReason === 'no-columns') {
      title = 'Profile complete · no columns to profile';
      sub = 'No columns were parsed from the raw table';
    } else {
      title = `Profile complete · ${totalColumns} columns scanned`;
      sub = failedColumns > 0
        ? `Based on raw imported data · ${failedColumns} incomplete — re-run profile to retry`
        : 'Based on raw imported data · all columns profiled';
    }
  } else if (status === 'error') {
    title = 'Profile interrupted';
    sub = fatalError || 'Click Re-run profile to try again';
  } else {
    title = 'Waiting to start profiling…';
    sub = 'Scanning of the raw imported data starts automatically once the engine is ready';
  }

  return (
    <section
      className={`profile-progress card ${isLoading ? 'is-loading' : ''} ${isError ? 'is-error' : ''} ${status === 'done' ? 'is-done' : ''}`}
      data-testid="profile-progress"
      data-state={preparing ? 'loading' : status}
      aria-live="polite"
    >
      <div className={`profile-progress-main`} data-testid={isLoading ? 'profile-loading' : undefined}>
        <span className={`profile-progress-icon ${isError ? 'is-error' : isLoading ? 'is-loading' : status === 'done' ? 'is-done' : 'is-idle'}`} aria-hidden="true">
          {isLoading ? (
            <span className="spinner" />
          ) : isError ? (
            <TriangleAlert size={15} />
          ) : status === 'done' ? (
            <Check size={15} />
          ) : (
            <Clock3 size={15} />
          )}
        </span>
        <div className="profile-progress-titles">
          <strong>{title}</strong>
          <span>{sub}</span>
        </div>
        {isLoading ? (
          <span className="profile-progress-counter mono" aria-hidden="true">
            {preparing ? 'PREPARE' : overviewReady ? `${completedColumns} / ${totalColumns}` : 'OVERVIEW'}
          </span>
        ) : status === 'done' ? (
          <span className="profile-progress-elapsed">
            <Clock3 size={13} aria-hidden="true" /> Took {formatDuration(elapsedMs)}
          </span>
        ) : null}
      </div>
      <div
        className={`profile-progress-track ${indeterminate ? 'is-indeterminate' : ''}`}
        role="progressbar"
        aria-label="Profile progress"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct}
      >
        <span
          className="profile-progress-fill"
          style={indeterminate ? undefined : { width: `${pct}%` }}
        />
      </div>
    </section>
  );
}

// ── Auxiliary state cards ─────────────────────────────────────────────────────

function PreparingCard() {
  return (
    <section className="card profile-state-card" aria-live="polite">
      <span className="profile-state-icon is-loading" aria-hidden="true"><span className="spinner" /></span>
      <div className="profile-state-body">
        <h2>Preparing to profile the raw imported data…</h2>
        <p>Reading the data overview now, then scanning column by column in order; each column updates as soon as it finishes.</p>
      </div>
    </section>
  );
}

function IdleCard({ hasEngine }: { hasEngine: boolean }) {
  return (
    <section className="card profile-state-card" data-testid="profile-idle" aria-live="polite">
      <span className={`profile-state-icon ${hasEngine ? 'is-loading' : 'is-waiting'}`} aria-hidden="true">
        {hasEngine ? <span className="spinner" /> : <Clock3 size={22} />}
      </span>
      <div className="profile-state-body">
        <h2>{hasEngine ? 'Preparing to profile…' : 'Waiting for the query engine…'}</h2>
        <p>{hasEngine ? 'The raw imported data will be scanned automatically — no action needed.' : 'Once the local DuckDB engine is ready, profiling of the raw imported data starts automatically — no action needed.'}</p>
      </div>
    </section>
  );
}

interface ErrorCardProps {
  fatalError: string | null;
  failedProfiles: ColumnProfile[];
  totalColumns: number;
  engineReady: boolean;
  onRetry: () => void;
  onGoClean: () => void;
}

function ErrorCard({ fatalError, failedProfiles, totalColumns, engineReady, onRetry, onGoClean }: ErrorCardProps) {
  const allFailed = failedProfiles.length > 0;
  return (
    <section className="card profile-error-card" data-testid="profile-error" role="alert">
      <span className="profile-error-visual" aria-hidden="true">
        <span className="profile-error-ring" />
        <TriangleAlert size={26} />
      </span>
      <div className="profile-error-body">
        <span className="profile-error-eyebrow">SCAN INTERRUPTED</span>
        <h2>{allFailed ? `All ${totalColumns} columns failed to profile` : 'Profiling could not be completed'}</h2>
        <p className="profile-error-desc">{fatalError || 'Something went wrong while reading the data. Try again.'}</p>
        {allFailed ? (
          <ul className="profile-error-list">
            {failedProfiles.slice(0, 6).map((profile) => (
              <li key={profile.column}>
                <code className="mono">{profile.column}</code>
                <span>{profile.error}</span>
              </li>
            ))}
            {failedProfiles.length > 6 ? (
              <li className="profile-error-more">{failedProfiles.length - 6} more {failedProfiles.length - 6 === 1 ? 'column' : 'columns'} failed as well…</li>
            ) : null}
          </ul>
        ) : null}
        <p className="profile-error-note">
          Your data is untouched. Re-run profile to try again; if it keeps failing, check the source file and import settings, or import the data again.
        </p>
        <div className="profile-error-actions">
          <button type="button" className="btn btn-primary" onClick={onRetry} disabled={!engineReady} data-testid="profile-retry">
            <RotateCcw size={15} aria-hidden="true" /> Re-run profile
          </button>
          <button type="button" className="btn btn-outline" onClick={onGoClean}>
            <ArrowRight size={15} aria-hidden="true" /> Go to Clean first
          </button>
        </div>
      </div>
    </section>
  );
}

interface EmptyCardProps {
  variant: 'missing-dataset' | 'no-rows' | 'no-columns';
  dataset: Dataset | null;
  engineReady: boolean;
  onRefresh: () => void;
  onGoClean: () => void;
  onImport: () => void;
}

function EmptyCard({ variant, dataset, engineReady, onRefresh, onGoClean, onImport }: EmptyCardProps) {
  const noRows = variant === 'no-rows';
  const noColumns = variant === 'no-columns';
  const missingDataset = variant === 'missing-dataset';
  const title = missingDataset
    ? 'No dataset loaded yet.'
    : noRows
      ? 'This is an empty table with 0 rows.'
      : 'No columns were parsed from the raw table.';
  const desc = missingDataset
    ? 'Import a CSV, Parquet, JSONL, or Excel file first. Profiling of the raw imported table starts automatically once the data is ready.'
    : noRows
      ? `The raw imported table has ${formatInt(dataset?.columns.length ?? 0)} columns and 0 rows, so there are no missing values, distributions, or outliers to compute. Check the import settings (header, delimiter, sheet) and import again.`
      : 'The raw imported table has no column structure to profile. Check the file format and header-row setting, or import the raw data again.';
  return (
    <section className="card profile-empty-card" data-testid="profile-empty">
      <span className="profile-empty-visual" aria-hidden="true">
        <span className="profile-empty-orbit" />
        <span className="profile-empty-icon"><Table2 size={28} strokeWidth={1.6} /></span>
      </span>
      <div className="profile-empty-body">
        <span className="profile-empty-eyebrow">{missingDataset ? 'NO DATASET' : 'EMPTY TABLE'}</span>
        <h2>{title}</h2>
        <p>{desc}</p>
        <div className="profile-empty-actions">
          {missingDataset ? (
            <button type="button" className="btn btn-primary" onClick={onImport} data-testid="profile-import">
              <Database size={15} aria-hidden="true" /> Import data
            </button>
          ) : (
            <button type="button" className="btn btn-primary" onClick={onRefresh} disabled={!engineReady}>
              <RotateCcw size={15} aria-hidden="true" /> Re-run profile
            </button>
          )}
          <button type="button" className="btn btn-outline" onClick={onGoClean} disabled={!dataset}>
            <ArrowRight size={15} aria-hidden="true" /> Go to Clean
          </button>
        </div>
        <p className="profile-empty-hint">
          <Info size={13} aria-hidden="true" />
          {missingDataset
            ? 'Profiling only reads the raw imported table and never changes your data.'
            : 'Profiling only reads the raw imported table. If you just changed import options, go back to the start and import again.'}
        </p>
      </div>
    </section>
  );
}

// ── Page ─────────────────────────────────────────────────────────────────────

export function ProfilePage({ engine }: ProfilePageProps) {
  const dataset = useAppStore((state) => state.dataset);
  const setActiveSection = useAppStore((state) => state.setActiveSection);
  const openImport = useAppStore((state) => state.openImport);
  const profile = useProfileStore();
  const selectColumn = useProfileStore((state) => state.selectColumn);

  // Fallback trigger when the app shell has not started the scan (idle / dataset changed while the page is open).
  useProfileAutoStart(engine, dataset);

  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<ColumnFilter>('all');
  const [pulseColumn, setPulseColumn] = useState<string | null>(null);
  const [focusNonce, setFocusNonce] = useState(0);
  const listBodyRef = useRef<HTMLDivElement | null>(null);
  const detailRef = useRef<HTMLElement | null>(null);
  const pulseTimer = useRef<number | null>(null);

  const datasetColumns = useMemo(() => dataset?.columns ?? [], [dataset]);
  const matches = Boolean(dataset && profile.datasetId === dataset.id);
  const isLoadingCurrent = Boolean(matches && profile.status === 'loading');

  // Reset list filters when the dataset changes; stale results are never shown for a different dataset.
  useEffect(() => {
    setQuery('');
    setFilter('all');
    setPulseColumn(null);
  }, [dataset?.id]);

  useEffect(() => () => {
    if (pulseTimer.current != null) window.clearTimeout(pulseTimer.current);
  }, []);

  // Scroll the selected row + detail into view and briefly highlight when locating from an issue / table row.
  useEffect(() => {
    if (!pulseColumn) return;
    const column = pulseColumn;
    let raf = 0;
    const scrollTimer = window.setTimeout(() => {
      raf = window.requestAnimationFrame(() => {
        const selector = `[data-column="${escapeAttrValue(column)}"]`;
        const row = listBodyRef.current?.querySelector<HTMLElement>(selector);
        row?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        detailRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      });
    }, 40);
    if (pulseTimer.current != null) window.clearTimeout(pulseTimer.current);
    pulseTimer.current = window.setTimeout(() => setPulseColumn(null), 1900);
    return () => {
      window.clearTimeout(scrollTimer);
      if (raf) window.cancelAnimationFrame(raf);
    };
  }, [focusNonce, pulseColumn]);

  const completedProfiles = useMemo(() => {
    const list: ColumnProfile[] = [];
    for (const name of profile.order) {
      const item = profile.profiles[name];
      if (item) list.push(item);
    }
    return list;
  }, [profile.order, profile.profiles]);

  const effectiveRowCount = profile.overviewReady ? profile.rowCount : (dataset?.rowCount ?? 0);

  const assessment = useMemo(() => assessProfiles({
    profiles: completedProfiles,
    rowCount: effectiveRowCount,
    duplicateRows: profile.overviewReady ? profile.duplicateRows : null,
    totalColumns: profile.totalColumns || datasetColumns.length,
  }), [completedProfiles, effectiveRowCount, profile.overviewReady, profile.duplicateRows, profile.totalColumns, datasetColumns.length]);

  const selectedName = profile.selectedColumn && profile.order.includes(profile.selectedColumn)
    ? profile.selectedColumn
    : (profile.order[0] ?? null);
  const selectedIndex = selectedName ? profile.order.indexOf(selectedName) : -1;
  const selectedMeta = selectedName ? (datasetColumns.find((column) => column.name === selectedName) ?? null) : null;
  const selectedProfile = selectedName ? profile.profiles[selectedName] : undefined;
  const failedProfiles = profile.order
    .map((name) => profile.profiles[name])
    .filter((item): item is ColumnProfile => Boolean(item && item.error));

  const refreshDisabled = !engine || !dataset || isLoadingCurrent;
  const refreshSpinning = isLoadingCurrent;
  const goCleanDisabled = !dataset;
  const displayRows = matches && profile.overviewReady ? profile.rowCount : (dataset?.rowCount ?? 0);

  const handleRefresh = useCallback(() => {
    if (!engine || !dataset) return;
    void startProfile(engine, dataset);
  }, [engine, dataset]);

  const handleGoClean = useCallback(() => {
    setActiveSection('clean');
  }, [setActiveSection]);

  const handleImport = useCallback(() => {
    openImport();
  }, [openImport]);

  const focusColumn = useCallback((column: string, resetFilters = true) => {
    if (!column) return;
    selectColumn(column);
    if (resetFilters) {
      setQuery('');
      setFilter('all');
    }
    setPulseColumn(column);
    setFocusNonce((nonce) => nonce + 1);
  }, [selectColumn]);

  const handleIssueClick = useCallback((issue: ProfileIssue) => {
    if (issue.column) focusColumn(issue.column);
  }, [focusColumn]);

  const handleListSelect = useCallback((column: string) => {
    selectColumn(column);
  }, [selectColumn]);

  const handleTableSelect = useCallback((column: string) => {
    focusColumn(column, false);
  }, [focusColumn]);

  const handleNavigate = useCallback((delta: -1 | 1) => {
    if (selectedIndex < 0) return;
    const next = profile.order[selectedIndex + delta];
    if (next) selectColumn(next);
  }, [profile.order, selectColumn, selectedIndex]);

  let content: ReactNode;

  if (!dataset) {
    content = (
      <EmptyCard
        variant="missing-dataset"
        dataset={null}
        engineReady={Boolean(engine)}
        onRefresh={handleRefresh}
        onGoClean={handleGoClean}
        onImport={handleImport}
      />
    );
  } else if (!matches) {
    content = (
      <>
        <ProgressStrip
          status="loading"
          preparing
          overviewReady={false}
          totalColumns={dataset.columns.length}
          completedColumns={0}
          failedColumns={0}
          elapsedMs={0}
          emptyReason={null}
          fatalError={null}
        />
        <PreparingCard />
      </>
    );
  } else if (profile.status === 'idle') {
    content = (
      <>
        <ProgressStrip
          status="idle"
          overviewReady={false}
          totalColumns={dataset.columns.length}
          completedColumns={0}
          failedColumns={0}
          elapsedMs={0}
          emptyReason={null}
          fatalError={null}
        />
        <IdleCard hasEngine={Boolean(engine)} />
      </>
    );
  } else if (profile.status === 'error') {
    content = (
      <>
        <ProgressStrip
          status="error"
          overviewReady={profile.overviewReady}
          totalColumns={profile.totalColumns}
          completedColumns={profile.completedColumns}
          failedColumns={profile.failedColumns}
          elapsedMs={profile.elapsedMs}
          emptyReason={profile.emptyReason}
          fatalError={profile.fatalError}
        />
        <ErrorCard
          fatalError={profile.fatalError}
          failedProfiles={failedProfiles}
          totalColumns={profile.totalColumns}
          engineReady={Boolean(engine)}
          onRetry={handleRefresh}
          onGoClean={handleGoClean}
        />
      </>
    );
  } else if (profile.status === 'done' && profile.emptyReason) {
    content = (
      <>
        <ProgressStrip
          status="done"
          overviewReady={profile.overviewReady}
          totalColumns={profile.totalColumns}
          completedColumns={profile.completedColumns}
          failedColumns={profile.failedColumns}
          elapsedMs={profile.elapsedMs}
          emptyReason={profile.emptyReason}
          fatalError={null}
        />
        <EmptyCard
          variant={profile.emptyReason === 'no-rows' ? 'no-rows' : 'no-columns'}
          dataset={dataset}
          engineReady={Boolean(engine)}
          onRefresh={handleRefresh}
          onGoClean={handleGoClean}
          onImport={handleImport}
        />
      </>
    );
  } else {
    content = (
      <>
        <ProgressStrip
          status={profile.status}
          overviewReady={profile.overviewReady}
          totalColumns={profile.totalColumns}
          completedColumns={profile.completedColumns}
          failedColumns={profile.failedColumns}
          elapsedMs={profile.elapsedMs}
          emptyReason={profile.emptyReason}
          fatalError={profile.fatalError}
        />
        <ProfileHero
          assessment={assessment}
          isLoading={isLoadingCurrent}
          overviewReady={profile.overviewReady}
          rowCount={effectiveRowCount}
          totalColumns={profile.totalColumns}
          elapsedMs={profile.elapsedMs}
          onIssueClick={handleIssueClick}
        />
        <div className="profile-main">
          <ColumnList
            columns={dataset.columns}
            order={profile.order}
            profiles={profile.profiles}
            selectedColumn={selectedName}
            rowCount={effectiveRowCount}
            loading={isLoadingCurrent}
            search={query}
            onSearchChange={setQuery}
            filter={filter}
            onFilterChange={setFilter}
            onSelect={handleListSelect}
            bodyRef={listBodyRef}
            pulseColumn={pulseColumn}
            totalColumns={profile.totalColumns}
            completedColumns={profile.completedColumns}
            failedColumns={profile.failedColumns}
          />
          <ColumnDetail
            meta={selectedMeta}
            profile={selectedProfile}
            index={selectedIndex >= 0 ? selectedIndex : 0}
            total={profile.order.length}
            rowCount={effectiveRowCount}
            loading={isLoadingCurrent}
            pulse={Boolean(pulseColumn && pulseColumn === selectedName)}
            detailRef={detailRef}
            onRetry={handleRefresh}
            onNavigate={handleNavigate}
            canPrev={selectedIndex > 0}
            canNext={selectedIndex >= 0 && selectedIndex < profile.order.length - 1}
          />
        </div>
        <AllColumnsTable
          columns={dataset.columns}
          order={profile.order}
          profiles={profile.profiles}
          rowCount={effectiveRowCount}
          selectedColumn={selectedName}
          loading={isLoadingCurrent}
          onSelect={handleTableSelect}
        />
      </>
    );
  }

  return (
    <div className="page profile-page" data-testid="profile-page">
      <div className="page-inner profile-inner">
        <header className="page-head profile-head">
          <div className="page-head-titles">
            <span className="eyebrow">PROFILE / COLUMN HEALTH</span>
            <h1 className="page-title">Look first, <em>then clean.</em></h1>
            <p className="page-sub">
              Right after import, profiling scans the raw data for missing values, duplicates, extremes, and distributions — see the problems clearly before you move into Clean. Everything below is based on the
              <strong>raw imported data</strong> and is unaffected by cleaning steps.
            </p>
            <div className="profile-head-meta">
              {dataset ? (
                <>
                  <span className="badge badge-muted profile-ds-badge" title={dataset.name}>
                    <Database size={12} aria-hidden="true" />
                    <span className="profile-ds-name">{dataset.name}</span>
                  </span>
                  <span className="badge badge-outline profile-ds-badge" title="Row and column counts of the raw imported table">
                    <Table2 size={12} aria-hidden="true" />
                    {formatCount(displayRows)} rows × {formatCount(dataset.columns.length)} cols
                  </span>
                  {dataset.format ? (
                    <span className="badge badge-outline profile-ds-badge">{formatLabel(dataset.format)}</span>
                  ) : null}
                  {dataset.rejectedCount > 0 ? (
                    <span className="badge badge-amber profile-ds-badge" title="Malformed rows are isolated and excluded from profiling">
                      <TriangleAlert size={11} aria-hidden="true" /> {formatCount(dataset.rejectedCount)} bad rows isolated
                    </span>
                  ) : null}
                </>
              ) : null}
              <span className="profile-head-note">
                <ScanLine size={13} aria-hidden="true" /> Raw imported table · unaffected by cleaning steps
              </span>
            </div>
          </div>
          <div className="page-actions profile-head-actions">
            <button
              type="button"
              className="btn btn-outline"
              data-testid="profile-refresh"
              onClick={handleRefresh}
              disabled={refreshDisabled}
              title={!engine ? 'Waiting for the query engine' : refreshDisabled ? 'Profiling in progress…' : 'Rescan the raw imported data'}
            >
              <RefreshCw size={15} className={refreshSpinning ? 'profile-spin' : undefined} aria-hidden="true" /> Re-run profile
            </button>
            <button
              type="button"
              className="btn btn-primary"
              data-testid="profile-go-clean"
              onClick={handleGoClean}
              disabled={goCleanDisabled}
              title={goCleanDisabled ? 'Import data first' : 'Open the Clean page'}
            >
              Go to Clean <ArrowRight size={15} aria-hidden="true" />
            </button>
          </div>
        </header>

        {content}

        <p className="profile-foot-note">
          <ShieldCheck size={13} aria-hidden="true" />
          All statistics run locally in your browser — your data stays on this device · profiling targets the raw imported table
        </p>
      </div>
    </div>
  );
}

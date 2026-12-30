import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown, ArrowRight, ArrowUp, Braces, Columns3, Database, ListFilter, RefreshCw, Snowflake, Sparkles, Square, X,
} from 'lucide-react';
import type { QueryEngine } from '../../engine/types';
import { useAppStore } from '../../store/useAppStore';
import { CellDetail } from './CellDetail';
import type { CellDetailInfo } from './CellDetail';
import { ColumnMenu } from './ColumnMenu';
import type { ColumnMenuAnchor } from './ColumnMenu';
import { DataGrid } from './DataGrid';
import type { CellClickInfo } from './DataGrid';
import {
  MAX_FROZEN_COLUMNS,
  buildColumnModel,
  computeDefaultColumnWidth,
  describeQuickFilter,
  describeSort,
  effectiveFrozenColumns,
  formatCount,
} from './model';
import {
  NoColumnsNotice,
  NoDatasetState,
  TableEmptyState,
  TableErrorState,
  TableSkeleton,
} from './TableStates';
import './table.css';

export interface TablePageProps {
  engine: QueryEngine;
}

interface MenuState {
  column: string;
  anchor: ColumnMenuAnchor;
}

export function TablePage({ engine }: TablePageProps) {
  // ── Store ─────────────────────────────────────────────────────────────────
  const dataset = useAppStore((state) => state.dataset);
  const result = useAppStore((state) => state.result);
  const quickFilters = useAppStore((state) => state.quickFilters);
  const sort = useAppStore((state) => state.sort);
  const customSql = useAppStore((state) => state.customSql);
  const columnWidths = useAppStore((state) => state.columnWidths);
  const frozenColumns = useAppStore((state) => state.frozenColumns);
  const setActiveSection = useAppStore((state) => state.setActiveSection);
  const removeQuickFilter = useAppStore((state) => state.removeQuickFilter);
  const clearQuickFilters = useAppStore((state) => state.clearQuickFilters);
  const setSort = useAppStore((state) => state.setSort);
  const setColumnWidth = useAppStore((state) => state.setColumnWidth);
  const resetColumnWidths = useAppStore((state) => state.resetColumnWidths);
  const toggleSort = useAppStore((state) => state.toggleSort);
  const setFrozenColumns = useAppStore((state) => state.setFrozenColumns);
  const clearCustomSql = useAppStore((state) => state.clearCustomSql);
  const bumpQueryNonce = useAppStore((state) => state.bumpQueryNonce);
  const pushToast = useAppStore((state) => state.pushToast);
  const openImport = useAppStore((state) => state.openImport);

  // ── Local UI state ────────────────────────────────────────────────────────
  const [menu, setMenu] = useState<MenuState | null>(null);
  const menuRefState = useRef(menu);
  menuRefState.current = menu;

  const [detail, setDetail] = useState<CellDetailInfo | null>(null);
  const [dataPending, setDataPending] = useState(0);

  // ── Slow-query stop control (appears after 800ms of loading) ──────────────
  const [slowLoading, setSlowLoading] = useState(false);
  const [stopping, setStopping] = useState(false);
  const stoppingRef = useRef(false);
  const mountedRef = useRef(true);
  const resultVersionRef = useRef(result.version);
  resultVersionRef.current = result.version;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!result.loading) {
      setSlowLoading(false);
      return;
    }
    setSlowLoading(false);
    const timer = window.setTimeout(() => setSlowLoading(true), 800);
    return () => window.clearTimeout(timer);
  }, [result.loading, result.version]);

  const handleStopQuery = useCallback(async () => {
    if (stoppingRef.current) return;
    stoppingRef.current = true;
    setStopping(true);
    const versionAtClick = resultVersionRef.current;
    try {
      const cancelPromise = typeof engine.cancel === 'function' ? engine.cancel() : Promise.resolve();
      await Promise.race([
        Promise.resolve(cancelPromise).catch(() => undefined),
        new Promise<void>((resolve) => window.setTimeout(resolve, 1500)),
      ]);
    } catch {
      /* Best effort: still retry below. */
    }
    await new Promise<void>((resolve) => window.setTimeout(resolve, 240));
    if (mountedRef.current) {
      if (resultVersionRef.current === versionAtClick) {
        bumpQueryNonce();
        pushToast('info', 'Query stopped', 'Canceled the current query and resubmitted it.');
      }
      setStopping(false);
    }
    stoppingRef.current = false;
  }, [bumpQueryNonce, engine, pushToast]);

  // ── Derived result state ──────────────────────────────────────────────────
  const columns = result.columns;
  const hasColumns = columns.length > 0;
  const effectiveLoading = result.loading || stopping;
  const effectiveError = stopping ? null : result.error;
  const waitingForResult = Boolean(dataset) && !effectiveError && !result.sql && !effectiveLoading;
  const noDataset = !dataset && !result.sql && !hasColumns && !effectiveLoading && !effectiveError;
  const isEmptyResult = !effectiveError && !effectiveLoading && hasColumns && result.rowCount === 0 && Boolean(result.sql);
  const showGrid = !effectiveError && hasColumns && Boolean(result.sql) && (result.rowCount > 0 || effectiveLoading);
  const unexpectedEmpty = !effectiveError && !effectiveLoading && !hasColumns && !noDataset && !waitingForResult && Boolean(result.sql);
  const showSkeleton = !effectiveError && !showGrid && !isEmptyResult && !noDataset && !unexpectedEmpty
    && (effectiveLoading || waitingForResult || !hasColumns);
  const showStatusBar = Boolean(dataset) || Boolean(result.sql) || hasColumns || effectiveLoading || Boolean(effectiveError);
  const activity = effectiveLoading || waitingForResult || dataPending > 0;
  const activityLabel = stopping
    ? 'Stopping query…'
    : result.loading
      ? 'Refreshing results…'
      : waitingForResult
        ? 'Preparing preview…'
        : 'Loading data window…';
  const showStopButton = result.loading && slowLoading && !stopping;

  // ── Column model ──────────────────────────────────────────────────────────
  const columnModel = useMemo(
    () => buildColumnModel(columns, columnWidths, frozenColumns),
    [columns, columnWidths, frozenColumns],
  );
  const resolvedColumns = columnModel.columns;
  const totalWidth = columnModel.totalWidth;
  const frozenEffective = columnModel.frozenColumns;
  const hasCustomWidths = Object.keys(columnWidths).length > 0;
  const filteredColumns = useMemo(() => new Set(quickFilters.map((filter) => filter.column)), [quickFilters]);

  // Keep store.frozenColumns in sync with the current columns (drop renamed/removed/overflow names).
  useEffect(() => {
    if (columns.length === 0 || frozenColumns.length === 0) return;
    const allowed = new Set(effectiveFrozenColumns(columns, frozenColumns));
    const next = frozenColumns.filter((name) => allowed.has(name));
    if (next.length !== frozenColumns.length) setFrozenColumns(next);
  }, [columns, frozenColumns, setFrozenColumns]);

  // Close the column menu if its column disappears.
  useEffect(() => {
    if (menu && !resolvedColumns.some((column) => column.name === menu.column)) setMenu(null);
  }, [menu, resolvedColumns]);

  // Close cell detail when a new result starts / arrives or the row no longer exists.
  useEffect(() => {
    setDetail(null);
  }, [result.version, result.sql]);
  useEffect(() => {
    if (detail && result.rowCount > 0 && detail.row > result.rowCount) setDetail(null);
  }, [detail, result.rowCount]);

  // ── Handlers ──────────────────────────────────────────────────────────────
  const openMenu = useCallback((columnName: string, anchor: HTMLElement) => {
    setMenu((previous) => {
      if (previous && previous.column === columnName) return null;
      return { column: columnName, anchor: { rect: anchor.getBoundingClientRect(), element: anchor } };
    });
  }, []);

  const closeMenu = useCallback((refocusTrigger = false) => {
    const current = menuRefState.current;
    setMenu(null);
    if (refocusTrigger && current?.anchor.element && current.anchor.element.isConnected) {
      current.anchor.element.focus({ preventScroll: true });
    }
  }, []);

  const handleCellClick = useCallback((cell: CellClickInfo) => {
    setDetail({ row: cell.row, column: cell.column, value: cell.value });
  }, []);

  const closeDetail = useCallback(() => setDetail(null), []);
  const handlePendingChange = useCallback((pending: number) => setDataPending(pending), []);
  const handleSegmentChange = useCallback(() => setDetail(null), []);

  const handleResetColumnWidth = useCallback((columnName: string) => {
    const target = resolvedColumns.find((column) => column.name === columnName);
    if (!target) return;
    const width = computeDefaultColumnWidth({ name: target.name, type: target.type });
    setColumnWidth(columnName, width);
    pushToast('success', 'Auto width restored', columnName + ' is back to ' + width + ' px (estimated from column name and type).');
  }, [pushToast, resolvedColumns, setColumnWidth]);

  const handleResetAllWidths = useCallback(() => {
    resetColumnWidths();
    pushToast('success', 'Column widths reset', 'All columns are back to the default width estimated from column name and type.');
  }, [pushToast, resetColumnWidths]);

  const handleRefresh = useCallback(() => {
    bumpQueryNonce();
    pushToast('info', 'Refresh requested', 'The query will re-run with the current steps and filters.');
  }, [bumpQueryNonce, pushToast]);

  const handleErrorRetry = useCallback(() => {
    bumpQueryNonce();
  }, [bumpQueryNonce]);

  const handleRestoreSql = useCallback(() => {
    clearCustomSql();
    pushToast('info', 'Auto-generated SQL restored', 'Sort and quick filters will apply to the query again.');
  }, [clearCustomSql, pushToast]);

  const goClean = useCallback(() => {
    setActiveSection('clean');
  }, [setActiveSection]);

  const handleImport = useCallback(() => {
    openImport();
  }, [openImport]);

  const hasViewState = quickFilters.length > 0 || sort !== null;
  const clearView = useCallback(() => {
    clearQuickFilters();
    setSort(null);
    pushToast('info', 'Filters and sort cleared', customSql ? 'Back to the auto-generated pipeline.' : undefined);
  }, [clearQuickFilters, customSql, pushToast, setSort]);

  // ── Copy ──────────────────────────────────────────────────────────────────
  const subtitle = useMemo(() => {
    if (!dataset) return 'Import a CSV, Parquet, JSONL, or Excel file, scan the data here, then decide how to clean and transform it.';
    let text = 'Dataset “' + dataset.name + '” has ' + formatCount(dataset.rowCount) + ' raw rows and '
      + formatCount(dataset.columns.length) + ' columns. Virtual scrolling loads data windows on demand, so even a million rows render only the few dozen in view.';
    if (result.rowCount > 1_000_000) text += ' Above 1,000,000 rows, the view is split into 500,000-row segments.';
    return text;
  }, [dataset, result.rowCount]);

  const statusRowCount = effectiveError ? 0 : result.rowCount;
  const activityQueryAttr = effectiveLoading ? 'true' : 'false';
  const activityWindowAttr = dataPending > 0 ? 'true' : 'false';
  const menuColumn = menu ? resolvedColumns.find((column) => column.name === menu.column) ?? null : null;
  const selectedCell = detail ? { row: detail.row, column: detail.column.name } : null;
  const gridKey = result.version + '|' + result.rowCount + '|' + result.sql;

  return (
    <div className="tbl-page" data-testid="table-page">
      <header className="tbl-head">
        <div className="tbl-head-titles">
          <span className="eyebrow">EXPLORE / Data preview</span>
          <h1 className="tbl-title">Take a first look, <em>then decide how to clean.</em></h1>
          <p className="tbl-sub">{subtitle}</p>
        </div>
        <div className="tbl-head-actions">
          <span className="tbl-local-pill"><span className="tbl-live-dot" aria-hidden="true" />Local only · stays on this device</span>
          <button
            type="button"
            className="tbl-iconbtn"
            data-testid="table-refresh"
            onClick={handleRefresh}
            disabled={effectiveLoading}
            aria-label="Refresh query"
            title="Re-run with the current steps"
          >
            <RefreshCw size={15} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="tbl-iconbtn"
            data-testid="table-reset-widths"
            onClick={handleResetAllWidths}
            disabled={!hasCustomWidths}
            aria-label="Reset column widths"
            title="Reset all column widths"
          >
            <Columns3 size={15} aria-hidden="true" />
          </button>
          <button type="button" className="btn btn-primary tbl-goto-clean" data-testid="table-go-clean" onClick={goClean}>
            Go to Clean <ArrowRight size={15} aria-hidden="true" />
          </button>
        </div>
      </header>

      {showStatusBar ? (
        <div className="tbl-status" role="region" aria-label="Preview status and filters">
          <div className="tbl-stats" data-testid="table-stats">
            <span className="tbl-stats-dot" aria-hidden="true" />
            <span>Showing <b>{formatCount(statusRowCount)}</b> rows · <b>{formatCount(columns.length)}</b> cols</span>
            {result.elapsedMs > 0 && !effectiveLoading && !effectiveError ? (
              <span className="tbl-stats-extra"> · {Math.round(result.elapsedMs)} ms</span>
            ) : null}
          </div>

          <div className="tbl-chips" aria-label="Active sort and filters">
            {sort ? (
              <span className="tbl-chip tbl-chip--sort" data-testid="sort-chip" data-col={sort.column}>
                {sort.direction === 'asc'
                  ? <ArrowUp size={12} strokeWidth={2.4} aria-hidden="true" />
                  : <ArrowDown size={12} strokeWidth={2.4} aria-hidden="true" />}
                <span className="tbl-chip-col">{sort.column}</span>
                <span className="tbl-chip-op">{sort.direction === 'asc' ? 'Ascending' : 'Descending'}</span>
                <button
                  type="button"
                  className="tbl-chip-x"
                  data-testid="sort-chip-remove"
                  data-col={sort.column}
                  aria-label={'Clear sort: ' + (describeSort(sort)?.full ?? sort.column)}
                  title="Clear sort"
                  onClick={() => setSort(null)}
                >
                  <X size={11} aria-hidden="true" />
                </button>
              </span>
            ) : null}

            {quickFilters.map((filter) => {
              const description = describeQuickFilter(filter);
              return (
                <span
                  key={filter.id}
                  className="tbl-chip tbl-chip--filter"
                  data-testid="quick-filter-chip"
                  data-col={filter.column}
                  data-op={filter.operator}
                  data-id={filter.id}
                  title={description.full}
                >
                  <span className="tbl-chip-dot" aria-hidden="true" />
                  <span className="tbl-chip-col">{description.column}</span>
                  <span className="tbl-chip-op">{description.operatorLabel}</span>
                  {description.valueText ? <span className="tbl-chip-val">{description.valueText}</span> : null}
                  <button
                    type="button"
                    className="tbl-chip-x"
                    data-testid="quick-filter-remove"
                    data-col={filter.column}
                    data-id={filter.id}
                    aria-label={'Remove filter: ' + description.full}
                    title="Remove this filter"
                    onClick={() => removeQuickFilter(filter.id)}
                  >
                    <X size={11} aria-hidden="true" />
                  </button>
                </span>
              );
            })}

            {frozenEffective.length > 0 ? (
              <span className="tbl-chip tbl-chip--frozen" data-testid="frozen-chip">
                <Snowflake size={12} aria-hidden="true" />
                <span className="tbl-chip-op">Frozen</span>
                <span className="tbl-chip-val">{frozenEffective.map((column) => column.name).join(', ')}</span>
                <button
                  type="button"
                  className="tbl-chip-x"
                  data-testid="frozen-chip-clear"
                  aria-label={'Unfreeze all frozen columns (up to ' + MAX_FROZEN_COLUMNS + ')'}
                  title="Unfreeze all frozen columns"
                  onClick={() => setFrozenColumns([])}
                >
                  <X size={11} aria-hidden="true" />
                </button>
              </span>
            ) : null}

            {customSql ? (
              <span className="tbl-chip tbl-chip--sql" data-testid="custom-sql-hint" title={customSql}>
                <Braces size={12} aria-hidden="true" />
                Manual SQL is active; sorting or filtering switches back to the auto-generated pipeline
              </span>
            ) : null}

            {!sort && quickFilters.length === 0 && frozenEffective.length === 0 && !customSql ? (
              <span className="tbl-inline-hint">
                <Sparkles size={12} aria-hidden="true" /> Click a column name to sort, or open its menu to filter or freeze
              </span>
            ) : null}
          </div>

          <div className="tbl-status-right">
            {activity ? (
              <div
                className="tbl-activity"
                data-testid="table-loading"
                role="status"
                aria-live="polite"
                data-query-loading={activityQueryAttr}
                data-window-loading={activityWindowAttr}
              >
                <span className="spinner tbl-activity-spinner" aria-hidden="true" />
                <span className="tbl-activity-label">{activityLabel}</span>
                {showStopButton ? (
                  <button
                    type="button"
                    className="tbl-stop-btn"
                    data-testid="table-stop-query"
                    onClick={handleStopQuery}
                    title="Cancel the current query and resubmit"
                  >
                    <Square size={9} fill="currentColor" aria-hidden="true" /> Stop
                  </button>
                ) : null}
              </div>
            ) : null}
            {hasViewState ? (
              <button
                type="button"
                className="tbl-clear-btn"
                data-testid="quick-filter-clear"
                onClick={clearView}
                title="Clear all quick filters and sort"
              >
                <X size={12} aria-hidden="true" /> Clear all
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      <section className="tbl-card" aria-label="Data preview table">
        {effectiveError ? (
          <TableErrorState
            error={effectiveError}
            customSql={customSql}
            onRetry={handleErrorRetry}
            onRestoreSql={handleRestoreSql}
            onGoClean={goClean}
          />
        ) : noDataset ? (
          <NoDatasetState onImport={handleImport} />
        ) : showGrid ? (
          <DataGrid
            key={gridKey}
            engine={engine}
            sql={result.sql}
            version={result.version}
            columns={resolvedColumns}
            totalWidth={totalWidth}
            rowCount={result.rowCount}
            sort={sort}
            filteredColumns={filteredColumns}
            menuColumn={menu ? menu.column : null}
            selectedCell={selectedCell}
            queryLoading={effectiveLoading}
            onOpenMenu={openMenu}
            onToggleSort={toggleSort}
            onSetColumnWidth={setColumnWidth}
            onResetColumnWidth={handleResetColumnWidth}
            onCellClick={handleCellClick}
            onPendingChange={handlePendingChange}
            onSegmentChange={handleSegmentChange}
          />
        ) : isEmptyResult ? (
          <TableEmptyState
            hasViewState={hasViewState}
            customSql={customSql}
            onClearView={clearView}
            onRestoreSql={handleRestoreSql}
            onGoClean={goClean}
          />
        ) : unexpectedEmpty ? (
          <NoColumnsNotice onRetry={handleErrorRetry} />
        ) : (
          <TableSkeleton
            label={waitingForResult ? 'Preparing data preview…' : 'Computing query results…'}
            hint={waitingForResult ? 'Waiting for the query coordinator to run the first query' : 'Working out row counts and column structure — almost there'}
          />
        )}
      </section>

      {menu && menuColumn ? (
        <ColumnMenu
          key={menu.column}
          engine={engine}
          column={menuColumn}
          anchor={menu.anchor}
          onClose={closeMenu}
          onToast={pushToast}
        />
      ) : null}

      {detail ? (
        <CellDetail info={detail} onClose={closeDetail} onToast={pushToast} />
      ) : null}
    </div>
  );
}

export default TablePage;

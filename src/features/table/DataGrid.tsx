import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { ChevronLeft, ChevronRight, RotateCcw } from 'lucide-react';
import type { CellValue, QueryEngine, QueryResultMeta } from '../../engine/types';
import type { SortState } from '../../types';
import { TableHeader } from './TableHeader';
import { TableRow } from './TableRow';
import { WindowSource } from './windowSource';
import type { WindowSourceUpdate } from './windowSource';
import {
  HEADER_HEIGHT,
  OVERSCAN_ROWS,
  ROW_HEIGHT,
  ROW_NUMBER_WIDTH,
  clampValue,
  computeVisibleRowRange,
  formatCount,
  getSegmentPlan,
} from './model';
import type { ResolvedColumn, VisibleRowRange } from './model';

export interface CellClickInfo {
  row: number;
  column: ResolvedColumn;
  value: CellValue;
}

export interface DataGridProps {
  engine: QueryEngine;
  sql: string;
  version: number;
  columns: ResolvedColumn[];
  totalWidth: number;
  rowCount: number;
  sort: SortState | null;
  filteredColumns: ReadonlySet<string>;
  menuColumn: string | null;
  selectedCell: { row: number; column: string } | null;
  queryLoading: boolean;
  onOpenMenu: (column: string, anchor: HTMLElement) => void;
  onToggleSort: (column: string) => void;
  onSetColumnWidth: (column: string, width: number) => void;
  onResetColumnWidth: (column: string) => void;
  onCellClick: (cell: CellClickInfo) => void;
  onPendingChange: (pending: number) => void;
  onSegmentChange: () => void;
}

interface SourceView {
  tick: number;
  pending: number;
  error: string | null;
}

/**
 * React binding around WindowSource. The source lives for the lifetime of a
 * DataGrid instance; DataGrid is keyed by version + SQL + row count by the
 * parent, so a new query starts with a fresh cache and a fresh scroll position.
 */
function useWindowSource(
  rowCount: number,
  fetchWindow: (offset: number, limit: number) => Promise<CellValue[][]>,
  isStale: () => boolean,
): { source: WindowSource; pending: number; error: string | null } {
  const [view, setView] = useState<SourceView>({ tick: 0, pending: 0, error: null });
  const fetchRef = useRef(fetchWindow);
  fetchRef.current = fetchWindow;
  const staleRef = useRef(isStale);
  staleRef.current = isStale;
  const handleUpdate = useCallback((update: WindowSourceUpdate) => {
    setView((prev) => ({
      tick: update.rowsChanged ? prev.tick + 1 : prev.tick,
      pending: update.pendingCount,
      error: update.error,
    }));
  }, []);
  const sourceRef = useRef<WindowSource | null>(null);
  if (!sourceRef.current) {
    sourceRef.current = new WindowSource({
      rowCount,
      fetchWindow: (offset, limit) => fetchRef.current(offset, limit),
      isStale: () => staleRef.current(),
      onUpdate: handleUpdate,
    });
  }
  const source = sourceRef.current;
  useEffect(() => {
    source.start();
    return () => source.dispose();
  }, [source]);
  return { source, pending: view.pending, error: view.error };
}

export function DataGrid({
  engine,
  sql,
  version,
  columns,
  totalWidth,
  rowCount,
  sort,
  filteredColumns,
  menuColumn,
  selectedCell,
  queryLoading,
  onOpenMenu,
  onToggleSort,
  onSetColumnWidth,
  onResetColumnWidth,
  onCellClick,
  onPendingChange,
  onSegmentChange,
}: DataGridProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const getScrollElement = useCallback(() => scrollRef.current, []);
  const [segmentRequest, setSegmentRequest] = useState(0);
  const segment = useMemo(() => getSegmentPlan(rowCount, segmentRequest), [rowCount, segmentRequest]);
  const { segmentStart, segmentRowCount, segmented, totalSegments, segmentIndex } = segment;

  const [viewportWidth, setViewportWidth] = useState(0);
  const [visibleRange, setVisibleRange] = useState<VisibleRowRange>(() => ({
    first: 0,
    last: segmentRowCount > 0 ? 0 : -1,
  }));
  const lastRangeRef = useRef<VisibleRowRange | null>(null);
  const lastSegmentRef = useRef(segmentIndex);

  // ── Staleness guards: explicit result.version + sql checks ────────────────
  const mountEpochRef = useRef({ version, sql });
  const epochRef = useRef({ version, sql });
  epochRef.current.version = version;
  epochRef.current.sql = sql;
  const isStale = useCallback(() => {
    return epochRef.current.version !== mountEpochRef.current.version
      || epochRef.current.sql !== mountEpochRef.current.sql;
  }, []);

  const fetchWindow = useCallback(async (offset: number, limit: number): Promise<CellValue[][]> => {
    const capturedVersion = epochRef.current.version;
    const capturedSql = epochRef.current.sql;
    const result: QueryResultMeta = await engine.queryWindow(capturedSql, offset, limit);
    // Drop responses that arrived after the result version / SQL changed.
    if (epochRef.current.version !== capturedVersion || epochRef.current.sql !== capturedSql) {
      throw new Error('Data window request expired');
    }
    return Array.isArray(result?.rows) ? result.rows : [];
  }, [engine]);

  const { source, pending, error: chunkError } = useWindowSource(rowCount, fetchWindow, isStale);

  // Keep the parent's status strip in sync with window loading. Layout effect so
  // the strip never flickers off between query completion and the first fetch.
  useLayoutEffect(() => {
    onPendingChange(pending);
    return () => onPendingChange(0);
  }, [pending, onPendingChange]);

  // ── Viewport sync: visible range, fetch plan, width for filler col ───────
  const envRef = useRef({ segmentStart, segmentRowCount, ready: !queryLoading, source });
  envRef.current = { segmentStart, segmentRowCount, ready: !queryLoading, source };

  const syncViewport = useCallback(() => {
    const element = scrollRef.current;
    if (!element) return;
    const width = element.clientWidth;
    setViewportWidth((prev) => (prev === width ? prev : width));
    const env = envRef.current;
    if (env.segmentRowCount <= 0) {
      if (lastRangeRef.current?.last !== -1) {
        const emptyRange: VisibleRowRange = { first: 0, last: -1 };
        lastRangeRef.current = emptyRange;
        setVisibleRange(emptyRange);
      }
      return;
    }
    const range = computeVisibleRowRange(element.scrollTop, element.clientHeight, env.segmentRowCount);
    const previous = lastRangeRef.current;
    if (!previous || previous.first !== range.first || previous.last !== range.last) {
      lastRangeRef.current = range;
      setVisibleRange(range);
    }
    if (env.ready) {
      env.source.setViewport(env.segmentStart + range.first, env.segmentStart + range.last);
    }
  }, []);

  // Initial measurement + segment change: jump back to the top of the segment.
  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (element && lastSegmentRef.current !== segmentIndex) {
      lastSegmentRef.current = segmentIndex;
      element.scrollTop = 0;
      lastRangeRef.current = null;
    }
    syncViewport();
  }, [segmentIndex, syncViewport]);

  // Re-plan whenever the query finishes loading or rows/segments change.
  useLayoutEffect(() => {
    syncViewport();
  }, [queryLoading, segmentIndex, segmentRowCount, syncViewport]);

  // ResizeObserver covers window resize, sidebar collapse, fonts, scrollbar changes.
  useEffect(() => {
    const element = scrollRef.current;
    if (!element || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => syncViewport());
    observer.observe(element);
    return () => observer.disconnect();
  }, [syncViewport]);

  // ── Virtualizer ───────────────────────────────────────────────────────────
  const getItemKey = useCallback((index: number) => segmentStart + index, [segmentStart]);
  const estimateSize = useCallback(() => ROW_HEIGHT, []);
  const virtualizer = useVirtualizer({
    count: segmentRowCount,
    getScrollElement,
    estimateSize,
    overscan: OVERSCAN_ROWS,
    getItemKey,
    initialRect: { width: 1200, height: 640 },
  });
  const virtualItems = segmentRowCount > 0 ? virtualizer.getVirtualItems() : [];
  const firstItem = virtualItems.length > 0 ? virtualItems[0] : null;
  const lastItem = virtualItems.length > 0 ? virtualItems[virtualItems.length - 1] : null;
  // Rows live in normal table flow between two spacer rows, so the grid keeps
  // a real table layout (colgroup + fixed layout + sticky cells) while the
  // browser only ever paints the ~30 rows around the viewport.
  const topSpacer = firstItem ? firstItem.start : segmentRowCount * ROW_HEIGHT;
  const bottomSpacer = lastItem ? Math.max(0, segmentRowCount * ROW_HEIGHT - (lastItem.start + ROW_HEIGHT)) : 0;

  const columnsRef = useRef(columns);
  columnsRef.current = columns;
  const onCellClickRef = useRef(onCellClick);
  onCellClickRef.current = onCellClick;
  const handleCellClick = useCallback((rowNumber: number, columnIndex: number, value: CellValue) => {
    const column = columnsRef.current[columnIndex];
    if (!column) return;
    onCellClickRef.current({ row: rowNumber, column, value });
  }, []);

  const retryChunks = useCallback(() => {
    source.retryFailed();
    syncViewport();
  }, [source, syncViewport]);

  const moveSegment = useCallback((delta: number) => {
    const next = clampValue(segmentIndex + delta, 0, totalSegments - 1);
    if (next === segmentIndex) return;
    onSegmentChange();
    setSegmentRequest(next);
  }, [onSegmentChange, segmentIndex, totalSegments]);

  // ── Derived layout / footer values ────────────────────────────────────────
  const tableWidth = Math.max(totalWidth, viewportWidth || 0);
  const fillerWidth = Math.max(0, tableWidth - totalWidth);
  const columnSpan = columns.length + 2;
  const clampedFirst = segmentRowCount > 0 ? Math.min(Math.max(visibleRange.first, 0), segmentRowCount - 1) : 0;
  const clampedLast = segmentRowCount > 0 ? Math.max(clampedFirst, Math.min(visibleRange.last, segmentRowCount - 1)) : -1;
  const hasRange = segmentRowCount > 0 && clampedLast >= clampedFirst;
  const absStart = segmentStart + clampedFirst + 1;
  const absEnd = segmentStart + clampedLast + 1;
  const showTopBar = queryLoading || pending > 0;

  return (
    <>
      {showTopBar ? <div className="tbl-topbar" aria-hidden="true" /> : null}
      <div
        ref={scrollRef}
        className="tbl-scroll"
        data-testid="table-scroll"
        onScroll={syncViewport}
        tabIndex={0}
        aria-label="Data preview table, scroll to view all rows"
        data-query-loading={queryLoading ? 'true' : 'false'}
        data-window-loading={pending > 0 ? 'true' : 'false'}
      >
        <table
          className="tbl-table"
          data-testid="data-table"
          role="grid"
          aria-rowcount={rowCount}
          aria-colcount={columns.length + 1}
          aria-label="Data preview"
          style={{ width: tableWidth }}
        >
          <colgroup>
            <col style={{ width: ROW_NUMBER_WIDTH }} />
            {columns.map((column) => (
              <col key={column.name + ':' + column.index} style={{ width: column.width }} />
            ))}
            <col style={{ width: fillerWidth }} />
          </colgroup>
          <TableHeader
            columns={columns}
            sort={sort}
            menuColumn={menuColumn}
            filteredColumns={filteredColumns}
            onToggleSort={onToggleSort}
            onOpenMenu={onOpenMenu}
            onSetColumnWidth={onSetColumnWidth}
            onResetColumnWidth={onResetColumnWidth}
          />
          <tbody>
            {topSpacer > 0 ? (
              <tr className="tbl-spacer" aria-hidden="true">
                <td className="tbl-spacer-cell" colSpan={columnSpan} style={{ height: topSpacer }} />
              </tr>
            ) : null}
            {virtualItems.map((item) => {
              const rowNumber = segmentStart + item.index + 1;
              const row = source.getRow(segmentStart + item.index);
              const selectedColumn = selectedCell && selectedCell.row === rowNumber ? selectedCell.column : null;
              return (
                <TableRow
                  key={item.key}
                  row={row}
                  rowNumber={rowNumber}
                  alt={rowNumber % 2 === 0}
                  columns={columns}
                  selectedColumn={selectedColumn}
                  onCellClick={handleCellClick}
                />
              );
            })}
            {bottomSpacer > 0 ? (
              <tr className="tbl-spacer" aria-hidden="true">
                <td className="tbl-spacer-cell" colSpan={columnSpan} style={{ height: bottomSpacer }} />
              </tr>
            ) : null}
          </tbody>
        </table>
        {rowCount === 0 && queryLoading ? (
          <div className="tbl-refreshing-hint" role="status">
            <span className="spinner" aria-hidden="true" /> Refreshing results…
          </div>
        ) : null}
      </div>

      <footer className="tbl-footer" data-testid="table-footer">
        <div className="tbl-footer-left">
          {hasRange ? (
            <span className="tbl-footer-range" data-testid="table-range">
              Rows <b>{formatCount(absStart)}</b>–<b>{formatCount(absEnd)}</b>
              <span className="tbl-slash">/</span>
              <b>{formatCount(rowCount)}</b> {rowCount === 1 ? 'row' : 'rows'}
            </span>
          ) : (
            <span className="tbl-footer-range">
              <b>{formatCount(rowCount)}</b> {rowCount === 1 ? 'row' : 'rows'}
            </span>
          )}
        </div>

        {segmented ? (
          <div className="tbl-footer-seg">
            <button
              type="button"
              className="tbl-seg-btn"
              data-testid="table-segment-prev"
              onClick={() => moveSegment(-1)}
              disabled={segmentIndex <= 0}
              aria-label="Previous segment"
            >
              <ChevronLeft size={13} strokeWidth={2.4} aria-hidden="true" /> Previous segment
            </button>
            <span className="tbl-seg-info">
              <span className="tbl-seg-badge">Segment {segmentIndex + 1} / {totalSegments}</span>
              <span className="tbl-seg-range">
                Rows {formatCount(segmentStart + 1)}–{formatCount(segmentStart + segmentRowCount)} in this segment
              </span>
            </span>
            <button
              type="button"
              className="tbl-seg-btn"
              data-testid="table-segment-next"
              onClick={() => moveSegment(1)}
              disabled={segmentIndex >= totalSegments - 1}
              aria-label="Next segment"
            >
              Next segment <ChevronRight size={13} strokeWidth={2.4} aria-hidden="true" />
            </button>
          </div>
        ) : (
          <div className="tbl-footer-seg tbl-footer-seg--empty" aria-hidden="true" />
        )}

        <div className="tbl-footer-right">
          {queryLoading ? (
            <span className="tbl-foot-status">
              <span className="spinner tbl-spinner-sm" aria-hidden="true" /> Refreshing results…
            </span>
          ) : chunkError ? (
            <span className="tbl-foot-status is-error" title={chunkError}>
              <span>Data chunk failed to load</span>
              <button type="button" className="tbl-link-btn" data-testid="table-chunk-retry" onClick={retryChunks}>
                <RotateCcw size={11} aria-hidden="true" /> Retry
              </button>
            </span>
          ) : pending > 0 ? (
            <span className="tbl-foot-status">
              <span className="spinner tbl-spinner-sm" aria-hidden="true" /> Loading data window…
            </span>
          ) : (
            <span className="tbl-foot-status is-ok">
              <span className="tbl-ok-dot" aria-hidden="true" /> Current view in sync
            </span>
          )}
        </div>
      </footer>
    </>
  );
}

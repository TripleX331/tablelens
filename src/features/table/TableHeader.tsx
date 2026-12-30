import { memo, useEffect, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowDown, ArrowUp, ChevronsUpDown, EllipsisVertical, Snowflake,
} from 'lucide-react';
import type { ResolvedColumn } from './model';
import {
  MAX_COLUMN_WIDTH, MIN_COLUMN_WIDTH, ROW_NUMBER_WIDTH, clampValue,
} from './model';

export interface TableHeaderProps {
  columns: ResolvedColumn[];
  sort: { column: string; direction: 'asc' | 'desc' } | null;
  menuColumn: string | null;
  filteredColumns: ReadonlySet<string>;
  onToggleSort: (column: string) => void;
  onOpenMenu: (column: string, anchor: HTMLElement) => void;
  onSetColumnWidth: (column: string, width: number) => void;
  onResetColumnWidth: (column: string) => void;
}

interface DragView {
  column: string;
  width: number;
  clientX: number;
  clientY: number;
}

interface DragSession {
  column: string;
  startX: number;
  startWidth: number;
  lastWidth: number;
  pointerId: number;
  element: HTMLDivElement;
  moved: boolean;
}

function TableHeaderComponent({
  columns,
  sort,
  menuColumn,
  filteredColumns,
  onToggleSort,
  onOpenMenu,
  onSetColumnWidth,
  onResetColumnWidth,
}: TableHeaderProps) {
  const [dragView, setDragView] = useState<DragView | null>(null);
  const dragRef = useRef<DragSession | null>(null);
  const lastTapRef = useRef<{ column: string; time: number } | null>(null);

  useEffect(() => () => {
    document.documentElement.classList.remove('tbl-resizing');
  }, []);

  const beginResize = (event: ReactPointerEvent<HTMLDivElement>, column: ResolvedColumn) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const element = event.currentTarget;
    try {
      element.setPointerCapture(event.pointerId);
    } catch {
      /* Pointer capture is best-effort; move handlers still work while over the handle. */
    }
    dragRef.current = {
      column: column.name,
      startX: event.clientX,
      startWidth: column.width,
      lastWidth: column.width,
      pointerId: event.pointerId,
      element,
      moved: false,
    };
    document.documentElement.classList.add('tbl-resizing');
    setDragView({ column: column.name, width: column.width, clientX: event.clientX, clientY: event.clientY });
  };

  const moveResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    const session = dragRef.current;
    if (!session || session.pointerId !== event.pointerId) return;
    event.preventDefault();
    const delta = event.clientX - session.startX;
    if (Math.abs(delta) > 0) session.moved = true;
    const nextWidth = clampValue(Math.round(session.startWidth + delta), MIN_COLUMN_WIDTH, MAX_COLUMN_WIDTH);
    if (nextWidth !== session.lastWidth) {
      session.lastWidth = nextWidth;
      onSetColumnWidth(session.column, nextWidth);
    }
    setDragView((prev) => (prev ? { ...prev, width: nextWidth, clientX: event.clientX, clientY: event.clientY } : prev));
  };

  const finishResize = (event: ReactPointerEvent<HTMLDivElement>, cancelled: boolean) => {
    const session = dragRef.current;
    if (!session || session.pointerId !== event.pointerId) return;
    dragRef.current = null;
    try {
      if (session.element.hasPointerCapture(event.pointerId)) session.element.releasePointerCapture(event.pointerId);
    } catch {
      /* ignore */
    }
    document.documentElement.classList.remove('tbl-resizing');
    setDragView(null);
    if (!cancelled && !session.moved) {
      // Manual double-tap detection: works even with pointer capture and
      // without relying on native dblclick after preventDefault.
      const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const last = lastTapRef.current;
      if (last && last.column === session.column && now - last.time < 380) {
        lastTapRef.current = null;
        onResetColumnWidth(session.column);
      } else {
        lastTapRef.current = { column: session.column, time: now };
      }
    } else {
      lastTapRef.current = null;
    }
  };

  const handleResizeKey = (event: ReactKeyboardEvent<HTMLDivElement>, column: ResolvedColumn) => {
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      event.stopPropagation();
      const step = event.shiftKey ? 40 : 12;
      const next = clampValue(column.width + (event.key === 'ArrowRight' ? step : -step), MIN_COLUMN_WIDTH, MAX_COLUMN_WIDTH);
      onSetColumnWidth(column.name, next);
    } else if (event.key === 'Enter' || event.key === 'Backspace') {
      event.preventDefault();
      event.stopPropagation();
      onResetColumnWidth(column.name);
    }
  };

  return (
    <thead>
      <tr className="tbl-head-row" role="row">
        <th scope="col" className="tbl-th tbl-th-rownum" style={{ left: 0 }} aria-label="Row number">
          <span className="tbl-rownum-label" aria-hidden="true">#</span>
        </th>
        {columns.map((column) => {
          const sorted = sort && sort.column === column.name ? sort.direction : null;
          const isMenuOpen = menuColumn === column.name;
          const hasFilter = filteredColumns.has(column.name);
          const isDragging = dragView?.column === column.name;
          const cellClass = [
            'tbl-th',
            column.frozen ? 'is-frozen' : '',
            column.freezeEdge ? 'is-freeze-edge' : '',
            sorted ? 'is-sorted' : '',
            isMenuOpen ? 'is-menu-open' : '',
            isDragging ? 'is-resizing' : '',
          ].filter(Boolean).join(' ');
          return (
            <th
              key={column.name + ':' + column.index}
              scope="col"
              role="columnheader"
              data-testid="table-header-cell"
              data-col={column.name}
              aria-sort={sorted === 'asc' ? 'ascending' : sorted === 'desc' ? 'descending' : 'none'}
              className={cellClass}
              style={column.frozen ? { left: column.left ?? ROW_NUMBER_WIDTH } : undefined}
            >
              <div className="tbl-th-inner">
                <button
                  type="button"
                  className="tbl-sort-btn"
                  data-testid="table-sort-trigger"
                  data-col={column.name}
                  aria-label={column.name + ', click to toggle sort'}
                  title={column.name + ' · ' + column.type + ' · Click to toggle sort'}
                  onClick={() => onToggleSort(column.name)}
                >
                  <span className="tbl-type-dot" data-family={column.family} aria-hidden="true" />
                  <span className="tbl-th-name">{column.name}</span>
                  {column.frozen ? <Snowflake size={11} className="tbl-freeze-glyph" aria-hidden="true" /> : null}
                  <span className="tbl-sort-icon" aria-hidden="true">
                    {sorted === 'asc'
                      ? <ArrowUp size={13} strokeWidth={2.5} />
                      : sorted === 'desc'
                        ? <ArrowDown size={13} strokeWidth={2.5} />
                        : <ChevronsUpDown size={12} strokeWidth={2} />}
                  </span>
                </button>
                <button
                  type="button"
                  className={'tbl-menu-btn' + (hasFilter ? ' has-filter' : '')}
                  data-testid="table-menu-trigger"
                  data-col={column.name}
                  data-table-menu-trigger="true"
                  aria-haspopup="dialog"
                  aria-expanded={isMenuOpen}
                  aria-label={column.name + ' column actions and filters'}
                  title="Column menu: sort / freeze / filter"
                  onClick={(event) => {
                    event.stopPropagation();
                    onOpenMenu(column.name, event.currentTarget);
                  }}
                >
                  <EllipsisVertical size={15} strokeWidth={2.2} />
                </button>
              </div>
              <div
                className={'tbl-resize' + (isDragging ? ' is-dragging' : '')}
                data-testid="table-resize"
                data-col={column.name}
                role="separator"
                aria-orientation="vertical"
                aria-label={'Resize ' + column.name + ' column, currently ' + column.width + ' pixels'}
                aria-valuemin={MIN_COLUMN_WIDTH}
                aria-valuemax={MAX_COLUMN_WIDTH}
                aria-valuenow={column.width}
                tabIndex={0}
                title="Drag to resize · Double-click to reset auto width"
                onPointerDown={(event) => beginResize(event, column)}
                onPointerMove={moveResize}
                onPointerUp={(event) => finishResize(event, false)}
                onPointerCancel={(event) => finishResize(event, true)}
                onLostPointerCapture={(event) => finishResize(event, true)}
                onDoubleClick={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                }}
                onKeyDown={(event) => handleResizeKey(event, column)}
              />
            </th>
          );
        })}
        <th className="tbl-th tbl-filler" aria-hidden="true" />
      </tr>
      {dragView && typeof document !== 'undefined'
        ? createPortal(
          <div
            className="tbl-resize-tip"
            style={{
              left: Math.max(8, Math.min(dragView.clientX + 14, (typeof window !== 'undefined' ? window.innerWidth : 1280) - 78)),
              top: dragView.clientY + 18,
            }}
          >
            {dragView.width} px
          </div>,
          document.body,
        )
        : null}
    </thead>
  );
}

export const TableHeader = memo(TableHeaderComponent);
TableHeader.displayName = 'TableHeader';

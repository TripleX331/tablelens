import { memo } from 'react';
import type { MouseEvent as ReactMouseEvent } from 'react';
import type { CellValue } from '../../engine/types';
import type { CellPresentation, ResolvedColumn } from './model';
import { formatCount, presentCell } from './model';

export interface TableRowProps {
  row: CellValue[] | undefined;
  /** 1-based absolute row number (also the stable key / data-row attribute). */
  rowNumber: number;
  alt: boolean;
  columns: ResolvedColumn[];
  /** Column name when this row contains the selected cell, otherwise null. */
  selectedColumn: string | null;
  onCellClick: (rowNumber: number, columnIndex: number, value: CellValue) => void;
}

const SKELETON_WIDTHS = [58, 76, 42, 66, 84, 48, 70, 52, 64, 80];

function CellContent({ presentation }: { presentation: CellPresentation }) {
  switch (presentation.kind) {
    case 'null':
      return <span className="tbl-null" data-testid="table-cell-null">NULL</span>;
    case 'boolean':
      return (
        <span className={'tbl-bool ' + (presentation.display === 'true' ? 'is-true' : 'is-false')} data-testid="table-cell-bool">
          <span className="tbl-bool-dot" aria-hidden="true" />
          {presentation.display}
        </span>
      );
    case 'empty':
      return <span className="tbl-empty-str" data-testid="table-cell-empty">""</span>;
    case 'numeric':
      return <span className="tbl-cell-text tbl-num-text">{presentation.display}</span>;
    default:
      return <span className="tbl-cell-text">{presentation.display}</span>;
  }
}

function TableRowComponent({ row, rowNumber, alt, columns, selectedColumn, onCellClick }: TableRowProps) {
  const handleClick = (event: ReactMouseEvent<HTMLTableRowElement>) => {
    if (!row) return;
    const target = event.target as HTMLElement | null;
    const cell = target?.closest?.('td[data-col-index]') as HTMLElement | null;
    if (!cell) return;
    const index = Number(cell.getAttribute('data-col-index'));
    if (!Number.isInteger(index) || index < 0 || index >= columns.length) return;
    onCellClick(rowNumber, index, row[index] ?? null);
  };

  return (
    <tr
      role="row"
      aria-rowindex={rowNumber}
      data-testid="table-row"
      data-row={rowNumber}
      data-alt={alt ? 'true' : 'false'}
      data-loading={row ? undefined : 'true'}
      className={'tbl-row' + (alt ? ' is-alt' : '') + (selectedColumn ? ' is-selected-row' : '') + (row ? '' : ' is-placeholder')}
      onClick={handleClick}
    >
      <td className="tbl-rownum" role="rowheader" data-testid="table-rownum" title={'Row ' + formatCount(rowNumber)}>
        {rowNumber}
      </td>
      {columns.map((column) => {
        if (!row) {
          const width = SKELETON_WIDTHS[(rowNumber * 7 + column.index * 3) % SKELETON_WIDTHS.length];
          return (
            <td
              key={column.name + ':' + column.index}
              role="gridcell"
              className="tbl-cell is-placeholder"
              data-testid="table-cell"
              data-col={column.name}
              data-col-index={column.index}
              style={column.frozen ? { left: column.left ?? undefined } : undefined}
            >
              <span className="tbl-cell-inner">
                <span className="skeleton tbl-skel-bar" style={{ width: width + '%' }} aria-hidden="true" />
              </span>
            </td>
          );
        }
        const presentation = presentCell(row[column.index], column.family);
        const selected = selectedColumn === column.name;
        const cellClass = [
          'tbl-cell',
          column.frozen ? 'is-frozen' : '',
          column.freezeEdge ? 'is-freeze-edge' : '',
          presentation.numeric ? 'is-numeric' : '',
          presentation.mono ? 'is-mono' : '',
          selected ? 'is-selected' : '',
        ].filter(Boolean).join(' ');
        return (
          <td
            key={column.name + ':' + column.index}
            role="gridcell"
            className={cellClass}
            data-testid="table-cell"
            data-col={column.name}
            data-col-index={column.index}
            style={column.frozen ? { left: column.left ?? undefined } : undefined}
            title={presentation.title}
          >
            <span className="tbl-cell-inner">
              <CellContent presentation={presentation} />
            </span>
          </td>
        );
      })}
      <td className="tbl-filler" aria-hidden="true" />
    </tr>
  );
}

export const TableRow = memo(TableRowComponent);
TableRow.displayName = 'TableRow';

import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, Copy, PanelRight, X } from 'lucide-react';
import type { CellValue } from '../../engine/types';
import type { ColumnTypeFamily, ToastKind } from '../../types';
import { copyToClipboard } from './clipboard';
import { formatCount, presentCell, type ResolvedColumn } from './model';

export interface CellDetailInfo {
  /** 1-based absolute row number. */
  row: number;
  column: ResolvedColumn;
  value: CellValue;
}

export interface CellDetailProps {
  info: CellDetailInfo;
  onClose: () => void;
  onToast: (kind: ToastKind, title: string, message?: string) => void;
}

function familyLabel(family: ColumnTypeFamily): string {
  switch (family) {
    case 'number': return 'Number';
    case 'temporal': return 'Date/time';
    case 'boolean': return 'Boolean';
    case 'string': return 'Text';
    default: return 'Other';
  }
}

export function CellDetail({ info, onClose, onToast }: CellDetailProps) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const restoreFocusRef = useRef<Element | null>(null);
  const { row, column, value } = info;
  const presentation = presentCell(value, column.family);
  const charCount = Array.from(presentation.copyText).length;

  const handleCopy = useCallback(async () => {
    if (presentation.kind === 'null') return;
    const ok = await copyToClipboard(presentation.copyText);
    if (ok) {
      setCopied(true);
      onToast('success', 'Full value copied', charCount + (charCount === 1 ? ' character' : ' characters') + ' copied to clipboard.');
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        setCopied(false);
      }, 1800);
    } else {
      onToast('error', 'Copy failed', 'The browser denied clipboard access. Select the text in the detail pane and copy it manually.');
    }
  }, [charCount, onToast, presentation.copyText, presentation.kind]);

  useEffect(() => {
    restoreFocusRef.current = typeof document !== 'undefined' ? document.activeElement : null;
    const previousOverflow = document.body.style.overflow;
    closeButtonRef.current?.focus({ preventScroll: true });
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    document.addEventListener('keydown', handleKeyDown, true);
    return () => {
      document.removeEventListener('keydown', handleKeyDown, true);
      document.body.style.overflow = previousOverflow;
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      const restore = restoreFocusRef.current;
      if (restore instanceof HTMLElement && restore.isConnected) {
        window.requestAnimationFrame(() => restore.focus({ preventScroll: true }));
      }
    };
  }, [onClose]);

  // A different cell was selected while the drawer stays open: reset the copied state.
  useEffect(() => {
    setCopied(false);
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, [row, column.name, presentation.copyText]);

  if (typeof document === 'undefined') return null;

  const detailText = presentation.kind === 'null'
    ? 'NULL'
    : presentation.kind === 'empty'
      ? '(empty string)'
      : presentation.display;
  const metaText = presentation.kind === 'null'
    ? 'Null · nothing to copy'
    : presentation.kind === 'empty'
      ? 'Empty string · 0 characters'
      : presentation.kind === 'boolean'
        ? 'Boolean'
        : charCount + (charCount === 1 ? ' character' : ' characters');

  return createPortal(
    <div
      className="tbl-drawer-backdrop"
      data-testid="cell-detail-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <aside
        className="tbl-drawer"
        role="dialog"
        aria-modal="true"
        aria-labelledby="tbl-detail-title"
        data-testid="cell-detail"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="tbl-drawer-head">
          <div className="tbl-drawer-head-main">
            <span className="eyebrow">Cell detail</span>
            <h2 className="tbl-drawer-title" id="tbl-detail-title" title={column.name}>{column.name}</h2>
            <div className="tbl-drawer-meta">
              <span className="badge badge-forest">{familyLabel(column.family)}</span>
              <span className="badge badge-muted tbl-mono-badge" title={column.type}>{column.type}</span>
              <span className="tbl-drawer-rowinfo">Row {formatCount(row)} · Column {column.index + 1}</span>
            </div>
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            className="tbl-iconbtn tbl-drawer-close"
            aria-label="Close cell detail"
            onClick={onClose}
          >
            <X size={16} aria-hidden="true" />
          </button>
        </header>

        <div className="tbl-drawer-body">
          <div className="tbl-drawer-label">
            <span>Full value</span>
            <span className="tbl-drawer-charcount">{metaText}</span>
          </div>
          <pre
            className={'tbl-detail-value' + (presentation.kind === 'null' ? ' is-null' : '')}
            data-testid="cell-detail-value"
            tabIndex={0}
          >
            {detailText}
          </pre>
          <div className="tbl-drawer-tip">
            <PanelRight size={13} aria-hidden="true" />
            <span>
              {presentation.kind === 'null'
                ? 'This cell is NULL, so there is nothing to copy. Use the “is empty” / “is not empty” filters in the column menu to find rows like this.'
                : 'Long values keep their line breaks and spaces. Scroll the text area above to read them, or select the text and copy manually.'}
            </span>
          </div>
        </div>

        <footer className="tbl-drawer-foot">
          <button
            type="button"
            className={'btn btn-primary tbl-drawer-copy' + (copied ? ' is-copied' : '')}
            data-testid="cell-detail-copy"
            onClick={handleCopy}
            disabled={presentation.kind === 'null'}
          >
            {copied ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}
            {presentation.kind === 'null' ? 'Nothing to copy' : copied ? 'Full value copied' : 'Copy full value'}
          </button>
          <span className="tbl-drawer-esc"><kbd>Esc</kbd> to close</span>
        </footer>
      </aside>
    </div>,
    document.body,
  );
}

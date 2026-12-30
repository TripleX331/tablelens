import { ArrowRight, Braces, CircleX, Database, ListFilter, RotateCcw, SearchX } from 'lucide-react';

export function TableTopBar() {
  return <div className="tbl-topbar" aria-hidden="true" />;
}

export interface TableSkeletonProps {
  label?: string;
  hint?: string;
}

const SKELETON_COLUMNS = [56, 148, 136, 176, 128, 196, 120, 164, 146, 188, 126];

export function TableSkeleton({ label = 'Preparing data preview…', hint = 'Working out row counts, column structure, and the first data window' }: TableSkeletonProps) {
  return (
    <div className="tbl-skeleton" data-testid="table-skeleton" aria-busy="true" aria-live="polite">
      <TableTopBar />
      <div className="tbl-skeleton-head" aria-hidden="true">
        {SKELETON_COLUMNS.map((width, index) => (
          <div className="tbl-skeleton-th" key={index} style={{ width }}>
            {index > 0 ? <span className="skeleton tbl-sk-bar" style={{ width: index % 3 === 0 ? '58%' : '72%', height: 9 }} /> : <span className="skeleton tbl-sk-bar" style={{ width: 12, height: 9 }} />}
          </div>
        ))}
      </div>
      <div className="tbl-skeleton-body" aria-hidden="true">
        {Array.from({ length: 12 }).map((_, rowIndex) => (
          <div className={'tbl-skeleton-row' + (rowIndex % 2 === 1 ? ' is-alt' : '')} key={rowIndex}>
            {SKELETON_COLUMNS.map((width, colIndex) => (
              <div className="tbl-skeleton-td" key={colIndex} style={{ width }}>
                {colIndex === 0
                  ? <span className="skeleton tbl-sk-bar" style={{ width: 16, height: 8 }} />
                  : <span className="skeleton tbl-sk-bar" style={{ width: [62, 48, 74, 40, 56, 68, 44, 60][(rowIndex * 3 + colIndex * 5) % 8] + '%', height: 8 }} />}
              </div>
            ))}
          </div>
        ))}
      </div>
      <div className="tbl-skeleton-fade" aria-hidden="true" />
      <div className="tbl-skeleton-pill" role="status">
        <span className="spinner" aria-hidden="true" />
        <span className="tbl-skeleton-pill-text">
          <strong>{label}</strong>
          <small>{hint}</small>
        </span>
      </div>
    </div>
  );
}

export interface TableErrorStateProps {
  error: string;
  customSql: string | null;
  onRetry: () => void;
  onRestoreSql: () => void;
  onGoClean: () => void;
}

export function TableErrorState({ error, customSql, onRetry, onRestoreSql, onGoClean }: TableErrorStateProps) {
  return (
    <div className="tbl-state tbl-state--error" data-testid="table-error" role="alert">
      <div className="tbl-state-icon tbl-state-icon--error" aria-hidden="true">
        <CircleX size={26} strokeWidth={1.9} />
      </div>
      <h2 className="tbl-state-title">That query didn't go through.</h2>
      <p className="tbl-state-desc">
        {customSql
          ? 'The engine rejected the current manual SQL. Restore the auto-generated SQL, or fix the manual SQL and apply it again.'
          : 'The engine reported an error. The raw error message is kept below — expand it to copy for troubleshooting, or just retry.'}
      </p>
      <div className="tbl-state-actions">
        {customSql ? (
          <>
            <button type="button" className="btn btn-primary btn-sm" data-testid="table-restore-sql" onClick={onRestoreSql}>
              <Braces size={14} aria-hidden="true" /> Restore auto-generated SQL
            </button>
            <button type="button" className="btn btn-outline btn-sm" data-testid="table-error-retry" onClick={onRetry}>
              <RotateCcw size={14} aria-hidden="true" /> Retry
            </button>
          </>
        ) : (
          <>
            <button type="button" className="btn btn-primary btn-sm" data-testid="table-error-retry" onClick={onRetry}>
              <RotateCcw size={14} aria-hidden="true" /> Retry
            </button>
            <button type="button" className="btn btn-outline btn-sm" onClick={onGoClean}>
              Go to Clean <ArrowRight size={14} aria-hidden="true" />
            </button>
          </>
        )}
      </div>
      <details className="tbl-error-details" data-testid="table-error-detail">
        <summary>
          <span>Raw error message</span>
          <span className="tbl-error-details-hint">Click to expand / collapse</span>
        </summary>
        <pre className="tbl-error-raw" data-testid="table-error-raw" tabIndex={0}>{error || 'Unknown error'}</pre>
      </details>
    </div>
  );
}

export interface TableEmptyStateProps {
  hasViewState: boolean;
  customSql: string | null;
  onClearView: () => void;
  onRestoreSql: () => void;
  onGoClean: () => void;
}

export function TableEmptyState({ hasViewState, customSql, onClearView, onRestoreSql, onGoClean }: TableEmptyStateProps) {
  const hasAnyAction = hasViewState || Boolean(customSql);
  return (
    <div className="tbl-state tbl-state--empty" data-testid="table-empty">
      <div className="tbl-state-icon tbl-state-icon--empty" aria-hidden="true">
        <SearchX size={26} strokeWidth={1.9} />
      </div>
      <span className="eyebrow no-line tbl-state-eyebrow">0 rows in this view</span>
      <h2 className="tbl-state-title">No rows to preview under the current conditions.</h2>
      <p className="tbl-state-desc">
        {customSql
          ? 'This manual SQL or its filters returned no rows. Restore the auto-generated SQL to see what the cleaning pipeline currently produces.'
          : hasViewState
            ? 'Try removing some quick filters or clearing the sort. If the cleaning pipeline filtered out every row, adjust the steps in Clean.'
            : 'The dataset has no data rows, or the current cleaning steps filtered out every record. Go back to Clean to adjust the steps, or import the file again.'}
      </p>
      <div className="tbl-state-actions">
        {customSql ? (
          <button type="button" className="btn btn-primary btn-sm" data-testid="table-empty-restore" onClick={onRestoreSql}>
            <Braces size={14} aria-hidden="true" /> Restore auto-generated SQL
          </button>
        ) : null}
        {hasViewState ? (
          <button
            type="button"
            className={'btn btn-sm ' + (customSql ? 'btn-outline' : 'btn-primary')}
            data-testid="table-empty-clear"
            onClick={onClearView}
          >
            <ListFilter size={14} aria-hidden="true" /> Clear filters and sort
          </button>
        ) : null}
        {!hasAnyAction ? (
          <button type="button" className="btn btn-primary btn-sm" data-testid="table-empty-clean" onClick={onGoClean}>
            Go to Clean <ArrowRight size={14} aria-hidden="true" />
          </button>
        ) : (
          <button type="button" className="btn btn-outline btn-sm" onClick={onGoClean}>
            Go to Clean <ArrowRight size={14} aria-hidden="true" />
          </button>
        )}
      </div>
      <div className="tbl-state-foot">
        <span className="tbl-state-foot-dot" aria-hidden="true" />
        Note: sorting and filtering only change the preview — the original file is untouched.
      </div>
    </div>
  );
}

export interface NoDatasetStateProps {
  onImport: () => void;
}

export function NoDatasetState({ onImport }: NoDatasetStateProps) {
  return (
    <div className="tbl-state tbl-state--empty" data-testid="table-no-dataset">
      <div className="tbl-state-icon tbl-state-icon--empty" aria-hidden="true">
        <Database size={26} strokeWidth={1.9} />
      </div>
      <span className="eyebrow no-line tbl-state-eyebrow">No dataset yet</span>
      <h2 className="tbl-state-title">No dataset to preview yet.</h2>
      <p className="tbl-state-desc">Import a CSV, Parquet, JSONL, or Excel file and the preview will appear here. Files stay in your browser the whole time — nothing is uploaded.</p>
      <div className="tbl-state-actions">
        <button type="button" className="btn btn-primary btn-sm" data-testid="table-import" onClick={onImport}>
          Import new data <ArrowRight size={14} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

export interface NoColumnsNoticeProps {
  onRetry: () => void;
}

export function NoColumnsNotice({ onRetry }: NoColumnsNoticeProps) {
  return (
    <div className="tbl-state" data-testid="table-notice" role="status">
      <div className="tbl-state-icon tbl-state-icon--empty" aria-hidden="true">
        <CircleX size={26} strokeWidth={1.9} />
      </div>
      <h2 className="tbl-state-title">Couldn't load the column structure.</h2>
      <p className="tbl-state-desc">The query may have been interrupted or returned an empty structure. Try again; if it keeps happening, check the steps or manual SQL in Clean.</p>
      <div className="tbl-state-actions">
        <button type="button" className="btn btn-primary btn-sm" onClick={onRetry}>
          <RotateCcw size={14} aria-hidden="true" /> Retry
        </button>
      </div>
    </div>
  );
}

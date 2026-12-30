import { useMemo } from 'react';
import type { RefObject } from 'react';
import { AlertTriangle, Check, ChevronRight, FileSearch, Search, X } from 'lucide-react';
import type { ColumnMeta, ColumnProfile } from '../../types';
import { getColumnSignals } from './scoring';
import {
  formatCount, formatInt, formatRate, kindFromType, kindLabel, missingBarWidth,
} from './format';

export type ColumnFilter = 'all' | 'signals';

export interface ColumnListProps {
  columns: ColumnMeta[];
  order: string[];
  profiles: Record<string, ColumnProfile>;
  selectedColumn: string | null;
  rowCount: number;
  loading: boolean;
  search: string;
  onSearchChange: (value: string) => void;
  filter: ColumnFilter;
  onFilterChange: (filter: ColumnFilter) => void;
  onSelect: (column: string) => void;
  bodyRef: RefObject<HTMLDivElement | null>;
  pulseColumn: string | null;
  totalColumns: number;
  completedColumns: number;
  failedColumns: number;
}

export function ColumnList({
  columns, order, profiles, selectedColumn, rowCount, loading,
  search, onSearchChange, filter, onFilterChange, onSelect, bodyRef, pulseColumn,
  totalColumns, completedColumns, failedColumns,
}: ColumnListProps) {
  const metaByName = useMemo(() => {
    const map = new Map<string, ColumnMeta>();
    for (const column of columns) map.set(column.name, column);
    return map;
  }, [columns]);

  const rows = useMemo(() => {
    return order.map((name) => {
      const meta = metaByName.get(name) ?? { name, type: '' };
      const profile = profiles[name];
      const signals = profile ? getColumnSignals(profile, rowCount) : [];
      return { name, meta, profile, signals };
    });
  }, [order, metaByName, profiles, rowCount]);

  const signalCount = rows.filter((row) => row.profile && !row.profile.error && row.signals.length > 0).length;
  const query = search.trim().toLowerCase();
  const visible = rows.filter((row) => {
    if (query) {
      const haystack = (row.name + ' ' + (row.meta.type || '')).toLowerCase();
      if (!haystack.includes(query)) return false;
    }
    if (filter === 'signals' && !(row.profile && row.signals.length > 0)) return false;
    return true;
  });

  return (
    <aside className="card profile-col-panel" aria-label="Column list">
      <div className="profile-col-head">
        <div className="profile-col-head-top">
          <div>
            <span className="profile-panel-kicker">COLUMNS</span>
            <h2 className="profile-panel-title">
              Column list
              <span className="profile-panel-count">{formatCount(totalColumns)}</span>
            </h2>
          </div>
          <span
            className={`profile-col-progress ${loading ? 'is-loading' : ''}`}
            title={`${completedColumns} of ${totalColumns} columns complete${failedColumns > 0 ? ` · ${failedColumns} failed` : ''}`}
          >
            {loading ? <span className="spinner" aria-hidden="true" /> : <Check size={12} aria-hidden="true" />}
            <span className="mono">{completedColumns} / {totalColumns}</span>
          </span>
        </div>

        <div className="profile-col-tools">
          <label className="profile-search">
            <Search size={14} aria-hidden="true" />
            <input
              type="search"
              value={search}
              onChange={(event) => onSearchChange(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape') onSearchChange('');
              }}
              placeholder="Search columns or types…"
              aria-label="Search columns"
              data-testid="profile-column-search"
              autoComplete="off"
              spellCheck={false}
            />
            {search ? (
              <button type="button" className="profile-search-clear" onClick={() => onSearchChange('')} aria-label="Clear search" title="Clear search">
                <X size={12} aria-hidden="true" />
              </button>
            ) : null}
          </label>
          <div className="profile-col-filters" role="group" aria-label="Filter columns">
            <button
              type="button"
              className={`profile-filter-btn ${filter === 'all' ? 'is-active' : ''}`}
              aria-pressed={filter === 'all'}
              onClick={() => onFilterChange('all')}
            >
              All <span className="mono">{rows.length}</span>
            </button>
            <button
              type="button"
              className={`profile-filter-btn ${filter === 'signals' ? 'is-active' : ''}`}
              aria-pressed={filter === 'signals'}
              onClick={() => onFilterChange('signals')}
              title="Show only columns with missing, empty, outlier, constant, or failed signals"
            >
              With signals <span className="mono">{signalCount}</span>
            </button>
          </div>
        </div>
      </div>

      <div className="profile-col-list" ref={bodyRef} data-testid="profile-column-list">
        {visible.length === 0 ? (
          <div className="profile-col-empty">
            <span className="profile-col-empty-icon"><FileSearch size={20} strokeWidth={1.7} /></span>
            <strong>{rows.length === 0 ? 'No columns to profile' : query ? 'No matching columns' : 'No columns with signals yet'}</strong>
            <span>
              {rows.length === 0
                ? 'No columns were parsed from the raw imported table.'
                : query
                  ? 'Try a different keyword, or clear the search to see all columns.'
                  : 'The scan is still running, or switch to All to see every column.'}
            </span>
            {query ? (
              <button type="button" className="profile-link-btn" onClick={() => onSearchChange('')}>Clear search</button>
            ) : filter === 'signals' ? (
              <button type="button" className="profile-link-btn" onClick={() => onFilterChange('all')}>View all columns</button>
            ) : null}
          </div>
        ) : (
          visible.map((row) => {
            const { name, meta, profile, signals } = row;
            const pending = !profile;
            const failed = Boolean(profile?.error);
            const kind = profile?.kind ?? kindFromType(meta.type);
            const selected = selectedColumn === name;
            const pulsing = pulseColumn === name;
            const rowClass = [
              'profile-col-row',
              selected ? 'is-selected' : '',
              pending ? 'is-pending' : '',
              failed ? 'is-failed' : '',
              pulsing ? 'is-pulsing' : '',
            ].filter(Boolean).join(' ');

            return (
              <button
                key={name}
                type="button"
                className={rowClass}
                data-testid="profile-column-row"
                data-column={name}
                data-status={pending ? 'pending' : failed ? 'error' : 'done'}
                data-selected={selected ? 'true' : undefined}
                aria-current={selected ? 'true' : undefined}
                onClick={() => onSelect(name)}
                title={`${name} · ${meta.type || 'Unknown type'}`}
              >
                <span className="profile-col-row-top">
                  <span className="profile-col-name mono">{name}</span>
                  <span className={`profile-kind-tag profile-kind-tag--${kind}`}>{kindLabel(kind, true)}</span>
                </span>

                {pending ? (
                  <span className="profile-col-row-pending" aria-label="Scanning this column">
                    <span className="profile-col-sk-meta">
                      <span className="skeleton profile-col-sk-bar" />
                      <span className="skeleton profile-col-sk-text" />
                      <span className="skeleton profile-col-sk-text profile-col-sk-text--short" />
                    </span>
                    <span className="profile-col-pending-label"><span className="spinner" aria-hidden="true" /> Waiting to scan</span>
                  </span>
                ) : failed ? (
                  <span className="profile-col-row-foot">
                    <span className="profile-col-failed-label"><AlertTriangle size={12} aria-hidden="true" /> Profile failed · click for details</span>
                    <ChevronRight size={13} className="profile-col-chevron" aria-hidden="true" />
                  </span>
                ) : (
                  <>
                    <span className="profile-col-row-meta">
                      <span className="profile-col-missing">
                        <span className="profile-col-bar" aria-hidden="true">
                          <span
                            className={`profile-col-bar-fill ${profile.nullRate >= 0.3 ? 'is-high' : profile.nullRate > 0 ? 'is-some' : 'is-none'}`}
                            style={{ width: `${missingBarWidth(profile.nullRate)}%` }}
                          />
                        </span>
                        <span className="profile-col-null mono">{formatRate(profile.nullRate)}</span>
                      </span>
                      <span className="profile-col-uniq" title={`${formatInt(profile.distinctCount)} unique ${profile.distinctCount === 1 ? 'value' : 'values'}`}>
                        {formatCount(profile.distinctCount)} unique
                      </span>
                    </span>
                    <span className="profile-col-row-foot">
                      <span className="profile-col-signals">
                        {signals.length > 0 ? (
                          <>
                            {signals.slice(0, 3).map((signal) => (
                              <span key={signal.key} className={`profile-signal-dot profile-signal-dot--${signal.tone}`} title={signal.title} aria-hidden="true" />
                            ))}
                            <span className="profile-signal-text">{signals.map((signal) => signal.label).join(' / ')}</span>
                          </>
                        ) : (
                          <>
                            <Check size={11} className="profile-col-calm-icon" aria-hidden="true" />
                            <span className="profile-signal-text profile-signal-text--calm">No issue signals</span>
                          </>
                        )}
                      </span>
                      <ChevronRight size={13} className="profile-col-chevron" aria-hidden="true" />
                    </span>
                  </>
                )}
              </button>
            );
          })
        )}
      </div>

      <div className="profile-col-foot">
        <span className="profile-col-foot-dot" aria-hidden="true" />
        <span>Shown in raw column order — each row updates as its column finishes</span>
      </div>
    </aside>
  );
}

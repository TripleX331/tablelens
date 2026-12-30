import { useMemo } from 'react';
import { ChevronRight } from 'lucide-react';
import type { ColumnMeta, ColumnProfile } from '../../types';
import { Sparkline } from './Histogram';
import { getColumnSignals, type ColumnSignal } from './scoring';
import {
  formatCount, formatInt, formatNumber, formatRate, formatRawValue,
  kindFromType, kindLabel, missingBarWidth, rawTitle,
} from './format';

export interface AllColumnsTableProps {
  columns: ColumnMeta[];
  order: string[];
  profiles: Record<string, ColumnProfile>;
  rowCount: number;
  selectedColumn: string | null;
  loading: boolean;
  onSelect: (column: string) => void;
}

function medianCell(profile: ColumnProfile): { text: string; title: string } {
  const label = profile.quartileLabels?.[1];
  if (label) return { text: label, title: label };
  if (profile.median != null) return { text: formatNumber(profile.median), title: String(profile.median) };
  return { text: '—', title: 'No median data' };
}

function quartileCell(profile: ColumnProfile): { text: string; title: string; muted: boolean } {
  const labels = profile.quartileLabels;
  if (labels && labels.length === 3) {
    return { text: `${labels[0]} · ${labels[2]}`, title: `Q1 ${labels[0]} · Q3 ${labels[2]}`, muted: false };
  }
  if (profile.q1 != null && profile.q3 != null) {
    const q1 = formatNumber(profile.q1);
    const q3 = formatNumber(profile.q3);
    return { text: `${q1} · ${q3}`, title: `Q1 ${q1} · Q3 ${q3}`, muted: false };
  }
  return { text: '—', title: 'Quartiles are not calculated for this column', muted: true };
}

function StatusBadges({ signals }: { signals: ColumnSignal[] }) {
  if (signals.length === 0) {
    return <span className="profile-status-pill profile-status-pill--good">Normal</span>;
  }
  const shown = signals.slice(0, 2);
  const rest = signals.slice(2);
  return (
    <span className="profile-status-badges">
      {shown.map((signal) => (
        <span key={signal.key} className={`profile-status-pill profile-status-pill--${signal.tone}`} title={signal.title}>
          {signal.label}
        </span>
      ))}
      {rest.length > 0 ? (
        <span className="profile-status-pill profile-status-pill--muted" title={rest.map((s) => s.label).join(' / ')}>
          +{rest.length}
        </span>
      ) : null}
    </span>
  );
}

export function AllColumnsTable({
  columns, order, profiles, rowCount, selectedColumn, loading, onSelect,
}: AllColumnsTableProps) {
  const metaByName = useMemo(() => {
    const map = new Map<string, ColumnMeta>();
    for (const column of columns) map.set(column.name, column);
    return map;
  }, [columns]);

  const rows = useMemo(() => order.map((name) => {
    const meta = metaByName.get(name) ?? { name, type: '' };
    const profile = profiles[name];
    const signals = profile ? getColumnSignals(profile, rowCount) : [];
    return { name, meta, profile, signals };
  }), [order, metaByName, profiles, rowCount]);

  const normalCount = rows.filter((r) => r.profile && !r.profile.error && r.signals.length === 0).length;
  const flaggedCount = rows.filter((r) => r.profile && !r.profile.error && r.signals.length > 0).length;
  const failedCount = rows.filter((r) => r.profile?.error).length;
  const pendingCount = rows.filter((r) => !r.profile).length;

  return (
    <section className="card profile-all-card" aria-label="All column details">
      <div className="profile-all-head">
        <div className="profile-all-head-copy">
          <span className="profile-panel-kicker">ALL COLUMNS</span>
          <h2 className="profile-all-title">All column details</h2>
          <p className="profile-all-sub">
            One row per column, comparing rows, missing rate, unique values, min / max, median, Q1 · Q3, and a mini distribution chart. Click any row to jump back to that column's details.
          </p>
        </div>
        <div className="profile-all-legend" aria-label="Status summary">
          <span className="profile-legend-pill"><i className="profile-legend-dot is-good" aria-hidden="true" />Normal <b className="mono">{normalCount}</b></span>
          <span className="profile-legend-pill"><i className="profile-legend-dot is-warn" aria-hidden="true" />With signals <b className="mono">{flaggedCount}</b></span>
          <span className="profile-legend-pill"><i className="profile-legend-dot is-bad" aria-hidden="true" />Failed <b className="mono">{failedCount}</b></span>
          {pendingCount > 0 ? (
            <span className="profile-legend-pill"><i className="profile-legend-dot is-pending" aria-hidden="true" />Pending <b className="mono">{pendingCount}</b></span>
          ) : null}
        </div>
      </div>

      {rows.length === 0 ? (
        <div className="profile-all-empty">No columns to list.</div>
      ) : (
        <div className="profile-table-scroll">
          <table className="profile-all-table" data-testid="profile-all-columns-table">
            <thead>
              <tr>
                <th scope="col" className="profile-th-col">Column</th>
                <th scope="col">Type</th>
                <th scope="col" className="is-num">Rows</th>
                <th scope="col">Missing rate</th>
                <th scope="col" className="is-num">Unique values</th>
                <th scope="col">Min</th>
                <th scope="col">Max</th>
                <th scope="col">Median</th>
                <th scope="col">Q1 · Q3</th>
                <th scope="col">Distribution</th>
                <th scope="col">Status</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ name, meta, profile, signals }) => {
                const pending = !profile;
                const failed = Boolean(profile?.error);
                const selected = selectedColumn === name;
                const statusKey = pending ? 'pending' : failed ? 'error' : 'done';
                const kind = profile?.kind ?? kindFromType(meta.type);
                const typeText = profile?.type || meta.type || '—';
                const median = profile && !failed ? medianCell(profile) : null;
                const quartile = profile && !failed ? quartileCell(profile) : null;
                const rowClass = [
                  'profile-all-row',
                  selected ? 'is-selected' : '',
                  pending ? 'is-pending' : '',
                  failed ? 'is-failed' : '',
                ].filter(Boolean).join(' ');
                return (
                  <tr
                    key={name}
                    className={rowClass}
                    data-testid="profile-all-column-row"
                    data-column={name}
                    data-status={statusKey}
                    data-selected={selected ? 'true' : undefined}
                    onClick={() => onSelect(name)}
                  >
                    <td className="profile-td-col">
                      <button
                        type="button"
                        className="profile-col-link mono"
                        onClick={(event) => {
                          event.stopPropagation();
                          onSelect(name);
                        }}
                        title={`View details for “${name}”`}
                      >
                        <span className="profile-col-link-text">{name}</span>
                        {selected ? <ChevronRight size={12} aria-hidden="true" /> : null}
                      </button>
                    </td>
                    <td>
                      <span className={`profile-td-type mono ${kind === 'numeric' ? 'is-num' : ''}`} title={`${typeText} · ${kindLabel(kind)}`}>
                        {typeText}
                      </span>
                    </td>
                    <td className="is-num mono">{profile ? formatInt(profile.rowCount || rowCount) : '—'}</td>
                    <td>
                      {pending ? (
                        <span className="skeleton profile-td-sk profile-td-sk--bar" aria-hidden="true" />
                      ) : failed ? (
                        <span className="profile-td-muted">—</span>
                      ) : (
                        <span className="profile-td-missing">
                          <span className="profile-td-missing-bar" aria-hidden="true">
                            <span
                              className={`profile-col-bar-fill ${profile.nullRate >= 0.3 ? 'is-high' : profile.nullRate > 0 ? 'is-some' : 'is-none'}`}
                              style={{ width: `${missingBarWidth(profile.nullRate)}%` }}
                            />
                          </span>
                          <span className={`mono ${profile.nullRate >= 0.3 ? 'is-high' : ''}`}>{formatRate(profile.nullRate)}</span>
                        </span>
                      )}
                    </td>
                    <td className="is-num mono">
                      {pending ? <span className="skeleton profile-td-sk profile-td-sk--sm" aria-hidden="true" /> : failed ? '—' : formatInt(profile.distinctCount)}
                    </td>
                    <td>
                      {pending ? (
                        <span className="skeleton profile-td-sk profile-td-sk--sm" aria-hidden="true" />
                      ) : (
                        <span className={`profile-td-text mono ${!profile || profile.min == null ? 'is-muted' : ''}`} title={profile ? rawTitle(profile.min) : undefined}>
                          {profile ? formatRawValue(profile.min) : '—'}
                        </span>
                      )}
                    </td>
                    <td>
                      {pending ? (
                        <span className="skeleton profile-td-sk profile-td-sk--sm" aria-hidden="true" />
                      ) : (
                        <span className={`profile-td-text mono ${!profile || profile.max == null ? 'is-muted' : ''}`} title={profile ? rawTitle(profile.max) : undefined}>
                          {profile ? formatRawValue(profile.max) : '—'}
                        </span>
                      )}
                    </td>
                    <td>
                      {pending ? (
                        <span className="skeleton profile-td-sk profile-td-sk--sm" aria-hidden="true" />
                      ) : median ? (
                        <span className={`profile-td-text mono ${median.text === '—' ? 'is-muted' : ''}`} title={median.title}>{median.text}</span>
                      ) : (
                        <span className="profile-td-text mono is-muted">—</span>
                      )}
                    </td>
                    <td>
                      {pending ? (
                        <span className="skeleton profile-td-sk profile-td-sk--bar" aria-hidden="true" />
                      ) : quartile ? (
                        <span className={`profile-td-text mono ${quartile.muted ? 'is-muted' : ''}`} title={quartile.title}>{quartile.text}</span>
                      ) : (
                        <span className="profile-td-text mono is-muted">—</span>
                      )}
                    </td>
                    <td>
                      {pending ? (
                        <span className="skeleton profile-td-sk profile-td-sk--spark" aria-hidden="true" />
                      ) : failed ? (
                        <span className="profile-td-muted">—</span>
                      ) : (
                        <Sparkline profile={profile} rowCount={rowCount} />
                      )}
                    </td>
                    <td>
                      {pending ? (
                        <span className="profile-status-pill profile-status-pill--pending">Pending</span>
                      ) : failed ? (
                        <span className="profile-status-pill profile-status-pill--red" title={profile?.error}>Failed</span>
                      ) : (
                        <StatusBadges signals={signals} />
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

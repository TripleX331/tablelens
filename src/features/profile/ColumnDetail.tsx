import { useEffect, useRef, useState } from 'react';
import type { ReactNode, RefObject } from 'react';
import {
  AlertTriangle, ArrowLeft, ArrowRight, Check, Copy, Info, RotateCcw, Rows3, TriangleAlert,
} from 'lucide-react';
import type { ColumnMeta, ColumnProfile } from '../../types';
import { useAppStore } from '../../store/useAppStore';
import { buildHistogramView, buildQuartilePositions, hasQuartileSummary } from './charts';
import {
  HistogramChart, HistogramEmpty, TopValueBars,
} from './Histogram';
import {
  formatCount, formatInt, formatNumber, formatRate, formatRawValue,
  kindFromType, kindLabel, missingBarWidth, rawTitle,
} from './format';
import { getColumnSignals } from './scoring';

export interface ColumnDetailProps {
  meta: ColumnMeta | null;
  profile: ColumnProfile | undefined;
  index: number;
  total: number;
  rowCount: number;
  loading: boolean;
  pulse: boolean;
  detailRef: RefObject<HTMLElement | null>;
  onRetry: () => void;
  onNavigate: (delta: -1 | 1) => void;
  canPrev: boolean;
  canNext: boolean;
}

interface Advice {
  key: string;
  tone: 'amber' | 'coral' | 'blue';
  text: string;
}

export function ColumnDetail({
  meta, profile, index, total, rowCount, loading, pulse, detailRef,
  onRetry, onNavigate, canPrev, canNext,
}: ColumnDetailProps) {
  const pushToast = useAppStore((state) => state.pushToast);
  const [copied, setCopied] = useState(false);
  const copyTimer = useRef<number | null>(null);
  const name = meta?.name ?? '';

  useEffect(() => {
    setCopied(false);
  }, [name]);

  useEffect(() => () => {
    if (copyTimer.current != null) window.clearTimeout(copyTimer.current);
  }, []);

  const handleCopy = async () => {
    if (!name) return;
    try {
      if (!navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') {
        throw new Error('clipboard unavailable');
      }
      await navigator.clipboard.writeText(name);
      setCopied(true);
      pushToast('success', 'Column name copied', name);
      if (copyTimer.current != null) window.clearTimeout(copyTimer.current);
      copyTimer.current = window.setTimeout(() => setCopied(false), 1600);
    } catch {
      pushToast('warning', "Couldn't copy column name", 'Select the column name and copy it manually.');
    }
  };

  const kind = profile?.kind ?? (meta ? kindFromType(meta.type) : 'other');
  const typeText = profile?.type || meta?.type || 'Unknown type';
  const displayRowCount = profile?.rowCount ?? rowCount;
  const signals = profile && !profile.error ? getColumnSignals(profile, rowCount) : [];
  const status = !meta ? 'empty' : !profile ? 'pending' : profile.error ? 'error' : 'done';

  let body: ReactNode;

  if (!meta) {
    body = (
      <div className="profile-detail-blank">
        <span className="profile-detail-blank-icon"><Rows3 size={24} strokeWidth={1.6} /></span>
        <strong>Select a column on the left to see details</strong>
        <span>The column list fills in as the scan runs. Pick any column to see missing values, distribution, quartiles, and top values.</span>
      </div>
    );
  } else if (!profile) {
    body = loading ? (
      <div className="profile-detail-pending" data-testid="profile-detail-pending" aria-live="polite">
        <div className="profile-pending-note">
          <span className="spinner" aria-hidden="true" />
          <span>Computing missing values, distribution, and quartiles for “{name}”…</span>
        </div>
        <div className="profile-pending-stats" aria-hidden="true">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="profile-pending-stat">
              <span className="skeleton profile-sk-line profile-sk-line--sm" />
              <span className="skeleton profile-sk-line profile-sk-line--lg" />
              <span className="skeleton profile-sk-line profile-sk-line--md" />
            </div>
          ))}
        </div>
        <div className="profile-pending-chart" aria-hidden="true">
          <span className="skeleton profile-sk-chart" />
        </div>
        <div className="profile-pending-lines" aria-hidden="true">
          <span className="skeleton profile-sk-line profile-sk-line--md" />
          <span className="skeleton profile-sk-line profile-sk-line--lg" />
          <span className="skeleton profile-sk-line profile-sk-line--md" />
        </div>
      </div>
    ) : (
      <div className="profile-column-error" data-testid="profile-column-error" role="alert">
        <span className="profile-column-error-icon"><TriangleAlert size={24} /></span>
        <div className="profile-column-error-body">
          <h3>This column has not finished profiling</h3>
          <p className="profile-column-error-note">The scan may have been interrupted or the result is missing. Re-run profile to try again.</p>
          <button type="button" className="btn btn-outline btn-sm" onClick={onRetry}>
            <RotateCcw size={13} aria-hidden="true" /> Re-run profile
          </button>
        </div>
      </div>
    );
  } else if (profile.error) {
    body = (
      <div className="profile-column-error" data-testid="profile-column-error" role="alert">
        <span className="profile-column-error-icon"><TriangleAlert size={24} /></span>
        <div className="profile-column-error-body">
          <h3>Profiling failed for this column</h3>
          <p className="profile-column-error-msg">{profile.error}</p>
          <p className="profile-column-error-note">Results for other columns are unaffected. Re-run profile to try again.</p>
          <button type="button" className="btn btn-outline btn-sm" onClick={onRetry}>
            <RotateCcw size={13} aria-hidden="true" /> Re-run profile
          </button>
        </div>
      </div>
    );
  } else {
    const totalRows = profile.rowCount > 0 ? profile.rowCount : rowCount;
    const outlierCount = profile.outlierCount;
    const outlierRate = outlierCount != null && totalRows > 0 ? outlierCount / totalRows : null;
    const shareBase = profile.nonNullCount > 0 ? profile.nonNullCount : totalRows;
    const labels = profile.quartileLabels;
    const hasQuartiles = hasQuartileSummary(profile);
    const positions = buildQuartilePositions(profile);
    const view = buildHistogramView(profile, rowCount);
    const hasHistogram = view.bins.length > 0;
    const topValues = profile.topValues ?? [];
    const plotMin = Math.min(positions.min, positions.max);
    const plotMax = Math.max(positions.min, positions.max);

    const advice: Advice[] = [];
    if (totalRows > 0 && profile.nonNullCount === 0) {
      advice.push({
        key: 'empty',
        tone: 'coral',
        text: `Empty column: none of the ${formatInt(totalRows)} rows has a valid value. You can drop this column in Clean, or check whether the import mapping missed it.`,
      });
    } else if (profile.nullRate >= 0.3) {
      advice.push({
        key: 'missing',
        tone: 'amber',
        text: `High missing rate (${formatRate(profile.nullRate)}): consider filling or dropping this column in Clean.`,
      });
    }
    if (outlierCount != null && outlierCount > 0) {
      advice.push({
        key: 'outlier',
        tone: outlierRate != null && outlierRate > 0.01 ? 'coral' : 'amber',
        text: `Detected ${formatInt(outlierCount)} ${outlierCount === 1 ? 'outlier' : 'outliers'}${outlierRate != null ? ` (${formatRate(outlierRate)})` : ''} by the IQR rule. Check the raw records to confirm whether they are data-entry errors.`,
      });
    }
    if (profile.distinctCount <= 1 && profile.nonNullCount > 0) {
      const topValue = topValues.length > 0 ? formatRawValue(topValues[0].value) : '';
      advice.push({
        key: 'constant',
        tone: 'blue',
        text: `Constant column: only ${profile.distinctCount} distinct ${profile.distinctCount === 1 ? 'value' : 'values'} across the column${topValue ? ` (most common: “${topValue}”)` : ''}. Limited value for analysis.`,
      });
    }

    const medianDisplay = labels?.[1] ?? formatNumber(profile.median);
    const medianTitle = labels?.[1] ?? (profile.median != null ? String(profile.median) : undefined);
    const outlierNote = outlierCount == null
      ? ''
      : outlierCount > 0
        ? `${formatInt(outlierCount)} ${outlierCount === 1 ? 'outlier' : 'outliers'} detected by the IQR rule${outlierRate != null ? ` (${formatRate(outlierRate)})` : ''}.`
        : 'No outliers detected by the IQR rule.';

    const quintileTiles = [
      { key: 'min', label: 'Min', value: formatRawValue(profile.min), title: rawTitle(profile.min), accent: false },
      { key: 'q1', label: 'Q1', value: labels?.[0] ?? formatNumber(profile.q1), title: labels?.[0] ?? (profile.q1 != null ? String(profile.q1) : undefined), accent: false },
      { key: 'median', label: 'Median', value: medianDisplay, title: medianTitle, accent: true },
      { key: 'q3', label: 'Q3', value: labels?.[2] ?? formatNumber(profile.q3), title: labels?.[2] ?? (profile.q3 != null ? String(profile.q3) : undefined), accent: false },
      { key: 'max', label: 'Max', value: formatRawValue(profile.max), title: rawTitle(profile.max), accent: false },
    ];

    body = (
      <>
        {advice.length > 0 ? (
          <div className="profile-advice" data-testid="profile-column-advice">
            {advice.map((item) => (
              <div key={item.key} className={`profile-advice-item profile-advice-item--${item.tone}`}>
                <span className="profile-advice-icon" aria-hidden="true">
                  {item.key === 'constant' ? <Info size={14} /> : <AlertTriangle size={14} />}
                </span>
                <span>{item.text}</span>
              </div>
            ))}
          </div>
        ) : null}

        <div className="profile-stats-grid" data-testid="profile-stats-grid">
          <div className={`profile-stat profile-stat--missing ${profile.nullRate >= 0.3 ? 'is-alert' : ''}`}>
            <div className="profile-stat-head">
              <span className="profile-stat-label">Missing rate</span>
              <span className={`profile-stat-flag ${profile.nullRate === 0 ? 'is-good' : profile.nullRate >= 0.3 ? 'is-bad' : 'is-warn'}`}>
                {profile.nullRate === 0 ? 'Complete' : profile.nullRate >= 0.3 ? 'High missing' : 'Some missing'}
              </span>
            </div>
            <div className="profile-stat-value">{formatRate(profile.nullRate)}</div>
            <div className="profile-stat-bar" aria-hidden="true">
              <span
                className={`profile-stat-bar-fill ${profile.nullRate >= 0.3 ? 'is-high' : profile.nullRate > 0 ? 'is-some' : 'is-none'}`}
                style={{ width: `${missingBarWidth(profile.nullRate)}%` }}
              />
            </div>
            <div className="profile-stat-sub">{formatInt(profile.nullCount)} missing / {formatInt(profile.rowCount)} rows</div>
          </div>

          <div className="profile-stat">
            <span className="profile-stat-label">Unique values</span>
            <span className="profile-stat-value">{formatCount(profile.distinctCount)}</span>
            <span className="profile-stat-sub">{formatInt(profile.distinctCount)} distinct {profile.distinctCount === 1 ? 'value' : 'values'}</span>
          </div>

          <div className="profile-stat">
            <span className="profile-stat-label">Non-null values</span>
            <span className="profile-stat-value">{formatCount(profile.nonNullCount)}</span>
            <span className="profile-stat-sub">Valid values · {formatInt(profile.rowCount)} rows total</span>
          </div>

          <div className="profile-stat">
            <span className="profile-stat-label">Rows</span>
            <span className="profile-stat-value">{formatCount(profile.rowCount)}</span>
            <span className="profile-stat-sub">Raw rows included in stats</span>
          </div>

          {profile.mean != null ? (
            <div className="profile-stat">
              <span className="profile-stat-label">Mean</span>
              <span className="profile-stat-value" title={String(profile.mean)}>{formatNumber(profile.mean)}</span>
              <span className="profile-stat-sub">Arithmetic average</span>
            </div>
          ) : null}

          {medianDisplay !== '—' ? (
            <div className="profile-stat">
              <span className="profile-stat-label">Median</span>
              <span className={`profile-stat-value ${kind !== 'numeric' ? 'is-text' : ''}`} title={medianTitle}>{medianDisplay}</span>
              <span className="profile-stat-sub">Q2 · 50th percentile</span>
            </div>
          ) : null}

          {profile.std != null ? (
            <div className="profile-stat">
              <span className="profile-stat-label">Std dev</span>
              <span className="profile-stat-value" title={String(profile.std)}>{formatNumber(profile.std)}</span>
              <span className="profile-stat-sub">Spread of numeric values</span>
            </div>
          ) : null}

          {outlierCount != null ? (
            <div className={`profile-stat ${outlierRate != null && outlierRate > 0.01 ? 'is-alert' : ''}`}>
              <span className="profile-stat-label">Outliers</span>
              <span className="profile-stat-value">{formatInt(outlierCount)}</span>
              <span className="profile-stat-sub">
                {outlierRate != null ? `${formatRate(outlierRate)} of rows · ` : ''}IQR rule
              </span>
            </div>
          ) : null}

          {profile.min != null ? (
            <div className="profile-stat">
              <span className="profile-stat-label">Min</span>
              <span className="profile-stat-value is-text" title={rawTitle(profile.min)}>{formatRawValue(profile.min)}</span>
              <span className="profile-stat-sub">Smallest value</span>
            </div>
          ) : null}

          {profile.max != null ? (
            <div className="profile-stat">
              <span className="profile-stat-label">Max</span>
              <span className="profile-stat-value is-text" title={rawTitle(profile.max)}>{formatRawValue(profile.max)}</span>
              <span className="profile-stat-sub">Largest value</span>
            </div>
          ) : null}
        </div>

        <section className="profile-subpanel profile-subpanel--chart" aria-label="Distribution">
          <header className="profile-subhead">
            <div className="profile-subhead-main">
              <span className="profile-subhead-index mono">01</span>
              <h3 className="profile-subhead-title">Distribution</h3>
              <span className="profile-subhead-note">
                {hasHistogram ? 'Histogram · bar heights normalized to the largest bin' : topValues.length > 0 ? 'Top value distribution · no continuous histogram for this column' : 'No chartable data'}
              </span>
            </div>
            {hasHistogram && view.hasAbnormal ? (
              <div className="profile-chart-legend" aria-label="Legend">
                <span className="profile-legend-item"><i className="profile-legend-dot is-normal" aria-hidden="true" />Normal range</span>
                <span className="profile-legend-item"><i className="profile-legend-dot is-alert" aria-hidden="true" />Outlier / null</span>
              </div>
            ) : null}
          </header>
          <div className="profile-histogram" data-testid="profile-histogram">
            {hasHistogram ? (
              <>
                <HistogramChart view={view} />
                <div className="profile-chart-foot">
                  <span className="profile-chart-foot-range">
                    Bin range: <b className="mono">{view.firstLabel || '—'}</b> → <b className="mono">{view.lastLabel || '—'}</b>
                  </span>
                  <span className="profile-chart-foot-hint">Hover a bar for range and count · peak {formatInt(view.maxCount)}</span>
                </div>
              </>
            ) : topValues.length > 0 ? (
              <>
                <p className="profile-hist-fallback-note">
                  This column has no continuous histogram, so values are shown as top-value bars below. Shares are calculated over non-null values.
                </p>
                <TopValueBars items={topValues} total={shareBase} limit={8} />
              </>
            ) : (
              <HistogramEmpty />
            )}
          </div>
        </section>

        <section className="profile-subpanel" aria-label="Quartile summary">
          <header className="profile-subhead">
            <div className="profile-subhead-main">
              <span className="profile-subhead-index mono">02</span>
              <h3 className="profile-subhead-title">Quartile summary</h3>
              <span className="profile-subhead-note">
                {hasQuartiles ? (positions.proportional ? 'Min · Q1 · Median · Q3 · Max (positioned proportionally to values)' : 'Min · Q1 · Median · Q3 · Max') : 'Non-numeric columns do not use quartiles'}
              </span>
            </div>
            {hasQuartiles ? <span className="profile-subhead-tag">IQR · 1.5×</span> : null}
          </header>
          <div className="profile-quartiles" data-testid="profile-quartiles">
            {hasQuartiles ? (
              <>
                <div
                  className={`profile-quintile-plot ${positions.proportional ? 'is-proportional' : 'is-even'} ${positions.collapsed ? 'is-collapsed' : ''}`}
                  aria-hidden="true"
                >
                  <span className="profile-quintile-rail" />
                  <span className="profile-quintile-whisker" style={{ left: `${plotMin}%`, width: `${Math.max(0, plotMax - plotMin)}%` }} />
                  <span className="profile-quintile-box" style={{ left: `${Math.min(positions.q1, positions.q3)}%`, width: `${Math.max(0, Math.abs(positions.q3 - positions.q1))}%` }} />
                  <span className="profile-quintile-mark is-end" style={{ left: `${positions.min}%` }} />
                  <span className="profile-quintile-mark is-box" style={{ left: `${positions.q1}%` }} />
                  <span className="profile-quintile-mark is-median" style={{ left: `${positions.median}%` }} />
                  <span className="profile-quintile-mark is-box" style={{ left: `${positions.q3}%` }} />
                  <span className="profile-quintile-mark is-end" style={{ left: `${positions.max}%` }} />
                </div>
                <div className="profile-quintile-tiles">
                  {quintileTiles.map((tile) => (
                    <div
                      key={tile.key}
                      className={`profile-quintile-tile ${tile.accent ? 'is-accent' : ''}`}
                      data-quantile={tile.key}
                    >
                      <span className="profile-quintile-label">{tile.label}</span>
                      <span className="profile-quintile-value mono" title={tile.title}>{tile.value}</span>
                    </div>
                  ))}
                </div>
                <p className="profile-quintile-note">
                  <Info size={12} aria-hidden="true" />
                  <span>Outlier rule: values below Q1 − 1.5×IQR or above Q3 + 1.5×IQR count as outliers. {outlierNote}</span>
                </p>
              </>
            ) : (
              <>
                <div className="profile-quintile-tiles profile-quintile-tiles--fallback">
                  <div className="profile-quintile-tile">
                    <span className="profile-quintile-label">Unique values</span>
                    <span className="profile-quintile-value mono">{formatInt(profile.distinctCount)}</span>
                  </div>
                  <div className="profile-quintile-tile">
                    <span className="profile-quintile-label">Missing rate</span>
                    <span className="profile-quintile-value mono">{formatRate(profile.nullRate)}</span>
                  </div>
                  <div className="profile-quintile-tile">
                    <span className="profile-quintile-label">Min</span>
                    <span className="profile-quintile-value mono" title={rawTitle(profile.min)}>{formatRawValue(profile.min)}</span>
                  </div>
                  <div className="profile-quintile-tile">
                    <span className="profile-quintile-label">Max</span>
                    <span className="profile-quintile-value mono" title={rawTitle(profile.max)}>{formatRawValue(profile.max)}</span>
                  </div>
                </div>
                <p className="profile-quintile-note">
                  <Info size={12} aria-hidden="true" />
                  <span>{kindLabel(profile.kind)} columns do not use quartiles, so cardinality, missing rate, and min/max are shown instead. {outlierNote}</span>
                </p>
              </>
            )}
          </div>
        </section>

        <section className="profile-subpanel" aria-label="Top values">
          <header className="profile-subhead">
            <div className="profile-subhead-main">
              <span className="profile-subhead-index mono">03</span>
              <h3 className="profile-subhead-title">Top values</h3>
              <span className="profile-subhead-note">
                {topValues.length > 0
                  ? `Showing top ${Math.min(topValues.length, 8)} · shares calculated over non-null values`
                  : 'No top values to show'}
              </span>
            </div>
            <span className="profile-subhead-tag">{topValues.length > 8 ? `${topValues.length} total` : `TOP ${topValues.length}`}</span>
          </header>
          <div className="profile-top-values" data-testid="profile-top-values">
            {topValues.length > 0 ? (
              <TopValueBars items={topValues} total={shareBase} limit={8} />
            ) : (
              <HistogramEmpty variant="top" />
            )}
          </div>
        </section>
      </>
    );
  }

  return (
    <section
      className={`card profile-detail ${pulse ? 'is-pulsing' : ''}`}
      data-testid="profile-detail"
      data-column={name}
      data-status={status}
      ref={detailRef}
      aria-label={meta ? `Profile details for column ${name}` : 'Column details'}
    >
      {meta ? (
        <header className="profile-detail-head">
          <div className="profile-detail-head-main">
            <div className="profile-detail-kicker-row">
              <span className="profile-detail-kicker mono">
                COLUMN {String(index + 1).padStart(2, '0')} / {String(Math.max(total, 1)).padStart(2, '0')}
              </span>
              <span className="profile-detail-kicker-dot" aria-hidden="true" />
              <span className="profile-detail-kicker-text">Column detail</span>
            </div>
            <div className="profile-detail-name-row">
              <h2 className="profile-detail-name mono" title={name}>{name}</h2>
              <button
                type="button"
                className={`profile-copy-btn ${copied ? 'is-copied' : ''}`}
                onClick={() => { void handleCopy(); }}
                aria-label="Copy column name"
                title="Copy column name"
                data-testid="profile-copy-column"
              >
                {copied ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
                <span>{copied ? 'Copied' : 'Copy column name'}</span>
              </button>
            </div>
            <div className="profile-detail-badges">
              <span className="badge badge-muted mono profile-type-badge" title={`SQL type: ${typeText}`}>{typeText}</span>
              <span className={`profile-kind-tag profile-kind-tag--${kind}`}>{kindLabel(kind)}</span>
              <span className="profile-detail-meta">
                <Rows3 size={13} aria-hidden="true" /> {formatCount(displayRowCount)} rows
              </span>
              {signals.map((signal) => (
                <span key={signal.key} className={`profile-signal-pill profile-signal-pill--${signal.tone}`} title={signal.title}>
                  <span className={`profile-signal-dot profile-signal-dot--${signal.tone}`} aria-hidden="true" />
                  {signal.label}
                </span>
              ))}
            </div>
          </div>
          <div className="profile-detail-nav" role="group" aria-label="Switch column">
            <button
              type="button"
              className="btn-icon profile-nav-btn"
              onClick={() => onNavigate(-1)}
              disabled={!canPrev}
              aria-label="Previous column"
              title="Previous column"
              data-testid="profile-prev-column"
            >
              <ArrowLeft size={16} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="btn-icon profile-nav-btn"
              onClick={() => onNavigate(1)}
              disabled={!canNext}
              aria-label="Next column"
              title="Next column"
              data-testid="profile-next-column"
            >
              <ArrowRight size={16} aria-hidden="true" />
            </button>
          </div>
        </header>
      ) : null}

      <div className="profile-detail-body">{body}</div>
    </section>
  );
}

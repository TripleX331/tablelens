// Hand-rolled SVG histogram, Top-value bars and sparkline (no chart library).
import { BarChart3, ListFilter } from 'lucide-react';
import type { ColumnProfile, ColumnValue } from '../../types';
import { buildSparkline, type HistogramView } from './charts';
import { formatCount, formatInt, formatRate, formatRawValue, rawTitle } from './format';

function shortenLabel(value: string, max = 18): string {
  const text = String(value ?? '');
  const chars = Array.from(text);
  if (chars.length <= max) return text;
  return chars.slice(0, max - 1).join('') + '…';
}

export interface HistogramChartProps {
  view: HistogramView;
  height?: number;
}

/** Detail histogram. Bars are normalised to the highest bin; IQR-outlier and null bins use coral. */
export function HistogramChart({ view, height = 232 }: HistogramChartProps) {
  const W = 720;
  const H = height;
  const padL = 58;
  const padR = 14;
  const padT = 16;
  const padB = 40;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const count = view.bins.length;
  const band = plotW / Math.max(1, count);
  const gap = count > 48 ? 0.6 : count > 24 ? 1.4 : Math.min(6, Math.max(2, band * 0.3));
  const barWidth = Math.max(1.5, band - gap);
  const baseline = padT + plotH;
  const midIndex = Math.floor(count / 2);
  const midLabel = count > 2 && count % 2 === 0
    ? shortenLabel(view.bins[Math.max(0, midIndex - 1)]?.bin.label ?? '', 14)
    : shortenLabel(view.bins[midIndex]?.bin.label ?? '', 14);

  return (
    <div className="profile-hist-wrap">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="profile-hist-svg"
        role="img"
        aria-label={`Histogram with ${count} ${count === 1 ? 'bin' : 'bins'}; highest count ${formatInt(view.maxCount)}`}
        data-testid="profile-hist-svg"
      >
        <defs>
          <linearGradient id="profile-hist-bar" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#2e735c" />
            <stop offset="100%" stopColor="#143a2e" />
          </linearGradient>
          <linearGradient id="profile-hist-alert" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#f58d68" />
            <stop offset="100%" stopColor="#ea6b45" />
          </linearGradient>
        </defs>

        {view.yTicks.map((tick) => {
          const y = padT + plotH * (1 - tick.ratio);
          return (
            <g key={`tick-${tick.value}-${tick.ratio}`}>
              <line x1={padL} x2={W - padR} y1={y} y2={y} className={`profile-hist-grid ${tick.ratio === 0 ? 'is-base' : ''}`} />
              <text x={padL - 9} y={y + 3.6} textAnchor="end" className="profile-hist-ytick">{formatCount(tick.value)}</text>
            </g>
          );
        })}

        {view.bins.map((b) => {
          const c = Math.max(0, Number(b.bin.count) || 0);
          const h = (c / view.maxCount) * plotH;
          const x = padL + b.index * band + (band - barWidth) / 2;
          const y = baseline - h;
          return (
            <g key={b.index} className={`profile-hist-group ${b.abnormal ? 'is-abnormal' : ''}`}>
              <rect
                x={x}
                y={y}
                width={barWidth}
                height={Math.max(0, h)}
                rx={Math.min(3, barWidth / 2)}
                fill={b.abnormal ? 'url(#profile-hist-alert)' : 'url(#profile-hist-bar)'}
                className="profile-hist-bar"
                data-testid="profile-hist-bar"
                data-index={b.index}
                data-count={c}
                data-abnormal={b.abnormal ? 'true' : 'false'}
              >
                <title>{b.title}</title>
              </rect>
              {/* generous hover/focus target for the native tooltip */}
              <rect x={padL + b.index * band} y={padT} width={band} height={plotH} fill="transparent" className="profile-hist-hit">
                <title>{b.title}</title>
              </rect>
            </g>
          );
        })}

        <line x1={padL} x2={W - padR} y1={baseline} y2={baseline} className="profile-hist-axis" />
        <text x={padL} y={H - 12} textAnchor="start" className="profile-hist-xtick">{shortenLabel(view.firstLabel, 18)}</text>
        {count > 2 ? <text x={padL + plotW / 2} y={H - 12} textAnchor="middle" className="profile-hist-xtick">{midLabel}</text> : null}
        <text x={W - padR} y={H - 12} textAnchor="end" className="profile-hist-xtick">{shortenLabel(view.lastLabel, 18)}</text>
      </svg>
    </div>
  );
}

export interface TopValueBarsProps {
  items: ColumnValue[];
  /** Denominator for the share (non-null count). */
  total: number;
  limit?: number;
}

/** Ranked horizontal bars: value, exact count and share of non-null values. Bar width mirrors the real share. */
export function TopValueBars({ items, total, limit = 8 }: TopValueBarsProps) {
  const shown = items.slice(0, limit);
  return (
    <div className="profile-value-bars">
      {shown.map((item, index) => {
        const count = Math.max(0, Number(item.count) || 0);
        const pct = total > 0 ? Math.min(1, count / total) : 0;
        const width = total > 0 && count > 0 ? Math.min(100, Math.max(1.5, pct * 100)) : 0;
        const isEmptyString = item.value === '';
        return (
          <div className="profile-value-row" key={index} data-testid="profile-top-value-row">
            <span className="profile-value-rank mono">{String(index + 1).padStart(2, '0')}</span>
            <div className="profile-value-main">
              <div className="profile-value-line">
                <span className={`profile-value-text ${isEmptyString ? 'is-empty-string' : ''}`} title={rawTitle(item.value)}>
                  {formatRawValue(item.value)}
                </span>
                <span className="profile-value-count mono">{formatInt(count)} rows</span>
                <span className="profile-value-pct mono" title={`${formatRate(pct)} of non-null values`}>{formatRate(pct)}</span>
              </div>
              <div className="profile-value-track" aria-hidden="true">
                <span className={`profile-value-fill ${index === 0 ? 'is-top' : ''}`} style={{ width: `${width}%` }} />
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function HistogramEmpty({ variant = 'chart' }: { variant?: 'chart' | 'top' }) {
  return (
    <div className={`profile-chart-empty ${variant === 'top' ? 'profile-chart-empty--compact' : ''}`}>
      <span className="profile-chart-empty-icon">
        {variant === 'top' ? <ListFilter size={20} strokeWidth={1.7} /> : <BarChart3 size={22} strokeWidth={1.7} />}
      </span>
      <strong>{variant === 'top' ? 'No top values yet' : 'No distribution to chart'}</strong>
      <span>{variant === 'top' ? 'This column may be entirely empty, or the engine returned no top values.' : 'No histogram or top-value data for this column (it may be entirely empty).'}</span>
    </div>
  );
}

export function Sparkline({ profile, rowCount }: { profile: ColumnProfile | null | undefined; rowCount: number }) {
  const bars = buildSparkline(profile, rowCount);
  if (bars.length === 0) return <span className="profile-spark-empty">—</span>;
  return (
    <div className="profile-sparkline" data-testid="profile-sparkline" role="img" aria-label="Mini distribution chart">
      {bars.map((bar, index) => (
        <span
          key={index}
          className={`profile-spark-bar ${bar.abnormal ? 'is-abnormal' : ''}`}
          style={{ height: `${bar.heightPct}%` }}
          title={bar.title}
        />
      ))}
    </div>
  );
}

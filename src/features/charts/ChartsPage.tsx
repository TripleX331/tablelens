import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import * as echarts from 'echarts/core';
import type { EChartsType } from 'echarts/core';
import { BarChart, BoxplotChart, LineChart, ScatterChart } from 'echarts/charts';
import { GraphicComponent, GridComponent, TitleComponent, TooltipComponent } from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
import {
  AlertTriangle, ChartCandlestick, ChartColumn, ChartLine, ChartScatter, Check, ChevronDown,
  Clock3, Code2, Copy, Database, ImageDown, RefreshCw, RotateCcw, Sparkles, Table2,
} from 'lucide-react';
import type { QueryEngine, QueryResultMeta } from '../../engine/types';
import type { ChartConfig, ChartType, ColumnMeta } from '../../types';
import { useAppStore } from '../../store/useAppStore';
import {
  CHART_AGGREGATES,
  CHART_LIMITS,
  CHART_TYPES,
  CHART_TYPE_META,
  aggregateOptionLabel,
  buildChartAriaLabel,
  buildChartFilename,
  buildChartSql,
  columnKind,
  computeChartInsight,
  countChartPoints,
  defaultChartConfig,
  formatFullNumber,
  isChartAggregate,
  isIdLikeColumn,
  isNumericType,
  limitOptionLabel,
  normalizeChartRows,
  reconcileChartConfig,
  sameChartConfig,
  switchChartType,
  typeShortLabel,
  validateChartConfig,
  type ChartData,
} from './chartBuilder';
import { buildChartOption } from './chartOption';
import './charts.css';

// Register only what the four chart types need (bar, line, scatter, boxplot).
echarts.use([
  BarChart,
  LineChart,
  ScatterChart,
  BoxplotChart,
  GridComponent,
  TooltipComponent,
  TitleComponent,
  GraphicComponent,
  CanvasRenderer,
]);

const DEBOUNCE_MS = 250;
const SQL_PANEL_ID = 'tl-chart-sql-panel';

const TYPE_ICONS: Record<ChartType, typeof ChartColumn> = {
  bar: ChartColumn,
  line: ChartLine,
  scatter: ChartScatter,
  box: ChartCandlestick,
};

export interface ChartsPageProps {
  engine: QueryEngine;
}

interface LoadedChart {
  data: ChartData;
  config: ChartConfig;
  sql: string;
  elapsedMs: number;
}

interface ColumnGroup {
  label: string;
  columns: ColumnMeta[];
}

interface ErrorState {
  message: string;
  sql?: string;
  source: 'result' | 'chart' | 'canvas';
}

function toErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message || String(error);
  if (typeof error === 'string') return error;
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

function cleanDuckError(message: string): string {
  let msg = String(message ?? '').trim();
  const frameIdx = msg.search(/\n\s+at /);
  if (frameIdx > 0) msg = msg.slice(0, frameIdx);
  msg = msg.replace(/^Error:\s*/, '');
  return msg.length > 2400 ? msg.slice(0, 2400) + '…' : msg;
}

function friendlyError(error: ErrorState): string {
  const raw = cleanDuckError(error.message);
  const firstLine = (raw.split('\n').find((line) => line.trim()) ?? raw).trim();
  if (/Binder Error/i.test(raw) && /column|table|referenced/i.test(raw)) return `A column or table referenced by this result isn't available right now: ${firstLine}`;
  if (/Parser Error|syntax error/i.test(raw)) return `SQL parse failed: ${firstLine}`;
  if (/Conversion Error|Could not convert/i.test(raw)) return `Numeric conversion failed: ${firstLine}`;
  return firstLine || 'An unknown error occurred.';
}

function columnOptionLabel(column: ColumnMeta): string {
  return `${column.name} · ${typeShortLabel(column.type)}`;
}

function ColumnGroupOptions({ groups }: { groups: ColumnGroup[] }) {
  return (
    <>
      {groups.map((group) => (
        <optgroup key={group.label} label={group.label}>
          {group.columns.map((column) => (
            <option key={column.name} value={column.name}>{columnOptionLabel(column)}</option>
          ))}
        </optgroup>
      ))}
    </>
  );
}

export function ChartsPage({ engine }: ChartsPageProps) {
  const dataset = useAppStore((s) => s.dataset);
  const result = useAppStore((s) => s.result);
  const setActiveSection = useAppStore((s) => s.setActiveSection);
  const pushToast = useAppStore((s) => s.pushToast);
  const customSql = useAppStore((s) => s.customSql);
  const pipelineSteps = useAppStore((s) => s.pipelineSteps);
  const bumpQueryNonce = useAppStore((s) => s.bumpQueryNonce);

  const columns = result.columns;
  const columnsKey = useMemo(() => JSON.stringify(columns.map((c) => [c.name, c.type])), [columns]);
  const [config, setConfig] = useState<ChartConfig>(() => defaultChartConfig(columns, 'bar'));
  const configRef = useRef(config);
  configRef.current = config;
  const lastColumnsKeyRef = useRef<string | null>(null);

  const [autoNote, setAutoNote] = useState<string | null>(null);
  const [sqlOpen, setSqlOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  const [loaded, setLoaded] = useState<LoadedChart | null>(null);
  const [status, setStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [queryError, setQueryError] = useState<{ message: string; sql: string } | null>(null);
  const [canvasError, setCanvasError] = useState<string | null>(null);
  const [runNonce, setRunNonce] = useState(0);
  const immediateRef = useRef(false);
  const requestSeqRef = useRef(0);

  const canvasRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<EChartsType | null>(null);
  const [chartWidth, setChartWidth] = useState(0);

  // ── Derived configuration state ───────────────────────────────────────────
  const controlsDisabled = result.loading || Boolean(result.error) || columns.length === 0;
  const issues = useMemo(() => validateChartConfig(config, columns), [config, columns]);
  const visibleIssues = controlsDisabled ? [] : issues;
  const build = useMemo(() => buildChartSql(result.sql, columns, config), [result.sql, columns, config]);
  const buildOk = build.ok;
  const chartSql = build.ok ? build.sql : '';
  const rowLimit = build.ok ? build.rowLimit : 0;
  const delayHint = result.loading ? 'result' : 'chart';

  const dimensionGroups = useMemo<ColumnGroup[]>(() => {
    const groups: Array<{ kind: string; label: string }> = [
      { kind: 'string', label: 'Category / text' },
      { kind: 'temporal', label: 'Date/time' },
      { kind: 'boolean', label: 'Boolean' },
      { kind: 'numeric', label: 'Numeric' },
      { kind: 'other', label: 'Other' },
    ];
    return groups
      .map(({ kind, label }) => ({ label, columns: columns.filter((c) => columnKind(c.type) === kind) }))
      .filter((group) => group.columns.length > 0);
  }, [columns]);

  const numericGroups = useMemo<ColumnGroup[]>(() => {
    const numeric = columns.filter((c) => isNumericType(c.type));
    const plain = numeric.filter((c) => !isIdLikeColumn(c.name));
    const ids = numeric.filter((c) => isIdLikeColumn(c.name));
    const groups: ColumnGroup[] = [];
    if (plain.length > 0) groups.push({ label: 'Numeric columns', columns: plain });
    if (ids.length > 0) groups.push({ label: 'IDs (numeric)', columns: ids });
    return groups;
  }, [columns]);
  const numericNames = useMemo(() => new Set(numericGroups.flatMap((g) => g.columns.map((c) => c.name))), [numericGroups]);
  const hasNumeric = numericNames.size > 0;

  const isBarLike = config.type === 'bar' || config.type === 'line';
  const isScatter = config.type === 'scatter';
  const isBox = config.type === 'box';
  const isCountMetric = isBarLike && config.aggregate === 'count';
  const xLabel = isBarLike ? 'Dimension' : isScatter ? 'X axis (numeric)' : 'Group column';
  const yLabel = isBarLike ? 'Metric' : isScatter ? 'Y axis (numeric)' : 'Value column';
  const limitLabel = isBarLike ? 'Groups to show' : isScatter ? 'Max points' : 'Max groups';
  const xPlaceholder = isBarLike ? 'Select a dimension' : isScatter ? 'Select a numeric X column' : 'Select a group column';
  const limitOptions = CHART_LIMITS[config.type];
  const limitValue = limitOptions.includes(config.limit) ? String(config.limit) : String(limitOptions[0]);
  const xSelectValue = columns.some((c) => c.name === config.xColumn) ? config.xColumn : '';
  const ySelectValue = isCountMetric ? '' : (numericNames.has(config.yColumn) ? config.yColumn : '');
  const typeMeta = CHART_TYPE_META[config.type];

  // ── Loaded data derived state ─────────────────────────────────────────────
  const pointCount = countChartPoints(loaded?.data);
  const hasRows = pointCount > 0;
  const configSynced = loaded !== null && sameChartConfig(loaded.config, config);

  const effectiveError: ErrorState | null = result.error
    ? { message: result.error, sql: result.sql, source: 'result' }
    : queryError
      ? { message: queryError.message, sql: queryError.sql, source: 'chart' }
      : canvasError
        ? { message: canvasError, source: 'canvas' }
        : null;

  // Before an effect can schedule the next query we already show a calm loading
  // overlay, so changing a field never flashes a mismatched chart/insight pair.
  const initializing = columns.length > 0 && !result.loading && !result.error && !config.xColumn && !config.yColumn;
  const needsSync = buildOk && !result.error && (loaded === null || !configSynced);
  const isBusy = result.loading || status === 'loading' || initializing || (needsSync && status !== 'error' && !canvasError);
  const showError = !isBusy && Boolean(effectiveError);
  const showEmpty = !isBusy && !effectiveError && (!buildOk || !loaded || pointCount === 0);
  const canExport = !isBusy && !effectiveError && buildOk && configSynced && hasRows && status === 'ready';
  const runDisabled = controlsDisabled || !buildOk || status === 'loading';

  const insight = useMemo(() => (loaded ? computeChartInsight(loaded.data, loaded.config) : { chips: [], narrative: '' }), [loaded]);

  // ── Auto inference when columns/result change ─────────────────────────────
  // useLayoutEffect avoids flashing an invalid intermediate config for a frame.
  useLayoutEffect(() => {
    if (result.loading || result.error || columns.length === 0) return;
    const previousKey = lastColumnsKeyRef.current;
    lastColumnsKeyRef.current = columnsKey;
    const previous = configRef.current;
    if (!previous.xColumn && !previous.yColumn) {
      const next = defaultChartConfig(columns, previous.type);
      configRef.current = next;
      setConfig(next);
      if (previousKey !== null) setAutoNote(null);
      return;
    }
    const reconciled = reconcileChartConfig(previous, columns);
    if (reconciled.changed) {
      configRef.current = reconciled.config;
      setConfig(reconciled.config);
    }
    if (reconciled.notices.length > 0) setAutoNote(reconciled.notices.join(' '));
    else if (previousKey !== null && previousKey !== columnsKey) setAutoNote(null);
  }, [columnsKey, columns, result.loading, result.error]);

  // ── Debounced chart query with request sequencing ─────────────────────────
  useEffect(() => {
    const seq = ++requestSeqRef.current;
    if (result.loading) {
      // Keep the previous chart visible under the overlay until the preview
      // result has settled and the config has been reconciled.
      setStatus('idle');
      setQueryError(null);
      return () => {
        if (requestSeqRef.current === seq) requestSeqRef.current += 1;
      };
    }
    if (result.error) {
      setStatus('idle');
      setQueryError(null);
      setLoaded(null);
      return () => {
        if (requestSeqRef.current === seq) requestSeqRef.current += 1;
      };
    }
    if (!result.sql.trim() || columns.length === 0 || !build.ok || !chartSql) {
      setStatus('idle');
      setQueryError(null);
      setLoaded(null);
      return () => {
        if (requestSeqRef.current === seq) requestSeqRef.current += 1;
      };
    }

    const submittedConfig: ChartConfig = config;
    const submittedSql = chartSql;
    const submittedLimit = rowLimit;
    const delay = immediateRef.current ? 0 : DEBOUNCE_MS;
    immediateRef.current = false;
    setStatus('loading');
    setQueryError(null);
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const meta: QueryResultMeta = await engine.queryWindow(submittedSql, 0, submittedLimit);
        if (cancelled || requestSeqRef.current !== seq) return;
        const normalized = normalizeRowsSafe(submittedConfig.type, meta.rows);
        setLoaded({
          data: normalized,
          config: submittedConfig,
          sql: submittedSql,
          elapsedMs: Math.max(0, Math.round(Number.isFinite(meta.elapsedMs) ? meta.elapsedMs : 0)),
        });
        setStatus('ready');
      } catch (err) {
        if (cancelled || requestSeqRef.current !== seq) return;
        setLoaded(null);
        setQueryError({ message: toErrorMessage(err), sql: submittedSql });
        setStatus('error');
      }
    }, delay);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      if (requestSeqRef.current === seq) requestSeqRef.current += 1;
    };
  }, [engine, chartSql, rowLimit, config, result.sql, result.version, result.loading, result.error, columns.length, runNonce]);

  // ── ECharts lifecycle ─────────────────────────────────────────────────────
  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    let chart: EChartsType | null = null;
    try {
      chart = echarts.init(el, undefined, { renderer: 'canvas' });
    } catch (err) {
      setCanvasError('Chart canvas failed to initialize: ' + toErrorMessage(err));
      return;
    }
    chartRef.current = chart;
    setCanvasError(null);
    setChartWidth(Math.round(el.clientWidth));
    let raf = 0;
    const ro = new ResizeObserver((entries) => {
      const nextWidth = Math.round(entries[0]?.contentRect.width ?? el.clientWidth);
      if (nextWidth > 0) setChartWidth((prev) => (Math.abs(prev - nextWidth) >= 4 ? nextWidth : prev));
      if (raf) cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        if (chart && !chart.isDisposed()) chart.resize();
      });
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
      if (raf) cancelAnimationFrame(raf);
      chartRef.current = null;
      if (chart && !chart.isDisposed()) chart.dispose();
    };
  }, []);

  // Apply the option only from a fully loaded, matched snapshot. The old chart
  // stays visible under the loading overlay until its replacement is ready.
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || chart.isDisposed()) return;
    if (!loaded || countChartPoints(loaded.data) === 0 || status !== 'ready' || !configSynced) {
      chart.clear();
      return;
    }
    try {
      const option = buildChartOption({ data: loaded.data, config: loaded.config, width: chartWidth || 760 });
      chart.setOption(option, { notMerge: true });
    } catch (err) {
      setLoaded(null);
      setQueryError({ message: 'Chart rendering failed: ' + toErrorMessage(err), sql: loaded.sql });
      setStatus('error');
    }
  }, [loaded, status, chartWidth, configSynced]);

  useEffect(() => () => {
    if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
  }, []);

  useEffect(() => {
    setCopied(false);
  }, [chartSql]);

  // ── Handlers ──────────────────────────────────────────────────────────────
  const applyPatch = useCallback((patch: Partial<ChartConfig>) => {
    if (result.loading || result.error || columns.length === 0) return;
    const base: ChartConfig = { ...configRef.current, ...patch };
    const reconciled = reconcileChartConfig(base, columns);
    configRef.current = reconciled.config;
    setConfig(reconciled.config);
    setAutoNote(reconciled.notices.length > 0 ? reconciled.notices.join(' ') : null);
  }, [columns, result.loading, result.error]);

  const handleTypeChange = useCallback((nextType: ChartType) => {
    if (result.loading || result.error || columns.length === 0) return;
    const previous = configRef.current;
    if (previous.type === nextType) return;
    const switched = switchChartType(previous, nextType, columns);
    configRef.current = switched.config;
    setConfig(switched.config);
    setAutoNote(switched.notices.length > 0 ? switched.notices.join(' ') : null);
  }, [columns, result.loading, result.error]);

  const handleRun = useCallback(() => {
    if (result.loading || result.error || columns.length === 0 || !build.ok) return;
    immediateRef.current = true;
    setRunNonce((n) => n + 1);
  }, [build.ok, columns.length, result.error, result.loading]);

  const handleGoPreview = useCallback(() => {
    setActiveSection('preview');
  }, [setActiveSection]);

  const handleExport = useCallback(() => {
    const chart = chartRef.current;
    if (!chart || chart.isDisposed() || !canExport || !loaded) {
      pushToast('warning', 'Chart isn\'t ready yet', 'Wait for the current chart to finish rendering before exporting a PNG.');
      return;
    }
    try {
      const url = chart.getDataURL({ type: 'png', pixelRatio: 2, backgroundColor: '#fbf9f4' });
      if (!url || url === 'data:,') throw new Error('The chart canvas is empty, so it can\'t be exported yet.');
      const filename = buildChartFilename(loaded.config);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      link.rel = 'noopener';
      document.body.appendChild(link);
      link.click();
      link.remove();
      pushToast('success', 'Chart exported', `${filename} · 2× high-res PNG with title and brand watermark.`);
    } catch (err) {
      pushToast('error', 'PNG export failed', toErrorMessage(err));
    }
  }, [canExport, loaded, pushToast]);

  const handleCopySql = useCallback(async () => {
    if (!build.ok) return;
    const text = build.sql;
    const finish = () => {
      setCopied(true);
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopied(false), 1800);
    };
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(text);
      } else {
        throw new Error('clipboard unavailable');
      }
      finish();
      pushToast('success', 'SQL copied', 'The aggregate query is on your clipboard — verify it in any DuckDB client.');
    } catch {
      try {
        const area = document.createElement('textarea');
        area.value = text;
        area.setAttribute('readonly', 'true');
        area.style.position = 'fixed';
        area.style.left = '-9999px';
        area.style.opacity = '0';
        document.body.appendChild(area);
        area.select();
        const ok = document.execCommand('copy');
        area.remove();
        if (!ok) throw new Error('copy command was rejected');
        finish();
        pushToast('success', 'SQL copied', 'The aggregate query is on your clipboard.');
      } catch {
        pushToast('error', 'Copy failed', 'The browser blocked clipboard access. Expand the SQL and copy it manually instead.');
      }
    }
  }, [build, pushToast]);

  // ── Copy for empty / error states ─────────────────────────────────────────
  const EmptyIcon = TYPE_ICONS[config.type];
  let emptyTitle = 'Waiting for a chart';
  let emptyDescription = 'Adjust the settings on the left and the chart updates automatically.';
  if (!result.sql.trim() && columns.length === 0) {
    emptyTitle = 'No result available yet';
    emptyDescription = 'Prepare a result in Data preview or Clean first; the chart follows the current result automatically.';
  } else if (columns.length === 0) {
    emptyTitle = 'No result available yet';
    emptyDescription = 'The current result has no usable columns. Load the data or adjust the filters first, and the chart will come back automatically.';
  } else if (!buildOk) {
    if (config.type === 'scatter') {
      emptyTitle = 'Scatter plots need one more numeric column';
      emptyDescription = 'Scatter plots use two numeric columns to show correlation. This result has fewer than two, so switch to a bar chart or box plot, or convert text columns to numbers in Clean.';
    } else if (config.type === 'box') {
      emptyTitle = 'Box plots need a numeric column';
      emptyDescription = 'This result has no usable numeric column. Convert a column in Clean, or switch to a bar chart to count rows.';
    } else {
      emptyTitle = 'Almost there';
      emptyDescription = visibleIssues[0]?.message ?? issues[0]?.message ?? 'Finish the field selections on the left.';
    }
  } else if (loaded && pointCount === 0) {
    if (config.type === 'scatter') {
      emptyTitle = 'No points to plot';
      emptyDescription = 'No rows in the current result have non-blank numeric values on both the X and Y axes. Try different numeric columns or relax the filters.';
    } else if (config.type === 'box') {
      emptyTitle = 'No numeric records to group';
      emptyDescription = 'No non-blank groups and values match the current filters. Try relaxing the filters or choosing different group and value columns.';
    } else {
      emptyTitle = 'No values to plot for these groups';
      emptyDescription = 'The filtered result may be empty, or the metric column is all blanks. Try relaxing the filters or switching Aggregation to Count.';
    }
  }

  const enabledStepCount = pipelineSteps.filter((step) => !step.disabled).length;
  const dataScopeBadge = customSql ? 'Custom SQL' : enabledStepCount > 0 ? `${enabledStepCount} clean ${enabledStepCount === 1 ? 'step' : 'steps'}` : 'Raw data';
  const resultSummary = result.loading
    ? 'Refreshing current result…'
    : result.error
      ? 'Current result query failed'
      : `${formatFullNumber(result.rowCount)} rows · ${columns.length} cols`;
  const headerState = isBusy
    ? (result.loading ? 'Syncing data…' : 'Aggregating…')
    : effectiveError
      ? 'Rendering issue'
      : loaded && pointCount > 0
        ? `${formatFullNumber(pointCount)} ${loaded.config.type === 'scatter' ? (pointCount === 1 ? 'point' : 'points') : (pointCount === 1 ? 'group' : 'groups')}`
        : 'Waiting for config';
  const xFieldHint = isBarLike
    ? (config.type === 'line' ? 'Any column; time columns sort ascending by raw value and display as readable text.' : 'Any column; dates and times display as readable text.')
    : isScatter
      ? 'Both X and Y need numeric columns; rows with blanks are skipped.'
      : 'Categories or low-cardinality columns work best; blank groups are skipped.';
  const yFieldHint = isBarLike
    ? (isCountMetric
      ? 'Count mode tallies rows and ignores the metric column.'
      : hasNumeric
        ? 'Metrics are safely cast to numbers; blanks are left out of the aggregation.'
        : 'This result has no numeric columns. Switch Aggregation to Count to tally rows.')
    : isScatter
      ? 'Takes up to 5,000 valid points in original row order; no random sampling.'
      : 'Computes min, Q1, median, Q3, and max per group; blank values are ignored.';
  const limitFieldHint = isBarLike
    ? (config.type === 'bar' ? 'Ranks groups by aggregated value, highest first, and shows the top N.' : 'Takes the first N points in ascending dimension order; time columns keep chronological order.')
    : isScatter
      ? 'Takes at most 5,000 valid points; if the limit is reached, only the first N are shown.'
      : 'Ranks groups by sample size and shows the top N; the rest are hidden.';

  return (
    <div className="page tl-charts-page" data-testid="charts-page">
      <div className="page-inner tl-charts-inner">
        <header className="page-head tl-charts-head">
          <div className="page-head-titles">
            <span className="eyebrow">CHART / EXPLORATION</span>
            <h1 className="page-title">Let the numbers <em>speak</em>.</h1>
            <p className="page-sub">Read the current cleaned result through bar, line, scatter, and box plots — aggregation, formatting, and insight summaries all run locally in your browser. Your data stays on this device.</p>
          </div>
          <div className="page-actions">
            <button type="button" className="btn btn-outline" onClick={handleGoPreview} data-testid="chart-go-preview">
              <Table2 size={15} /> View in Data preview
            </button>
            <button
              type="button"
              className="btn btn-primary tl-charts-export-btn"
              onClick={handleExport}
              disabled={!canExport}
              data-testid="chart-export-png"
              title={canExport ? 'Export a 2× high-res PNG with title and brand watermark' : 'Available once the current chart finishes rendering'}
            >
              <ImageDown size={15} /> Export PNG
            </button>
          </div>
        </header>

        <div className="tl-charts-layout">
          <aside className="tl-charts-config card" data-testid="chart-config" aria-label="Chart configuration">
            <div className="tl-charts-config-head">
              <div className="tl-charts-config-heading">
                <span className="eyebrow no-line">CONFIG</span>
                <h2 className="tl-charts-config-title">Chart settings</h2>
              </div>
              <span className="tl-charts-auto-pill"><Sparkles size={11} /> Smart picks</span>
            </div>

            <div className="tl-charts-type-block">
              <span className="tl-charts-block-label">Chart type</span>
              <div className="tl-charts-types" role="radiogroup" aria-label="Chart type">
                {CHART_TYPES.map((type) => {
                  const meta = CHART_TYPE_META[type];
                  const Icon = TYPE_ICONS[type];
                  const active = config.type === type;
                  return (
                    <button
                      key={type}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      className={`tl-charts-type${active ? ' is-active' : ''}`}
                      data-testid={`chart-type-${type}`}
                      onClick={() => handleTypeChange(type)}
                      disabled={controlsDisabled}
                      title={`${meta.label} · ${meta.caption}`}
                    >
                      <span className="tl-charts-type-icon"><Icon size={17} strokeWidth={1.9} /></span>
                      <span className="tl-charts-type-text">
                        <strong>{meta.label}</strong>
                        <span>{meta.caption}</span>
                      </span>
                      <span className="tl-charts-type-en">{meta.en}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {autoNote ? (
              <div className="tl-charts-note tl-charts-note-auto" role="status" data-testid="chart-auto-note">
                <Sparkles size={13} aria-hidden="true" />
                <span>{autoNote}</span>
              </div>
            ) : null}

            {visibleIssues.length > 0 ? (
              <div className="tl-charts-issues" role="alert" data-testid="chart-issues">
                <AlertTriangle size={14} aria-hidden="true" />
                <div>
                  {visibleIssues.map((issue) => (
                    <p key={issue.field + ':' + issue.code}>{issue.message}</p>
                  ))}
                </div>
              </div>
            ) : null}

            <div className="tl-charts-fields">
              <div className="field tl-charts-field">
                <label className="field-label tl-charts-label" htmlFor="tl-chart-x">{xLabel}</label>
                <select
                  id="tl-chart-x"
                  className="select tl-charts-select"
                  data-testid="chart-x-select"
                  value={xSelectValue}
                  disabled={controlsDisabled}
                  onChange={(event) => applyPatch({ xColumn: event.target.value })}
                >
                  {!xSelectValue ? <option value="">{xPlaceholder}</option> : null}
                  <ColumnGroupOptions groups={isBarLike || isBox ? dimensionGroups : numericGroups} />
                </select>
                <p className="field-hint tl-charts-field-hint">{xFieldHint}</p>
              </div>

              <div className="field tl-charts-field">
                <label className="field-label tl-charts-label" htmlFor="tl-chart-y">{yLabel}</label>
                <select
                  id="tl-chart-y"
                  className="select tl-charts-select"
                  data-testid="chart-y-select"
                  value={ySelectValue}
                  disabled={isCountMetric || controlsDisabled || !hasNumeric}
                  onChange={(event) => applyPatch({ yColumn: event.target.value })}
                >
                  {isCountMetric ? (
                    <option value="">Rows (COUNT(*))</option>
                  ) : (
                    <>
                      {!ySelectValue ? <option value="">{hasNumeric ? 'Select a numeric column' : 'No numeric columns available'}</option> : null}
                      <ColumnGroupOptions groups={numericGroups} />
                    </>
                  )}
                </select>
                <p className="field-hint tl-charts-field-hint">{yFieldHint}</p>
              </div>

              {isBarLike ? (
                <div className="field tl-charts-field">
                  <label className="field-label tl-charts-label" htmlFor="tl-chart-aggregate">Aggregation</label>
                  <select
                    id="tl-chart-aggregate"
                    className="select tl-charts-select"
                    data-testid="chart-aggregate-select"
                    value={config.aggregate}
                    disabled={controlsDisabled}
                    onChange={(event) => {
                      const next = event.target.value;
                      if (isChartAggregate(next)) applyPatch({ aggregate: next });
                    }}
                  >
                    {CHART_AGGREGATES.map((aggregate) => (
                      <option key={aggregate} value={aggregate}>{aggregateOptionLabel(aggregate)}</option>
                    ))}
                  </select>
                </div>
              ) : null}

              <div className="field tl-charts-field">
                <label className="field-label tl-charts-label" htmlFor="tl-chart-limit">{limitLabel}</label>
                <select
                  id="tl-chart-limit"
                  className="select tl-charts-select"
                  data-testid="chart-limit-select"
                  value={limitValue}
                  disabled={controlsDisabled}
                  onChange={(event) => applyPatch({ limit: Number(event.target.value) })}
                >
                  {limitOptions.map((option) => (
                    <option key={option} value={option}>{limitOptionLabel(config.type, option)}</option>
                  ))}
                </select>
                <p className="field-hint tl-charts-field-hint">{limitFieldHint}</p>
              </div>
            </div>

            <div className="tl-charts-run-block">
              <button
                type="button"
                className="btn btn-primary tl-charts-run"
                data-testid="chart-run"
                onClick={handleRun}
                disabled={runDisabled}
                aria-busy={status === 'loading' || result.loading}
              >
                {status === 'loading' || result.loading ? <span className="spinner spinner-light" aria-hidden="true" /> : <Sparkles size={15} aria-hidden="true" />}
                Generate chart
              </button>
              <p className="tl-charts-run-hint">Updates automatically as you adjust · 250ms debounce, or generate manually</p>
            </div>

            <div className="tl-charts-sql">
              <button
                type="button"
                className={`tl-charts-sql-toggle${sqlOpen ? ' is-open' : ''}`}
                data-testid="chart-sql-toggle"
                aria-expanded={sqlOpen}
                aria-controls={SQL_PANEL_ID}
                onClick={() => setSqlOpen((open) => !open)}
              >
                <span className="tl-charts-sql-toggle-label">
                  <Code2 size={14} aria-hidden="true" />
                  <span>View generated SQL</span>
                  <span className="tl-charts-sql-lang">DUCKDB</span>
                </span>
                <ChevronDown size={15} className="tl-charts-chevron" aria-hidden="true" />
              </button>
              <div id={SQL_PANEL_ID} className="tl-charts-sql-panel" hidden={!sqlOpen}>
                <div className="tl-charts-sql-bar">
                  <span className="tl-charts-sql-bar-label">Aggregate query · read-only · based on current result</span>
                  <button
                    type="button"
                    className="tl-charts-copy-btn"
                    data-testid="chart-sql-copy"
                    onClick={() => { void handleCopySql(); }}
                    disabled={!buildOk}
                  >
                    {copied ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
                    {copied ? 'Copied' : 'Copy SQL'}
                  </button>
                </div>
                <pre className="tl-charts-sql-pre" data-testid="chart-sql-preview">{buildOk ? chartSql : '-- Configuration is incomplete. Finish the fields above to generate DuckDB aggregate SQL here.'}</pre>
              </div>
            </div>

            <div className="tl-charts-data-hint">
              <span className="tl-charts-data-icon"><Database size={15} aria-hidden="true" /></span>
              <div className="tl-charts-data-text">
                <strong title={dataset?.name ?? 'Untitled data'}>{dataset?.name ?? 'Untitled data'}</strong>
                <span>{resultSummary}</span>
              </div>
              <span className="badge badge-muted tl-charts-data-badge">{dataScopeBadge}</span>
            </div>
          </aside>

          <div className="tl-charts-main">
            <section className="tl-charts-chart card" aria-label="Chart canvas">
              <div className="tl-charts-chart-head">
                <div className="tl-charts-chart-head-left">
                  <span className="tl-charts-live"><span className="tl-charts-live-dot" aria-hidden="true" />LIVE CANVAS</span>
                  <span className="tl-charts-chart-type">{typeMeta.label}</span>
                  <span className="tl-charts-chart-state">{headerState}</span>
                </div>
                <div className="tl-charts-chart-head-right">
                  {loaded && status === 'ready' && configSynced && !isBusy ? (
                    <span className="tl-charts-elapsed"><Clock3 size={11} aria-hidden="true" />{loaded.elapsedMs} ms · computed locally</span>
                  ) : null}
                  <span className="tl-charts-engine-tag">ECharts 6</span>
                </div>
              </div>
              <div className="tl-charts-canvas-shell">
                <div
                  ref={canvasRef}
                  className="tl-charts-canvas"
                  data-testid="chart-canvas"
                  role="img"
                  aria-label={loaded ? buildChartAriaLabel(loaded.data, loaded.config) : 'Chart canvas (waiting for data)'}
                />

                {isBusy ? (
                  <div className="tl-charts-overlay tl-charts-overlay-loading" data-testid="chart-loading" role="status" aria-live="polite">
                    {!loaded ? (
                      <div className="tl-charts-skeleton" aria-hidden="true">
                        {[36, 62, 48, 78, 42, 88, 56, 70, 32].map((height, index) => (
                          <span key={index} className="skeleton" style={{ height: `${height}%` }} />
                        ))}
                      </div>
                    ) : null}
                    <div className="tl-charts-loading-pill">
                      <span className="spinner" aria-hidden="true" />
                      <span>{result.loading ? 'Refreshing current result…' : 'Aggregating…'}</span>
                      <span className="tl-charts-loading-sub">{result.loading ? 'Waiting for Data preview to sync' : delayHint === 'chart' ? 'Runs locally · 250ms debounce' : ''}</span>
                    </div>
                  </div>
                ) : null}

                {showError && effectiveError ? (
                  <div className="tl-charts-overlay tl-charts-overlay-error" data-testid="chart-error" role="alert">
                    <div className="tl-charts-state-card">
                      <div className="tl-charts-state-icon is-error"><AlertTriangle size={22} aria-hidden="true" /></div>
                      <div className="tl-charts-state-copy">
                        <h3>The chart didn't render</h3>
                        <p>{friendlyError(effectiveError)}</p>
                        <details className="tl-charts-error-details">
                          <summary><ChevronDown size={13} aria-hidden="true" /> View error details and SQL</summary>
                          <div className="tl-charts-error-body">
                            {effectiveError.sql ? <pre>{effectiveError.sql}</pre> : null}
                            <pre className="tl-charts-error-raw">{cleanDuckError(effectiveError.message)}</pre>
                          </div>
                        </details>
                        <div className="tl-charts-state-actions">
                          {effectiveError.source === 'result' ? (
                            <button type="button" className="btn btn-primary btn-sm" onClick={() => bumpQueryNonce()} data-testid="chart-retry">
                              <RefreshCw size={13} aria-hidden="true" /> Retry current query
                            </button>
                          ) : effectiveError.source === 'chart' ? (
                            <button type="button" className="btn btn-primary btn-sm" onClick={handleRun} data-testid="chart-retry">
                              <RotateCcw size={13} aria-hidden="true" /> Retry chart query
                            </button>
                          ) : null}
                          <button type="button" className="btn btn-ghost btn-sm" onClick={handleGoPreview}>Back to Data preview</button>
                        </div>
                      </div>
                    </div>
                  </div>
                ) : null}

                {showEmpty ? (
                  <div className="tl-charts-overlay tl-charts-overlay-empty" data-testid="chart-empty">
                    <div className="tl-charts-state-card">
                      <div className="tl-charts-state-icon"><EmptyIcon size={22} aria-hidden="true" /></div>
                      <div className="tl-charts-state-copy">
                        <h3>{emptyTitle}</h3>
                        <p>{emptyDescription}</p>
                        {visibleIssues.length > 0 ? (
                          <ul className="tl-charts-empty-issues">
                            {visibleIssues.map((issue) => <li key={issue.field + ':' + issue.code}>{issue.message}</li>)}
                          </ul>
                        ) : null}
                        <div className="tl-charts-state-actions">
                          {columns.length > 0 && !buildOk && config.type !== 'bar' ? (
                            <button type="button" className="btn btn-outline btn-sm" onClick={() => handleTypeChange('bar')}>
                              <ChartColumn size={13} aria-hidden="true" /> Switch to bar chart
                            </button>
                          ) : null}
                          {isBarLike && config.aggregate !== 'count' && loaded && pointCount === 0 ? (
                            <button type="button" className="btn btn-outline btn-sm" onClick={() => applyPatch({ aggregate: 'count' })}>
                              <RefreshCw size={13} aria-hidden="true" /> Switch to count
                            </button>
                          ) : null}
                          {columns.length === 0 && !result.loading ? (
                            <button type="button" className="btn btn-outline btn-sm" onClick={handleGoPreview}>
                              <Table2 size={13} aria-hidden="true" /> Go to Data preview
                            </button>
                          ) : null}
                        </div>
                      </div>
                    </div>
                  </div>
                ) : null}
              </div>
            </section>

            <section className="tl-charts-insights card" data-testid="chart-summary" aria-label="Insight summary">
              <div className="tl-charts-insights-head">
                <div className="tl-charts-insights-title">
                  <span className="tl-charts-insights-icon"><Sparkles size={14} aria-hidden="true" /></span>
                  <div>
                    <span className="eyebrow no-line">INSIGHT</span>
                    <h2 className="tl-charts-insights-heading">Insight summary</h2>
                  </div>
                </div>
                <span className="tl-charts-insights-tag">Based on the current chart · auto-calculated</span>
              </div>
              <div className={`tl-charts-insight-body${isBusy && insight.chips.length > 0 ? ' is-dim' : ''}`} data-testid="chart-insight">
                {insight.chips.length > 0 ? (
                  <>
                    <div className="tl-charts-insight-grid">
                      {insight.chips.map((chip) => (
                        <div className={`tl-charts-insight-chip is-${chip.tone ?? 'neutral'}`} key={chip.key}>
                          <span className="tl-charts-insight-label">{chip.label}</span>
                          <strong className="tl-charts-insight-value" title={chip.value}>{chip.value}</strong>
                          {chip.hint ? <span className="tl-charts-insight-hint" title={chip.hint}>{chip.hint}</span> : null}
                        </div>
                      ))}
                    </div>
                    <p className="tl-charts-insight-narrative">{insight.narrative}</p>
                    {loaded && loaded.config.type === 'scatter' && loaded.data.type === 'scatter' && loaded.data.points.length >= 5000 ? (
                      <p className="tl-charts-insight-footnote">Scatter insights use the first 5,000 valid points currently shown; no random sampling.</p>
                    ) : null}
                  </>
                ) : (
                  <p className="tl-charts-insight-placeholder">
                    {isBusy ? 'Recalculating insights for the new result…' : 'Once a chart is generated, group counts, top groups, and value relationships are calculated here automatically.'}
                  </p>
                )}
              </div>
            </section>
          </div>
        </div>
      </div>
    </div>
  );
}

function normalizeRowsSafe(type: ChartType, rows: QueryResultMeta['rows']): ChartData {
  // Local import indirection keeps the query effect body compact and guards
  // against a malformed engine payload by treating non-arrays as empty.
  return normalizeChartRows(type, Array.isArray(rows) ? rows : []);
}

export default ChartsPage;

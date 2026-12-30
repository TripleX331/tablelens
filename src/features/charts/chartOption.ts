// ECharts option builders for the chart exploration page.
// Kept separate from React so the visual grammar stays easy to read and tune.
import { graphic } from 'echarts/core';
import type { EChartsCoreOption } from 'echarts/core';
import type { ChartConfig } from '../../types';
import {
  AGGREGATE_META,
  CHART_AXIS_TEXT,
  CHART_BG,
  CHART_GRID,
  CHART_PALETTE,
  CHART_TYPE_META,
  SCATTER_MAX_POINTS,
  buildChartTitle,
  describeCorrelation,
  formatFullNumber,
  formatNumber,
  formatPercent,
  metricDisplayName,
  metricTooltipLabel,
  toFiniteNumber,
  type BoxGroup,
  type ChartData,
} from './chartBuilder';

export const CHART_FONT = "'Manrope Variable', 'Manrope', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'Noto Sans SC', system-ui, sans-serif";
const MONO_FONT = "'JetBrains Mono Variable', 'JetBrains Mono', 'Cascadia Code', Consolas, monospace";

const INK = '#18241e';
const MUTED = '#67736b';
const FAINT = '#8c958d';
const FOREST = CHART_PALETTE[0];
const CORAL = CHART_PALETTE[1];
const AXIS_LINE = '#d9d3c5';
const WATERMARK = '#b6b0a2';

export interface BuildChartOptionInput {
  data: ChartData;
  config: ChartConfig;
  /** Rendered chart container width (px); used for box widths & label density. */
  width?: number;
}

export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function valuePair(value: number): { compact: string; exact: string | null } {
  const compact = formatNumber(value);
  const exact = formatFullNumber(value);
  return { compact, exact: exact !== compact ? exact : null };
}

interface TooltipRowOptions {
  color?: string;
  strong?: boolean;
  accent?: boolean;
}

function tooltipRow(label: string, value: string, exact: string | null, opts: TooltipRowOptions = {}): string {
  const dot = opts.color ? `<i style="display:inline-block;width:7px;height:7px;border-radius:2px;background:${opts.color};margin-right:5px;"></i>` : '';
  const exactLine = exact
    ? `<div style="font-family:${MONO_FONT};font-size:9.5px;color:${FAINT};text-align:right;margin-top:1px;letter-spacing:-0.01em;">${escapeHtml(exact)}</div>`
    : '';
  return [
    '<div style="display:flex;justify-content:space-between;align-items:baseline;gap:20px;">',
    `<span style="font-size:11px;color:${opts.accent ? CORAL : MUTED};white-space:nowrap;">${dot}${escapeHtml(label)}</span>`,
    `<span style="text-align:right;"><span style="font-size:12px;font-weight:${opts.strong ? 750 : 650};color:${INK};font-variant-numeric:tabular-nums;">${escapeHtml(value)}</span>${exactLine}</span>`,
    '</div>',
  ].join('');
}

function tooltipFrame(header: string, title: string, rows: string[], footer?: string): string {
  const footerHtml = footer
    ? `<div style="margin-top:7px;padding-top:6px;border-top:1px dashed #ddd7c9;font-size:10px;color:${FAINT};line-height:1.55;">${footer}</div>`
    : '';
  return [
    `<div style="font-family:${CHART_FONT};min-width:168px;max-width:300px;">`,
    `<div style="font-family:${MONO_FONT};font-size:9px;letter-spacing:0.12em;text-transform:uppercase;color:${FAINT};margin-bottom:5px;">${escapeHtml(header)}</div>`,
    `<div style="font-size:12.5px;font-weight:750;color:${INK};line-height:1.45;word-break:break-word;margin-bottom:7px;">${escapeHtml(title)}</div>`,
    rows.join(''),
    footerHtml,
    '</div>',
  ].join('');
}

const TOOLTIP_BASE: Record<string, unknown> = {
  confine: true,
  backgroundColor: 'rgba(251, 249, 244, 0.97)',
  borderColor: '#dcd6c8',
  borderWidth: 1,
  padding: [11, 13],
  textStyle: { fontFamily: CHART_FONT, fontSize: 12, color: INK },
  extraCssText: 'border-radius: 12px; box-shadow: 0 18px 44px -22px rgba(16,34,26,0.48); backdrop-filter: blur(6px);',
  transitionDuration: 0.12,
};

const AXIS_LABEL_BASE: Record<string, unknown> = {
  fontFamily: CHART_FONT,
  fontSize: 11,
  color: CHART_AXIS_TEXT,
  fontWeight: 500,
};

const SPLIT_LINE = { show: true, lineStyle: { color: CHART_GRID, width: 1, type: 'solid' as const } };

function compactAxisLabel(value: unknown): string {
  const n = typeof value === 'number' ? value : toFiniteNumber(value);
  return n === null ? String(value ?? '') : formatNumber(n);
}

function shortCategory(label: string, max = 9): string {
  const chars = Array.from(label);
  return chars.length > max ? chars.slice(0, max).join('') + '…' : label;
}

function truncateNumber(value: number | null): string {
  return value === null ? '—' : formatNumber(value);
}

function titleBlock(title: string, width: number): Record<string, unknown> {
  const textWidth = Math.max(160, width - 48);
  return {
    text: title,
    subtext: 'Current cleaned result · computed locally',
    left: 22,
    top: 18,
    itemGap: 4,
    textStyle: {
      fontFamily: CHART_FONT, fontSize: 18, fontWeight: 700, color: INK,
      width: textWidth, overflow: 'truncate', ellipsis: '…',
    },
    subtextStyle: { fontFamily: CHART_FONT, fontSize: 11.5, fontWeight: 500, color: FAINT },
  };
}

function watermarkGraphic(): Record<string, unknown>[] {
  return [
    {
      type: 'text',
      right: 20,
      bottom: 9,
      silent: true,
      z: 2,
      style: {
        text: 'TableLens',
        fill: WATERMARK,
        fontFamily: CHART_FONT,
        fontSize: 10.5,
        fontWeight: 600,
      },
    },
  ];
}

function baseOption(title: string, width: number): Record<string, unknown> {
  return {
    backgroundColor: CHART_BG,
    animation: true,
    animationDuration: 520,
    animationDurationUpdate: 300,
    animationEasing: 'cubicOut',
    textStyle: { fontFamily: CHART_FONT, color: INK },
    title: titleBlock(title, width),
    graphic: watermarkGraphic(),
  };
}

function barLineRotation(count: number): { rotate: number; interval: number | 'auto'; bottom: number } {
  if (count > 16) return { rotate: 36, interval: 'auto', bottom: 52 };
  if (count > 5) return { rotate: 28, interval: 0, bottom: 48 };
  return { rotate: 0, interval: 0, bottom: 34 };
}

function boxRotation(count: number): { rotate: number; interval: number | 'auto'; bottom: number } {
  if (count > 12) return { rotate: 34, interval: 'auto', bottom: 50 };
  if (count > 4) return { rotate: 26, interval: 0, bottom: 46 };
  return { rotate: 0, interval: 0, bottom: 34 };
}

function computeBoxWidth(width: number, count: number): number {
  const plot = Math.max(260, width - 100);
  const band = plot / Math.max(1, count);
  return Math.max(9, Math.min(46, Math.floor(band * 0.46)));
}

interface AxisTooltipParam {
  name?: string;
  value?: unknown;
  dataIndex?: number;
  seriesType?: string;
}

function firstTooltipParam(params: unknown): AxisTooltipParam | null {
  const list = Array.isArray(params) ? params : [params];
  const p = list.find((item) => item && typeof item === 'object') as AxisTooltipParam | undefined;
  return p ?? null;
}

// ── Bar & line ───────────────────────────────────────────────────────────────

function buildBarLineOption(data: Extract<ChartData, { type: 'bar' | 'line' }>, config: ChartConfig, width: number): EChartsCoreOption {
  const points = data.points;
  const labels = points.map((p) => p.label);
  const values = points.map((p) => p.value);
  const isBar = data.type === 'bar';
  const total = values.reduce((acc, v) => acc + v, 0);
  const metricLabel = metricTooltipLabel(config);
  const metricName = metricDisplayName(config);
  const rotation = barLineRotation(labels.length);
  const axisLabel: Record<string, unknown> = {
    ...AXIS_LABEL_BASE,
    interval: rotation.interval,
    rotate: rotation.rotate,
    hideOverlap: true,
    margin: 12,
    formatter: (value: unknown) => shortCategory(String(value ?? ''), rotation.rotate ? 11 : 14),
  };

  const title = buildChartTitle(config);
  const option = baseOption(title, width);
  option.animation = true;
  option.grid = { left: 14, right: 24, top: 82, bottom: rotation.bottom, containLabel: true };
  option.tooltip = {
    ...TOOLTIP_BASE,
    trigger: 'axis',
    axisPointer: isBar
      ? { type: 'shadow', shadowStyle: { color: 'rgba(20, 58, 46, 0.055)' }, z: 0 }
      : { type: 'line', lineStyle: { color: 'rgba(29, 81, 64, 0.38)', width: 1, type: 'dashed' } },
    formatter: (params: unknown) => {
      const p = firstTooltipParam(params);
      if (!p) return '';
      const idx = typeof p.dataIndex === 'number' ? p.dataIndex : 0;
      const fullLabel = labels[idx] ?? String(p.name ?? '');
      const value = toFiniteNumber(p.value);
      if (value === null) return '';
      const info = valuePair(value);
      const rows = [tooltipRow(metricLabel, info.compact, info.exact, { color: isBar ? CORAL : FOREST, strong: true })];
      const footerBits: string[] = [];
      if (isBar) footerBits.push(`Rank ${idx + 1} of ${points.length}`);
      else footerBits.push(`Point ${idx + 1} of ${points.length}`);
      if (total > 0 && value > 0) footerBits.push(`${formatPercent(value / total)} of total`);
      return tooltipFrame(isBar ? 'Current group' : 'Current data point', fullLabel, rows, footerBits.join(' · '));
    },
  };
  option.xAxis = {
    type: 'category',
    data: labels,
    boundaryGap: isBar,
    axisTick: { show: false },
    axisLine: { lineStyle: { color: AXIS_LINE } },
    axisLabel,
  };
  option.yAxis = {
    type: 'value',
    axisLine: { show: false },
    axisTick: { show: false },
    axisLabel: { ...AXIS_LABEL_BASE, formatter: compactAxisLabel, margin: 10 },
    splitLine: SPLIT_LINE,
  };

  if (isBar) {
    let maxIndex = 0;
    for (let i = 1; i < values.length; i++) if (values[i] > values[maxIndex]) maxIndex = i;
    const radius: [number, number, number, number] = [6, 6, 0, 0];
    option.series = [{
      type: 'bar',
      name: metricName,
      data: values.map((value, index) => ({
        value,
        itemStyle: { color: index === maxIndex ? CORAL : FOREST, borderRadius: radius },
      })),
      barMaxWidth: 44,
      barCategoryGap: '38%',
      itemStyle: { borderRadius: radius },
      emphasis: {
        focus: 'series',
        itemStyle: { color: CORAL, shadowBlur: 16, shadowColor: 'rgba(234, 107, 69, 0.3)', shadowOffsetY: 5 },
      },
      label: {
        show: points.length <= 8,
        position: 'top',
        distance: 6,
        color: MUTED,
        fontFamily: CHART_FONT,
        fontSize: 10.5,
        fontWeight: 600,
        formatter: (params: unknown) => {
          const v = toFiniteNumber((params as { value?: unknown } | null)?.value);
          return v === null ? '' : formatNumber(v);
        },
      },
      animationDuration: 520,
      animationDelay: (idx: number) => Math.min(idx * 24, 260),
    }];
  } else {
    option.series = [{
      type: 'line',
      name: metricName,
      data: values,
      smooth: 0.32,
      symbol: 'circle',
      symbolSize: 6.5,
      showSymbol: true,
      lineStyle: {
        color: FOREST, width: 2.6, cap: 'round', join: 'round',
        shadowBlur: 12, shadowColor: 'rgba(29, 81, 64, 0.18)', shadowOffsetY: 6,
      },
      itemStyle: { color: FOREST, borderColor: CHART_BG, borderWidth: 2 },
      areaStyle: {
        origin: 'start',
        color: new graphic.LinearGradient(0, 0, 0, 1, [
          { offset: 0, color: 'rgba(29, 81, 64, 0.26)' },
          { offset: 0.55, color: 'rgba(29, 81, 64, 0.085)' },
          { offset: 1, color: 'rgba(29, 81, 64, 0.012)' },
        ]),
      },
      emphasis: {
        focus: 'series',
        scale: 1.9,
        itemStyle: { color: CORAL, borderColor: CHART_BG, borderWidth: 2.5, shadowBlur: 14, shadowColor: 'rgba(234, 107, 69, 0.35)' },
        lineStyle: { width: 3 },
      },
      blur: { lineStyle: { opacity: 0.24 }, areaStyle: { opacity: 0.3 }, itemStyle: { opacity: 0.3 } },
      animationDuration: 620,
    }];
  }
  return option as EChartsCoreOption;
}

// ── Scatter ──────────────────────────────────────────────────────────────────

function buildScatterOption(data: Extract<ChartData, { type: 'scatter' }>, config: ChartConfig, width: number): EChartsCoreOption {
  const points = data.points;
  const xName = config.xColumn || 'X axis';
  const yName = config.yColumn || 'Y axis';
  const sparse = points.length > 2500;
  const title = buildChartTitle(config);
  const option = baseOption(title, width);
  option.animation = !sparse;
  option.grid = { left: 30, right: 28, top: 82, bottom: 48, containLabel: true };
  option.tooltip = {
    ...TOOLTIP_BASE,
    trigger: 'item',
    formatter: (params: unknown) => {
      const p = firstTooltipParam(params);
      if (!p) return '';
      const raw = Array.isArray(p.value) ? p.value : [];
      const x = toFiniteNumber(raw[0]);
      const y = toFiniteNumber(raw[1]);
      if (x === null || y === null) return '';
      const xi = valuePair(x);
      const yi = valuePair(y);
      const idx = typeof p.dataIndex === 'number' ? p.dataIndex : 0;
      const rows = [
        tooltipRow(`X · ${xName}`, xi.compact, xi.exact, { color: CHART_PALETTE[3], strong: true }),
        tooltipRow(`Y · ${yName}`, yi.compact, yi.exact, { color: CORAL, strong: true }),
      ];
      return tooltipFrame('Data point', `Valid point ${idx + 1}`, rows, `Point limit ${formatFullNumber(Math.min(config.limit || SCATTER_MAX_POINTS, SCATTER_MAX_POINTS))} · showing ${formatFullNumber(points.length)}`);
    },
  };
  option.xAxis = {
    type: 'value',
    name: xName,
    nameLocation: 'middle',
    nameGap: 30,
    nameTextStyle: { color: MUTED, fontFamily: CHART_FONT, fontSize: 11, fontWeight: 600 },
    axisLine: { show: true, lineStyle: { color: AXIS_LINE } },
    axisTick: { show: false },
    axisLabel: { ...AXIS_LABEL_BASE, formatter: compactAxisLabel, margin: 10 },
    splitLine: SPLIT_LINE,
  };
  option.yAxis = {
    type: 'value',
    name: yName,
    nameLocation: 'middle',
    nameGap: 46,
    nameRotate: 90,
    nameTextStyle: { color: MUTED, fontFamily: CHART_FONT, fontSize: 11, fontWeight: 600 },
    axisLine: { show: false },
    axisTick: { show: false },
    axisLabel: { ...AXIS_LABEL_BASE, formatter: compactAxisLabel, margin: 10 },
    splitLine: SPLIT_LINE,
  };
  option.series = [{
    type: 'scatter',
    name: `${yName} × ${xName}`,
    data: points.map((p) => [p.x, p.y]),
    symbolSize: 9,
    large: false,
    progressive: 0,
    itemStyle: {
      color: 'rgba(234, 107, 69, 0.58)',
      borderColor: 'rgba(217, 83, 44, 0.82)',
      borderWidth: 0.8,
      shadowBlur: 6,
      shadowColor: 'rgba(234, 107, 69, 0.18)',
    },
    emphasis: {
      scale: 1.9,
      itemStyle: {
        color: FOREST,
        borderColor: CHART_BG,
        borderWidth: 1.5,
        shadowBlur: 12,
        shadowColor: 'rgba(20, 58, 46, 0.35)',
      },
    },
    animationDuration: sparse ? 240 : 640,
  }];
  return option as EChartsCoreOption;
}

// ── Box plot ─────────────────────────────────────────────────────────────────

function buildBoxOption(data: Extract<ChartData, { type: 'box' }>, config: ChartConfig, width: number): EChartsCoreOption {
  const groups: BoxGroup[] = data.groups;
  const labels = groups.map((g) => g.label);
  const boxWidth = computeBoxWidth(width, groups.length);
  const rotation = boxRotation(labels.length);
  const valueName = config.yColumn || 'Value';
  const title = buildChartTitle(config);
  const option = baseOption(title, width);
  option.grid = { left: 14, right: 24, top: 82, bottom: rotation.bottom, containLabel: true };
  option.tooltip = {
    ...TOOLTIP_BASE,
    trigger: 'item',
    formatter: (params: unknown) => {
      const p = firstTooltipParam(params);
      if (!p) return '';
      const raw = Array.isArray(p.value) ? p.value : [];
      const nums = raw.map((v) => toFiniteNumber(v));
      if (nums.length < 5 || nums.slice(0, 5).some((v) => v === null)) return '';
      const [min, q1, median, q3, max] = nums as number[];
      const idx = typeof p.dataIndex === 'number' ? p.dataIndex : 0;
      const groupLabel = labels[idx] ?? String(p.name ?? '');
      const row = (label: string, value: number, opts: TooltipRowOptions = {}) => {
        const info = valuePair(value);
        return tooltipRow(label, info.compact, info.exact, opts);
      };
      const rows = [
        row('Maximum', max, { color: FOREST }),
        row('Upper quartile Q3', q3, { color: FOREST }),
        row('Median', median, { color: CORAL, strong: true }),
        row('Lower quartile Q1', q1, { color: FOREST }),
        row('Minimum', min, { color: FOREST }),
      ];
      return tooltipFrame('Five-number summary', groupLabel, rows, `Metric "${escapeHtml(valueName)}" · box spans Q1–Q3; whiskers reach the min and max`);
    },
  };
  option.xAxis = {
    type: 'category',
    data: labels,
    boundaryGap: true,
    axisTick: { show: false },
    axisLine: { lineStyle: { color: AXIS_LINE } },
    axisLabel: {
      ...AXIS_LABEL_BASE,
      interval: rotation.interval,
      rotate: rotation.rotate,
      hideOverlap: true,
      margin: 12,
      formatter: (value: unknown) => shortCategory(String(value ?? ''), 11),
    },
  };
  option.yAxis = {
    type: 'value',
    axisLine: { show: false },
    axisTick: { show: false },
    axisLabel: { ...AXIS_LABEL_BASE, formatter: compactAxisLabel, margin: 10 },
    splitLine: SPLIT_LINE,
  };
  option.series = [
    {
      type: 'boxplot',
      name: `Five-number summary · ${valueName}`,
      data: groups.map((g) => [g.min, g.q1, g.median, g.q3, g.max]),
      boxWidth,
      itemStyle: {
        color: 'rgba(29, 81, 64, 0.14)',
        borderColor: FOREST,
        borderWidth: 1.8,
        borderType: 'solid',
      },
      emphasis: {
        itemStyle: { color: 'rgba(29, 81, 64, 0.22)', borderColor: FOREST, borderWidth: 2.2, shadowBlur: 10, shadowColor: 'rgba(20, 58, 46, 0.18)' },
      },
      animationDuration: 520,
      animationDelay: (idx: number) => Math.min(idx * 28, 280),
    },
    {
      // ECharts boxplot uses one style for the whole box path; overlay a coral
      // median bar so the median reads at a glance.
      type: 'scatter',
      name: 'Median',
      silent: true,
      z: 12,
      symbol: 'rect',
      symbolSize: [Math.max(9, boxWidth - 2), 3],
      data: groups.map((g, i) => [i, g.median]),
      itemStyle: { color: CORAL, borderColor: CORAL, borderWidth: 0.5 },
      emphasis: { disabled: true },
      tooltip: { show: false },
      animation: false,
    },
  ];
  return option as EChartsCoreOption;
}

export function buildChartOption(input: BuildChartOptionInput): EChartsCoreOption {
  const { data, config } = input;
  const width = Math.max(320, Math.round(input.width || 760));
  if (data.type === 'bar' || data.type === 'line') return buildBarLineOption(data, config, width);
  if (data.type === 'scatter') return buildScatterOption(data, config, width);
  if (data.type === 'box') return buildBoxOption(data, config, width);
  return {} as EChartsCoreOption;
}

export function chartSubtitleFor(config: ChartConfig): string {
  const meta = CHART_TYPE_META[config.type];
  return `${meta?.label ?? config.type} · computed locally`;
}

export function chartInsightCue(config: ChartConfig, value: number | null, total: number): string {
  if (config.type === 'bar' && value !== null && total > 0) return `${formatPercent(value / total)} of total`;
  if (config.type === 'scatter') return describeCorrelation(value);
  const agg = AGGREGATE_META[config.aggregate];
  return agg ? `Aggregation: ${agg.label}` : '';
}

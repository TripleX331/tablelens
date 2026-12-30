import { useId } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import {
  Activity, ChevronDown, ChevronRight, Copy, Info, PieChart, ShieldCheck, Table2,
} from 'lucide-react';
import type { ProfileIssue } from '../../types';
import {
  GRADES, SCORE_RULES, type HealthAssessment,
} from './scoring';
import {
  formatCount, formatDuration, formatInt, formatRate, severityLabel,
} from './format';

export interface ProfileHeroProps {
  assessment: HealthAssessment;
  isLoading: boolean;
  overviewReady: boolean;
  rowCount: number;
  totalColumns: number;
  elapsedMs: number;
  onIssueClick: (issue: ProfileIssue) => void;
}

function fmtPenalty(value: number): string {
  if (!Number.isFinite(value) || value === 0) return '0';
  return String(Math.round(value * 100) / 100);
}

interface ScoreRingProps {
  score: number;
  color: string;
  active: boolean;
  display: string;
  glowId: string;
}

function ScoreRing({ score, color, active, display, glowId }: ScoreRingProps) {
  const radius = 62;
  const circumference = 2 * Math.PI * radius;
  const clamped = Math.max(0, Math.min(100, score));
  const offset = circumference * (1 - clamped / 100);
  return (
    <div className="profile-ring-wrap">
      <svg className="profile-ring" viewBox="0 0 160 160" role="img" aria-label={active ? `Health score ${clamped} out of 100` : 'Calculating health score'}>
        <defs>
          <filter id={glowId} x="-30%" y="-30%" width="160%" height="160%">
            <feGaussianBlur stdDeviation="2.6" result="blur" />
            <feMerge>
              <feMergeNode in="blur" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>
        <circle cx="80" cy="80" r="72" className="profile-ring-ticks" />
        <circle cx="80" cy="80" r={radius} className="profile-ring-track" />
        <circle
          cx="80"
          cy="80"
          r={radius}
          className="profile-ring-value"
          stroke={active ? color : 'rgba(255,255,255,0.22)'}
          strokeDasharray={circumference}
          strokeDashoffset={active ? offset : circumference}
          transform="rotate(-90 80 80)"
          filter={active ? `url(#${glowId})` : undefined}
        />
      </svg>
      <div className="profile-ring-center">
        <span className="profile-ring-caption">Health score</span>
        <span className="profile-ring-number" data-testid="profile-score-value">{display}</span>
        <span className="profile-ring-total">/ 100</span>
      </div>
    </div>
  );
}

interface MetricProps {
  icon: ReactNode;
  label: string;
  value: ReactNode;
  unit?: string;
  sub: string;
  tone?: 'good' | 'warn' | 'alert' | 'neutral' | 'pending';
}

function Metric({ icon, label, value, unit, sub, tone = 'neutral' }: MetricProps) {
  return (
    <div className={`profile-metric is-${tone}`}>
      <div className="profile-metric-head">
        <span className="profile-metric-icon">{icon}</span>
        <span className="profile-metric-label">{label}</span>
      </div>
      <div className={`profile-metric-value ${tone === 'pending' ? 'is-pending' : ''}`}>
        {value}
        {unit ? <small>{unit}</small> : null}
      </div>
      <div className="profile-metric-sub">{sub}</div>
    </div>
  );
}

const RULE_LINES: Array<{ label: string; expr: string }> = [
  { label: 'Missing cells', expr: `min(${SCORE_RULES.missingCap}, missing rate × 100 × ${SCORE_RULES.missingFactor})` },
  { label: 'High-missing columns (missing rate ≥ 30%)', expr: `−${SCORE_RULES.highMissingPerColumn} each · max −${SCORE_RULES.highMissingCap}` },
  { label: 'Empty columns (no valid values)', expr: `−${SCORE_RULES.emptyPerColumn} each · max −${SCORE_RULES.emptyCap}` },
  { label: 'Duplicate rows (share > 1%)', expr: `min(${SCORE_RULES.duplicateCap}, share × 100 × ${SCORE_RULES.duplicateFactor})` },
  { label: 'Constant columns (unique values ≤ 1, non-empty)', expr: `−${SCORE_RULES.constantPerColumn} each · max −${SCORE_RULES.constantCap}` },
  { label: 'Outlier-heavy columns (outliers > rows × 1%)', expr: `−${SCORE_RULES.outlierPerColumn} each · max −${SCORE_RULES.outlierCap}` },
];

export function ProfileHero({
  assessment, isLoading, overviewReady, rowCount, totalColumns, elapsedMs, onIssueClick,
}: ProfileHeroProps) {
  const glowId = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const {
    hasData, profiledColumns, failedColumns, remainingColumns, issueTotal, issues, severityCounts,
    completeness, missingCells, totalCells, duplicateRows, duplicateRate, penalties, score, grade,
  } = assessment;

  const showScore = hasData || !isLoading;
  const gradeColor = showScore ? GRADES[grade].color : '#f2c66d';
  const gradeText = showScore ? assessment.gradeLabel : 'Scanning';
  const displayScore = showScore ? String(score) : '—';
  const activeRing = showScore;

  // ── Verdict copy ───────────────────────────────────────────────────────────
  let verdict: string;
  let verdictSub: string;
  if (isLoading) {
    if (profiledColumns === 0) {
      verdict = overviewReady ? 'Overview ready — profiling column by column.' : 'Reading the raw data — your profile verdict is coming up.';
      verdictSub = overviewReady
        ? `${formatCount(rowCount)} rows × ${formatCount(totalColumns)} cols — computing the first column's distribution and missing values…`
        : 'Counting rows and duplicate rows first, then checking each column for missing values, distribution, and outliers.';
    } else {
      verdict = issueTotal > 0
        ? `Scanned ${profiledColumns} of ${totalColumns} columns — ${issueTotal} ${issueTotal === 1 ? 'signal' : 'signals'} found.`
        : `Scanned ${profiledColumns} of ${totalColumns} columns — no obvious issues so far.`;
      verdictSub = `Live estimate — still scanning${failedColumns > 0 ? ` · ${failedColumns} failed` : ''} · based on raw imported data`;
    }
  } else {
    verdict = assessment.verdict;
    verdictSub = `Scanned ${profiledColumns} of ${totalColumns} columns · ${formatCount(rowCount)} rows · based on raw imported data${failedColumns > 0 ? ` · ${failedColumns} incomplete` : ''}${remainingColumns > 0 ? ` · ${remainingColumns} pending` : ''}`;
  }

  // ── Overview metric blocks ────────────────────────────────────────────────
  const completenessTone: MetricProps['tone'] = !hasData ? 'pending' : completeness >= 0.99 ? 'good' : completeness >= 0.9 ? 'neutral' : 'warn';
  const completenessSub = hasData
    ? missingCells === 0
      ? `No missing values · ${formatInt(totalCells)} cells`
      : `${formatInt(missingCells)} of ${formatInt(totalCells)} cells missing`
    : isLoading ? 'Waiting for column stats' : 'No usable column data yet';

  let duplicateValue: ReactNode;
  let duplicateSub: string;
  let duplicateTone: MetricProps['tone'] = 'neutral';
  if (!overviewReady) {
    duplicateValue = '—';
    duplicateSub = 'Counting duplicate rows…';
    duplicateTone = 'pending';
  } else if (duplicateRows === null) {
    duplicateValue = <span className="profile-metric-text">Not computed<span className="profile-metric-note">(large table)</span></span>;
    duplicateSub = 'Full-table duplicate comparison was skipped for large tables';
  } else {
    duplicateValue = formatCount(duplicateRows);
    duplicateSub = duplicateRate != null
      ? `${formatRate(duplicateRate)} of the table${duplicateRate > SCORE_RULES.duplicateThreshold ? ' · dedupe recommended' : ' · within a reasonable range'}`
      : 'No duplicate rows found';
    duplicateTone = duplicateRate != null && duplicateRate > SCORE_RULES.duplicateThreshold ? 'warn' : duplicateRows === 0 ? 'good' : 'neutral';
  }

  const tableCells = Math.max(0, rowCount) * Math.max(0, totalColumns);
  const signalParts: string[] = [];
  if (assessment.outlierColumns > 0) signalParts.push(`${assessment.outlierColumns} ${assessment.outlierColumns === 1 ? 'column' : 'columns'} with outliers`);
  if (assessment.emptyColumns > 0) signalParts.push(`${assessment.emptyColumns} empty ${assessment.emptyColumns === 1 ? 'column' : 'columns'}`);
  if (assessment.highMissingColumns > 0) signalParts.push(`${assessment.highMissingColumns} high-missing ${assessment.highMissingColumns === 1 ? 'column' : 'columns'}`);
  if (assessment.constantColumns > 0) signalParts.push(`${assessment.constantColumns} constant ${assessment.constantColumns === 1 ? 'column' : 'columns'}`);
  if (failedColumns > 0) signalParts.push(`${failedColumns} failed ${failedColumns === 1 ? 'column' : 'columns'}`);
  const signalSub = !hasData
    ? (isLoading ? 'Waiting for column stats' : 'No usable column data yet')
    : signalParts.length > 0
      ? signalParts.slice(0, 2).join(' · ') + (signalParts.length > 2 ? ` +${signalParts.length - 2} more` : '')
      : 'No columns with significant outliers';
  const signalTone: MetricProps['tone'] = !hasData ? 'pending' : issueTotal > 0 ? 'warn' : 'good';

  // ── Issues ─────────────────────────────────────────────────────────────────
  let issuesContent: ReactNode;
  if (issues.length > 0) {
    issuesContent = (
      <>
        {issues.map((issue) => {
          const clickable = Boolean(issue.column);
          const parts = (
            <>
              <span className={`profile-issue-dot profile-issue-dot--${issue.severity}`} aria-hidden="true" />
              <span className="profile-issue-body">
                <span className="profile-issue-title-row">
                  <span className="profile-issue-title">{issue.title}</span>
                  <span className={`profile-issue-sev profile-issue-sev--${issue.severity}`}>{severityLabel(issue.severity)}</span>
                </span>
                <span className="profile-issue-detail">{issue.detail}</span>
                {issue.column ? (
                  <span className="profile-issue-locate">
                    Jump to column <span className="mono profile-issue-col">{issue.column}</span>
                    <ChevronRight size={12} aria-hidden="true" />
                  </span>
                ) : null}
              </span>
            </>
          );
          if (clickable) {
            return (
              <button
                key={issue.id}
                type="button"
                className={`profile-issue profile-issue--${issue.severity} is-clickable`}
                data-testid="profile-issue"
                data-severity={issue.severity}
                data-column={issue.column}
                onClick={() => onIssueClick(issue)}
                title={`View details for “${issue.column}”`}
              >
                {parts}
              </button>
            );
          }
          return (
            <div
              key={issue.id}
              className={`profile-issue profile-issue--${issue.severity}`}
              data-testid="profile-issue"
              data-severity={issue.severity}
            >
              {parts}
            </div>
          );
        })}
        {isLoading ? (
          <div className="profile-issues-live-hint">
            <span className="spinner spinner-light" aria-hidden="true" />
            Still scanning the remaining columns — new signals will appear as they are found…
          </div>
        ) : null}
      </>
    );
  } else if (isLoading) {
    issuesContent = (
      <div className="profile-issues-loading" data-testid="profile-issues-loading">
        <span className="spinner spinner-light" aria-hidden="true" />
        <span>{overviewReady ? 'Checking each column for missing values, constants, and outliers…' : 'Reading the overview and checking for potential issues…'}</span>
      </div>
    );
  } else {
    issuesContent = (
      <div className="profile-issues-empty">
        <span className="profile-issues-empty-icon" aria-hidden="true"><ShieldCheck size={20} /></span>
        <div>
          <strong>No obvious issues — on to Clean.</strong>
          <span>Missing values, duplicates, empty columns, constant columns, and outliers are all within recommended thresholds.</span>
        </div>
      </div>
    );
  }

  const breakdownItems = [
    { label: 'Missing', value: penalties.missing },
    { label: 'High missing', value: penalties.highMissing },
    { label: 'Empty columns', value: penalties.emptyColumns },
    { label: 'Duplicates', value: penalties.duplicates },
    { label: 'Constant columns', value: penalties.constantColumns },
    { label: 'Outliers', value: penalties.outliers },
  ];

  return (
    <section className="profile-hero" aria-label="Data health overview">
      <span className="profile-hero-grain" aria-hidden="true" />
      <div className="profile-hero-top">
        <div
          className={`profile-hero-score ${isLoading && !hasData ? 'is-scanning' : ''}`}
          data-testid="profile-score"
          data-score={showScore ? score : ''}
          data-grade={showScore ? grade : 'scanning'}
          style={{ '--grade-color': gradeColor } as CSSProperties}
        >
          <ScoreRing score={score} color={gradeColor} active={activeRing} display={displayScore} glowId={glowId} />
          <div className="profile-hero-score-meta">
            <span className="profile-hero-kicker">DATA HEALTH</span>
            <div className="profile-grade-row">
              <span className="profile-grade-pill">
                <span className="profile-grade-dot" aria-hidden="true" />
                {gradeText}
              </span>
              {isLoading && hasData ? (
                <span className="profile-live-pill"><span className="profile-live-dot" aria-hidden="true" />Live estimate</span>
              ) : null}
            </div>
            <span className="profile-grade-scale">≥90 Excellent · ≥75 Good · ≥60 Fair · &lt;60 At risk</span>
          </div>
        </div>

        <div className="profile-hero-lead">
          <h2 className="profile-verdict">{verdict}</h2>
          <p className="profile-verdict-sub">{verdictSub}</p>
          <details className="profile-rules">
            <summary>
              <span className="profile-rules-summary-main"><Info size={13} aria-hidden="true" /> Scoring rules</span>
              <span className="profile-rules-summary-hint">See the rules and this run's deductions</span>
              <ChevronDown size={13} className="profile-rules-chevron" aria-hidden="true" />
            </summary>
            <div className="profile-rules-body">
              <p className="profile-rules-intro">
                Starts at {SCORE_RULES.base}; each penalty is deducted, the total is rounded, and the floor is {SCORE_RULES.floor}. No usable column data scores 0. Grades: ≥90 Excellent / ≥75 Good / ≥60 Fair / &lt;60 At risk.
              </p>
              <ul className="profile-rules-list">
                {RULE_LINES.map((rule) => (
                  <li key={rule.label}>
                    <span>{rule.label}</span>
                    <em>{rule.expr}</em>
                  </li>
                ))}
              </ul>
              <div className="profile-rules-breakdown">
                <div className="profile-rules-chips">
                  {breakdownItems.map((item) => (
                    <span key={item.label} className={`profile-rule-chip ${item.value > 0 ? 'is-active' : ''}`}>
                      {item.label} <b>−{fmtPenalty(item.value)}</b>
                    </span>
                  ))}
                </div>
                <div className="profile-rules-total">
                  {hasData ? (
                    <>
                      <span>Base {SCORE_RULES.base} − penalties {fmtPenalty(penalties.total)}</span>
                      <strong>= {score} points</strong>
                    </>
                  ) : (
                    <span>Health score appears once column stats are ready</span>
                  )}
                </div>
              </div>
            </div>
          </details>
        </div>

        <div className="profile-overview-metrics" data-testid="profile-overview-metrics">
          <Metric
            icon={<PieChart size={14} strokeWidth={1.9} />}
            label="Completeness"
            value={hasData ? formatRate(completeness) : '—'}
            sub={completenessSub}
            tone={completenessTone}
          />
          <Metric
            icon={<Copy size={14} strokeWidth={1.9} />}
            label="Duplicate rows"
            value={duplicateValue}
            unit={overviewReady && duplicateRows !== null ? 'rows' : undefined}
            sub={duplicateSub}
            tone={duplicateTone}
          />
          <Metric
            icon={<Table2 size={14} strokeWidth={1.9} />}
            label="Data size"
            value={formatCount(rowCount)}
            unit="rows"
            sub={`${formatCount(totalColumns)} cols · ${formatCount(tableCells)} cells`}
            tone="neutral"
          />
          <Metric
            icon={<Activity size={14} strokeWidth={1.9} />}
            label="Issue signals"
            value={hasData ? String(issueTotal) : '—'}
            unit={hasData ? (issueTotal === 1 ? 'signal' : 'signals') : undefined}
            sub={signalSub}
            tone={signalTone}
          />
        </div>
      </div>

      <div className="profile-hero-divider" aria-hidden="true" />

      <div className="profile-issues-block">
        <div className="profile-issues-head">
          <div className="profile-issues-title">
            <span className="profile-hero-kicker">SIGNALS</span>
            <h3>
              Worth a look
              <span className="profile-issue-count" aria-label={`${issueTotal} ${issueTotal === 1 ? 'signal' : 'signals'}`}>{issueTotal}</span>
              {issueTotal > 0 ? (
                <span className="profile-issue-sev-summary">
                  {severityCounts.high > 0 ? `${severityCounts.high} to fix first` : severityCounts.medium > 0 ? `${severityCounts.medium} to review` : `${severityCounts.low} optional`}
                </span>
              ) : null}
            </h3>
          </div>
          <span className="profile-issues-hint">
            {issues.length > 0 ? 'Sorted by severity · click a signal with a column name to jump to its details' : 'Severity: Priority / Review / Optional'}
          </span>
        </div>
        <div className="profile-issues" data-testid="profile-issues">
          {issuesContent}
        </div>
        {issueTotal > issues.length ? (
          <p className="profile-issues-more">
            {issueTotal - issues.length} more {issueTotal - issues.length === 1 ? 'signal' : 'signals'} not listed here — check each column's status in All column details below.
          </p>
        ) : null}
      </div>

      {!isLoading && elapsedMs > 0 ? (
        <span className="profile-hero-stamp" aria-hidden="true">PROFILED IN {formatDuration(elapsedMs).toUpperCase()}</span>
      ) : null}
    </section>
  );
}

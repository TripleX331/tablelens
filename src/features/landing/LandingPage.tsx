import { useRef, useState } from 'react';
import type { DragEvent, ReactNode } from 'react';
import {
  Activity, AlertCircle, ArrowRight, ArrowUpRight, Braces, Check, ChevronRight, Clock,
  Database, Download, FileSpreadsheet, FileText, HardDrive, Layers, Lock, RefreshCw,
  ShieldCheck, Sparkles, Table2, Trash2, Upload, WifiOff, X, Zap,
} from 'lucide-react';
import { Brand } from '../../components/Brand';
import { SAMPLE_DATASETS } from '../../data/samples';
import type { SampleDataset } from '../../data/samples';
import type { EngineStatus } from '../../store/useAppStore';
import type { SavedWorkspace as WorkspaceType } from '../../types';
import {
  ACCEPTED_EXTENSIONS, SOURCE_FORMAT_LABELS, detectFormatFromName, formatBytes,
  formatCompactCount, formatCount, isLegacyXls,
} from '../../lib/fileMeta';
import { formatRelativeTime } from '../../lib/id';
import './landing.css';

export type { EngineStatus };

interface LandingPageProps {
  engineStatus: EngineStatus;
  engineError: string | null;
  engineVersion: string;
  engineOpfs: boolean;
  workspaces: WorkspaceType[];
  sampleBusyId: string | null;
  onRetryBoot: () => void;
  onFilesPicked: (files: File[]) => void;
  onSample: (sample: SampleDataset) => void;
  onOpenImport: () => void;
  onRestoreWorkspace: (ws: WorkspaceType) => void;
  onDeleteWorkspace: (ws: WorkspaceType) => void;
}

const SUPPORTED_EXT = ACCEPTED_EXTENSIONS;

const SAMPLE_ICONS: Record<string, ReactNode> = {
  orders: <Table2 size={19} strokeWidth={1.8} />,
  parquet: <Database size={19} strokeWidth={1.8} />,
  events: <Braces size={19} strokeWidth={1.8} />,
  xlsx: <FileSpreadsheet size={19} strokeWidth={1.8} />,
  gbk: <FileText size={19} strokeWidth={1.8} />,
};

const CAPABILITIES = [
  {
    n: '01',
    icon: <Activity size={20} strokeWidth={1.8} />,
    kicker: 'PROFILE',
    title: 'Profile first. Then get to work.',
    body: 'Drop in a file and every column is scanned automatically: missing rate, unique-value cardinality, min / max, quartiles, mean and variance, plus a quick histogram. A health score and issue signals put the mess right in front of you, instead of leaving you to guess your way through 100,000 rows.',
    note: 'Missing · Duplicates · Empty · Constant · Outliers',
    tone: 'dark',
  },
  {
    n: '02',
    icon: <Sparkles size={20} strokeWidth={1.8} />,
    kicker: 'PREPARE',
    title: 'Clean it without writing code.',
    body: 'Filter, deduplicate, drop empty rows, rename columns, change types, split or merge columns — all as undoable step cards. Every step compiles live into editable DuckDB SQL, so you can tidy up data without knowing SQL, then take over in the advanced panel whenever you want to go deeper.',
    note: 'Visual steps ⇄ editable SQL',
    tone: 'light',
  },
  {
    n: '03',
    icon: <Zap size={20} strokeWidth={1.8} />,
    kicker: 'EXPLORE',
    title: 'A million rows. Still smooth.',
    body: 'DuckDB-Wasm runs queries in a dedicated Worker, and the table renders only the few dozen rows in view. Each fetch is a 200-row window; sort by column, filter by value, freeze columns, and drag column widths — your data stays local, and the interface stays fluid.',
    note: 'DuckDB-Wasm · Virtual scrolling · Arrow',
    tone: 'light',
  },
  {
    n: '04',
    icon: <ShieldCheck size={20} strokeWidth={1.8} />,
    kicker: 'PRIVACY',
    title: 'Data stays on this device.',
    body: 'No backend, no account, no upload endpoint. Files move only between browser memory and your local OPFS workspace, and you can pick up the same analysis after closing the tab. Your finance and customer tables never have to be handed to yet another cloud.',
    note: '0 bytes uploaded · Local OPFS persistence',
    tone: 'lime',
  },
];

function MockHero() {
  return (
    <div className="hero-stage" aria-hidden="true">
      <div className="hero-stage-glow" />
      <div className="hero-stage-grid" />
      <div className="hero-panel">
        <div className="hero-panel-bar">
          <div className="hero-panel-file">
            <FileSpreadsheet size={14} />
            <span className="mono">orders_2025Q3.csv</span>
            <span className="hero-panel-dot" />
            <span className="hero-panel-ok">Parsed</span>
          </div>
          <span className="hero-panel-mode">LOCAL · OPFS</span>
        </div>
        <div className="hero-mock-table">
          <div className="hero-mock-row hero-mock-head">
            <span>Order</span><span>Region</span><span>Category</span><span>Amount</span><span>Status</span>
          </div>
          {[
            ['#0801', 'East China', 'Electronics', '¥1,299.00', 'Paid'],
            ['#0802', 'South China', 'Beauty & care', '¥468.50', 'Paid'],
            ['#0803', 'North China', 'Home & living', '¥2,980.00', 'Refunded'],
            ['#0804', 'Southwest', 'Fresh food', '¥199.00', 'Pending'],
            ['#0805', 'East China', 'Fashion & bags', '¥892.00', 'Paid'],
          ].map((r, i) => (
            <div className={`hero-mock-row${i === 2 ? ' is-focus' : ''}`} key={r[0]}>
              <span className="mono">{r[0]}</span>
              <span>{r[1]}</span>
              <span>{r[2]}</span>
              <span className="mono hero-mock-amount">{r[3]}</span>
              <span><i className={`hero-status ${r[4] === 'Refunded' ? 'is-warn' : r[4] === 'Pending' ? 'is-idle' : ''}`}>{r[4]}</i></span>
            </div>
          ))}
        </div>
        <div className="hero-panel-foot">
          <div className="hero-panel-bars">
            {[34, 48, 41, 62, 55, 72, 64, 84, 78, 96].map((h, i) => (
              <span key={i} style={{ height: `${h}%` }} className={i === 9 ? 'is-coral' : ''} />
            ))}
          </div>
          <div className="hero-panel-foot-text">
            <span>Sales by region</span>
            <strong>Auto-generated bar chart</strong>
          </div>
        </div>
      </div>

      <div className="hero-float hero-float-score">
        <div className="hero-score-ring" style={{ background: 'conic-gradient(var(--lime) 0 87%, rgba(20,58,46,0.12) 87% 100%)' }}>
          <div><strong>87</strong><span>/100</span></div>
        </div>
        <div>
          <span className="hero-float-kicker">Data health score</span>
          <strong>Mostly clean, with 2 signals</strong>
          <div className="hero-float-tags"><i>12 bad rows isolated</i><i>2 high-missing cols</i></div>
        </div>
      </div>

      <div className="hero-float hero-float-clean">
        <div className="hero-clean-icon"><Sparkles size={16} /></div>
        <div>
          <span className="hero-float-kicker">Profiling complete</span>
          <strong>Missing values, duplicates, and outliers at a glance</strong>
        </div>
        <Check size={16} className="hero-clean-check" />
      </div>

      <div className="hero-float hero-float-pill">
        <Download size={15} />
        <span>CSV → Parquet</span>
        <em>-78%</em>
      </div>
    </div>
  );
}

export function LandingPage(props: LandingPageProps) {
  const {
    engineStatus, engineError, engineVersion, engineOpfs, workspaces, sampleBusyId,
    onRetryBoot, onFilesPicked, onSample, onOpenImport, onRestoreWorkspace, onDeleteWorkspace,
  } = props;
  const inputRef = useRef<HTMLInputElement | null>(null);
  const dragDepth = useRef(0);
  const [pageDrag, setPageDrag] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const engineReady = engineStatus === 'ready';
  const engineBooting = engineStatus === 'booting' || engineStatus === 'idle';

  const hasFiles = (event: DragEvent) => Array.from(event.dataTransfer?.types ?? []).includes('Files');

  const acceptFiles = (incoming: File[]) => {
    if (incoming.length === 0) return;
    const accepted: File[] = [];
    const legacy: string[] = [];
    const unknown: string[] = [];
    for (const f of incoming) {
      if (!f.name) continue;
      if (isLegacyXls(f.name)) { legacy.push(f.name); continue; }
      if (!detectFormatFromName(f.name)) { unknown.push(f.name); continue; }
      if (f.size === 0) { unknown.push(f.name); continue; }
      accepted.push(f);
    }
    const messages: string[] = [];
    if (legacy.length) messages.push(`Legacy .xls files aren't supported yet (${legacy.slice(0, 2).join(', ')}${legacy.length > 2 ? ', and more' : ''}). Save them as .xlsx or .csv first.`);
    if (unknown.length) messages.push(`Ignored unsupported or empty files: ${unknown.slice(0, 3).join(', ')}${unknown.length > 3 ? ', and more' : ''}.`);
    setLocalError(messages.length ? messages.join(' ') : null);
    if (accepted.length) onFilesPicked(accepted);
  };

  const onRootDragEnter = (e: DragEvent<HTMLDivElement>) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth.current += 1;
    setPageDrag(true);
  };
  const onRootDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  };
  const onRootDragLeave = (e: DragEvent<HTMLDivElement>) => {
    if (!hasFiles(e)) return;
    dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (dragDepth.current === 0) setPageDrag(false);
  };
  const onRootDrop = (e: DragEvent<HTMLDivElement>) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth.current = 0;
    setPageDrag(false);
    acceptFiles(Array.from(e.dataTransfer.files ?? []));
  };

  const openPicker = () => inputRef.current?.click();

  const enginePill = engineBooting ? (
    <span className="landing-engine is-booting"><span className="spinner" /> Waking up the local engine…</span>
  ) : engineStatus === 'error' ? (
    <span className="landing-engine is-error"><AlertCircle size={14} /> Local engine failed to start</span>
  ) : (
    <span className="landing-engine is-ready"><span className="landing-engine-dot" /> <span className="landing-engine-prefix">Local engine </span>ready · DuckDB {engineVersion.replace(/^v/, '')}</span>
  );

  return (
    <div
      className={`landing${pageDrag ? ' is-dragging' : ''}`}
      data-testid="landing-page"
      onDragEnter={onRootDragEnter}
      onDragOver={onRootDragOver}
      onDragLeave={onRootDragLeave}
      onDrop={onRootDrop}
    >
      <input
        ref={inputRef}
        data-testid="landing-file-input"
        className="sr-only"
        type="file"
        multiple
        accept={SUPPORTED_EXT.join(',')}
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = '';
          acceptFiles(files);
        }}
      />

      <header className="landing-nav">
        <a href="#top" className="landing-brand" aria-label="TableLens home">
          <Brand size={40} tone="light" tagline={false} />
        </a>
        <nav className="landing-links" aria-label="Page navigation">
          <a href="#capabilities">What it does</a>
          <a href="#samples">Sample data</a>
          <a href="#privacy">Local privacy</a>
          {workspaces.length > 0 ? <a href="#workspaces">Local workspaces</a> : null}
        </nav>
        <div className="landing-nav-right">
          <span data-testid="landing-engine-status">{enginePill}</span>
          <button type="button" className="btn btn-outline btn-sm landing-nav-cta" onClick={onOpenImport}>
            <Upload size={14} /> Import files
          </button>
        </div>
      </header>

      <main id="top" className="landing-main">
        {engineStatus === 'error' ? (
          <div className="landing-boot-error" role="alert">
            <AlertCircle size={18} />
            <div className="grow">
              <strong>The local compute engine didn't start</strong>
              <span>{engineError || 'Refresh the page, or check that your browser supports WebAssembly.'}</span>
            </div>
            <button type="button" className="btn btn-outline btn-sm" onClick={onRetryBoot}><RefreshCw size={14} /> Retry</button>
          </div>
        ) : null}

        <section className="hero" data-testid="landing-hero">
          <div className="hero-copy">
            <div className="eyebrow hero-eyebrow"><span className="hero-live-dot" /> LOCAL-FIRST DATA WORKBENCH</div>
            <h1 className="hero-h1">
              <span>Drop a <em className="hero-num">500 MB</em> file,</span>
              <span className="hero-h1-serif"><span className="hero-mark">into your browser.</span></span>
            </h1>
            <p className="hero-lede">
              No lag, no uploads, no setup. TableLens opens huge CSV, Parquet, JSONL, and Excel files right on your device,{' '}
              <strong>profiles and cleans them visually</strong>, then converts them into the format your business needs.
            </p>
            <div className="hero-actions">
              <button type="button" className="btn btn-primary btn-lg hero-primary" onClick={openPicker}>
                <Upload size={17} /> Drop in a file, start profiling
              </button>
              <a href="#samples" className="btn btn-outline btn-lg hero-secondary">
                Explore sample data <ArrowRight size={16} />
              </a>
            </div>
            <div className="hero-trust">
              <span><ShieldCheck size={14} /> Files are processed only on this device</span>
              <i />
              <span><WifiOff size={14} /> 0 bytes uploaded</span>
              <i />
              <span><Lock size={14} /> No sign-up</span>
            </div>
            <div className="hero-stats">
              <div><strong>6</strong><span>formats read directly</span></div>
              <div><strong>1M</strong><span>rows, virtual scrolling</span></div>
              <div><strong>4</strong><span>formats to export</span></div>
              <div><strong>0</strong><span>data leaves your device</span></div>
            </div>
          </div>
          <MockHero />
        </section>

        <section className="landing-drop-section" aria-label="Import files">
          <div
            className={`landing-drop${pageDrag ? ' is-active' : ''}`}
            data-testid="landing-dropzone"
            role="button"
            tabIndex={0}
            onClick={openPicker}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openPicker(); } }}
          >
            <div className="landing-drop-icon"><Upload size={23} strokeWidth={1.8} /></div>
            <div className="landing-drop-copy">
              <strong>Drag files here, or click to choose</strong>
              <span>Drop in several files at once and merge them into one table with a wildcard; parsing, profiling, and compute all happen on this device.</span>
            </div>
            <div className="landing-drop-formats" aria-label="Supported formats">
              {['CSV', 'TSV', 'Parquet', 'JSON', 'JSONL', 'XLSX'].map((f) => <span key={f}>{f}</span>)}
            </div>
            <button type="button" className="btn btn-accent landing-drop-btn" data-testid="landing-browse-btn" onClick={(e) => { e.stopPropagation(); openPicker(); }}>
              Choose files <ChevronRight size={15} />
            </button>
          </div>
          {localError ? (
            <div className="landing-local-error" role="status"><AlertCircle size={15} /> <span>{localError}</span><button type="button" className="icon-btn" onClick={() => setLocalError(null)} aria-label="Dismiss message"><X size={14} /></button></div>
          ) : (
            <div className="landing-drop-note"><Lock size={12} /> Keep files under 500 MB where possible; for bigger files, convert to Parquet first or wait for the desktop edition to lift the browser memory ceiling.<span>Supports .csv .tsv .parquet .json .jsonl .xlsx</span></div>
          )}
        </section>

        {workspaces.length > 0 ? (
          <section className="landing-section landing-workspaces" id="workspaces" data-testid="landing-workspaces">
            <div className="section-head">
              <div>
                <div className="eyebrow">LOCAL WORKSPACES</div>
                <h2 className="section-title">Pick up where you left off<span className="section-dot">.</span></h2>
              </div>
              <p className="section-aside">Sessions are saved in local OPFS, so they survive a refresh or a new tab — and never sync to any server.</p>
            </div>
            <div className="workspace-grid">
              {workspaces.slice(0, 6).map((ws) => {
                const persistent = ws.persistent && engineOpfs;
                const canRestore = persistent && engineReady;
                return (
                  <article className="workspace-card" key={ws.id} data-testid="workspace-card" data-workspace-id={ws.id}>
                    <div className="workspace-card-top">
                      <div className="workspace-format">
                        {ws.dataset.format === 'xlsx' ? <FileSpreadsheet size={17} /> : ws.dataset.format === 'parquet' ? <Database size={17} /> : ws.dataset.format === 'jsonl' || ws.dataset.format === 'json' ? <Braces size={17} /> : <FileText size={17} />}
                        <span>{SOURCE_FORMAT_LABELS[ws.dataset.format as keyof typeof SOURCE_FORMAT_LABELS] ?? ws.dataset.format}</span>
                      </div>
                      <span className={`workspace-save${persistent ? ' is-ok' : ' is-temp'}`}>
                        <span className="landing-engine-dot" /> {persistent ? 'Saved to OPFS' : 'This session only'}
                      </span>
                    </div>
                    <h3 className="workspace-name" title={ws.name}>{ws.name}</h3>
                    <div className="workspace-meta">
                      <span>{formatCount(ws.dataset.rowCount)} rows</span><i /><span>{ws.dataset.columns.length} cols</span><i /><span>{formatBytes(ws.dataset.sizeBytes)}</span>
                    </div>
                    <div className="workspace-foot">
                      <span className="workspace-time"><Clock size={13} /> {formatRelativeTime(ws.updatedAt)}</span>
                      <div className="workspace-actions">
                        <button type="button" className="icon-btn workspace-delete" aria-label={`Delete workspace ${ws.name}`} title="Delete workspace from this device" data-testid="workspace-delete" onClick={() => onDeleteWorkspace(ws)}><Trash2 size={14} /></button>
                        <button type="button" className="btn btn-sm btn-primary workspace-continue" data-testid="workspace-continue" disabled={!canRestore} title={!persistent ? "This browser doesn't support OPFS, so this workspace can't be restored" : !engineReady ? 'Local engine is starting' : 'Restore analysis'} onClick={() => onRestoreWorkspace(ws)}>
                          Continue analysis <ArrowRight size={14} />
                        </button>
                      </div>
                    </div>
                    {!persistent ? <div className="workspace-hint">OPFS isn't enabled in this browser; the source table can't be recovered after a refresh.</div> : null}
                  </article>
                );
              })}
            </div>
            {!engineOpfs && engineReady ? <div className="workspace-opfs-note"><AlertCircle size={14} /> This browser doesn't support local OPFS persistence, so workspaces last for this session only. Use desktop Chrome or Edge instead.</div> : null}
          </section>
        ) : null}

        <section className="landing-section landing-samples" id="samples">
          <div className="section-head">
            <div>
              <div className="eyebrow">SAMPLE DATASETS</div>
              <h2 className="section-title">No data? <em>Start with something real.</em></h2>
            </div>
            <p className="section-aside">Five synthetic sample datasets, with no real personal information. Click one to load it locally — covering messy CSV, multi-file merges, multi-sheet Excel, GBK encoding, JSONL, and Parquet.</p>
          </div>
          <div className="sample-grid">
            {SAMPLE_DATASETS.map((sample, idx) => {
              const busy = sampleBusyId === sample.id;
              return (
                <button
                  key={sample.id}
                  type="button"
                  className={`sample-card sample-tone-${sample.tone}${idx === 0 ? ' sample-featured' : ''}${busy ? ' is-busy' : ''}`}
                  data-testid={`sample-${sample.id}`}
                  disabled={!engineReady || busy || Boolean(sampleBusyId)}
                  onClick={() => onSample(sample)}
                >
                  <span className="sample-deco-index">0{idx + 1}</span>
                  <span className="sample-card-head">
                    <span className="sample-icon">{SAMPLE_ICONS[sample.id]}</span>
                    <span className="sample-eyebrow">{sample.eyebrow}</span>
                    <span className="sample-arrow">{busy ? <span className="spinner" /> : <ArrowUpRight size={18} />}</span>
                  </span>
                  <span className="sample-title">{sample.title}</span>
                  <span className="sample-desc">{sample.description}</span>
                  {idx === 0 ? (
                    <span className="sample-mini-metrics">
                      <span><strong>120,000</strong> rows</span>
                      <span><strong>3</strong> files</span>
                      <span><strong>12</strong> bad rows</span>
                      <span><strong>14</strong> cols</span>
                    </span>
                  ) : null}
                  <span className="sample-tags">{sample.tags.map((t) => <i key={t}>{t}</i>)}</span>
                  <span className="sample-card-foot">
                    <span>{formatCompactCount(sample.rowCount)} rows · {sample.columnCount} cols · {sample.sizeLabel}</span>
                    <span className="sample-cta">{busy ? 'Loading locally…' : engineReady ? 'Use this sample' : engineBooting ? 'Engine starting…' : 'Engine unavailable'} <ArrowRight size={14} /></span>
                  </span>
                </button>
              );
            })}
          </div>
        </section>

        <section className="landing-section landing-capabilities" id="capabilities">
          <div className="section-head">
            <div>
              <div className="eyebrow">WHY TABLELENS</div>
              <h2 className="section-title">Not another SQL client<span className="section-dot">.</span></h2>
            </div>
            <p className="section-aside">Keep SQL where it belongs, and turn the frequent, fiddly, error-prone spreadsheet chores into one clear path.</p>
          </div>
          <div className="workflow-rail" aria-label="Workflow">
            {[
              ['01', 'Drop in files', 'Local read · Auto-detect'],
              ['02', 'Auto-profile', 'Missing · Duplicates · Outliers'],
              ['03', 'Visual cleaning', 'Steps ⇄ SQL, two modes'],
              ['04', 'Charts', 'Bar / line / scatter / box'],
              ['05', 'Convert & export', 'CSV · Parquet · JSONL · XLSX'],
            ].map(([n, title, detail], i) => (
              <div className="workflow-step" key={n}>
                <span className="workflow-n">{n}</span>
                <div><strong>{title}</strong><span>{detail}</span></div>
                {i < 4 ? <ChevronRight size={16} className="workflow-arrow" /> : null}
              </div>
            ))}
          </div>
          <div className="capability-grid">
            {CAPABILITIES.map((c) => (
              <article className={`capability-card capability-${c.tone}`} key={c.n}>
                <div className="capability-top">
                  <span className="capability-icon">{c.icon}</span>
                  <span className="capability-kicker">{c.kicker}</span>
                  <span className="capability-n">{c.n}</span>
                </div>
                <h3>{c.title}</h3>
                <p>{c.body}</p>
                <div className="capability-note"><span />{c.note}</div>
              </article>
            ))}
          </div>
        </section>

        <section className="privacy-band" id="privacy" data-testid="privacy-band">
          <div className="privacy-copy">
            <div className="eyebrow privacy-eyebrow"><ShieldCheck size={14} /> PRIVATE BY ARCHITECTURE</div>
            <h2>Your data,<br /><em>never leaves this device.</em></h2>
            <p>TableLens has no backend server and no upload endpoint. Parsing, queries, profiling, and exports all happen in this browser, and workspaces and sessions live only in local OPFS. It keeps working offline — privacy by architecture, not a promise.</p>
            <div className="privacy-points">
              <span><WifiOff size={15} /> 0 bytes uploaded</span>
              <span><Lock size={15} /> No accounts, no tracking</span>
              <span><HardDrive size={15} /> Local OPFS persistence</span>
              <span><Layers size={15} /> Static-hostable / works offline</span>
            </div>
            <button type="button" className="btn btn-accent btn-lg privacy-cta" onClick={openPicker}><Upload size={16} /> Pick a file and see for yourself</button>
          </div>
          <div className="privacy-visual" aria-hidden="true">
            <div className="privacy-ring privacy-ring-1" />
            <div className="privacy-ring privacy-ring-2" />
            <div className="privacy-ring privacy-ring-3" />
            <div className="privacy-center">
              <ShieldCheck size={38} strokeWidth={1.4} />
              <strong>ON-DEVICE</strong>
              <span>LOCAL COMPUTE ONLY</span>
            </div>
            <div className="privacy-orbit privacy-orbit-1"><span>CSV</span></div>
            <div className="privacy-orbit privacy-orbit-2"><span>XLSX</span></div>
            <div className="privacy-orbit privacy-orbit-3"><span>Parquet</span></div>
            <div className="privacy-orbit privacy-orbit-4"><span>JSONL</span></div>
          </div>
        </section>
      </main>

      <footer className="landing-footer">
        <div className="footer-brand"><Brand size={32} tone="light" tagline={false} /><span>A local workbench for exploring, profiling, and converting large files</span></div>
        <div className="footer-tech">
          <span>DuckDB-Wasm {engineVersion || 'v1.5.5'}</span><i />
          <span>React 19</span><i />
          <span>Apache Arrow</span><i />
          <span>OPFS</span><i />
          <span>ECharts</span>
        </div>
        <div className="footer-meta">
          <span>© 2026 TableLens</span>
          <span>Sample datasets are synthetic, generated by scripts, and contain no real personal information.</span>
        </div>
      </footer>

      {pageDrag ? (
        <div className="landing-drag-overlay" aria-hidden="true">
          <div className="landing-drag-card">
            <div className="landing-drag-icon"><Upload size={28} /></div>
            <strong>Release to start on this device</strong>
            <span>CSV · TSV · Parquet · JSON · JSONL · XLSX</span>
            <em><ShieldCheck size={14} /> Files never leave this device</em>
          </div>
        </div>
      ) : null}
    </div>
  );
}

export default LandingPage;

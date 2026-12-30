import { lazy, Suspense, useEffect } from 'react';
import {
  Activity, BarChart3, Check, Download, HardDrive, Lock, Plus, Sparkles, Table2, Upload,
} from 'lucide-react';
import type { QueryEngine } from '../engine/types';
import { Brand } from './Brand';
import { useAppStore } from '../store/useAppStore';
import type { SectionId } from '../types';
import {
  SOURCE_FORMAT_LABELS, formatBytes, formatCompactCount, formatCount,
} from '../lib/fileMeta';
import './workbench.css';

const TablePage = lazy(() => import('../features/table/TablePage').then((m) => ({ default: m.TablePage })));
const ProfilePage = lazy(() => import('../features/profile/ProfilePage').then((m) => ({ default: m.ProfilePage })));
const CleanPage = lazy(() => import('../features/clean/CleanPage').then((m) => ({ default: m.CleanPage })));
const ChartsPage = lazy(() => import('../features/charts/ChartsPage').then((m) => ({ default: m.ChartsPage })));
const ExportPage = lazy(() => import('../features/export/ExportPage').then((m) => ({ default: m.ExportPage })));

const NAV_ITEMS: { id: SectionId; no: string; label: string; sub: string; icon: typeof Table2 }[] = [
  { id: 'preview', no: '01', label: 'Data preview', sub: 'Browse & quick filter', icon: Table2 },
  { id: 'profile', no: '02', label: 'Column profile', sub: 'Quality & distribution', icon: Activity },
  { id: 'clean', no: '03', label: 'Clean', sub: 'Steps & dual SQL modes', icon: Sparkles },
  { id: 'charts', no: '04', label: 'Charts', sub: 'Trends & outliers', icon: BarChart3 },
  { id: 'export', no: '05', label: 'Export', sub: 'Four output formats', icon: Download },
];

const SECTION_LABEL: Record<SectionId, string> = {
  preview: 'Data preview',
  profile: 'Column profile',
  clean: 'Clean',
  charts: 'Charts',
  export: 'Export',
};

interface WorkbenchProps {
  engine: QueryEngine;
  onOpenImport: () => void;
}

function PageFallback() {
  return (
    <div className="wb-page-fallback">
      <span className="spinner" />
      <span>Opening workspace page…</span>
    </div>
  );
}

export function Workbench({ engine, onOpenImport }: WorkbenchProps) {
  const dataset = useAppStore((s) => s.dataset)!;
  const activeSection = useAppStore((s) => s.activeSection);
  const setActiveSection = useAppStore((s) => s.setActiveSection);
  const goHome = useAppStore((s) => s.goHome);
  const engineVersion = useAppStore((s) => s.engineVersion);
  const engineOpfs = useAppStore((s) => s.engineOpfs);
  const lastSavedAt = useAppStore((s) => s.lastSavedAt);
  const pipelineSteps = useAppStore((s) => s.pipelineSteps);
  const quickFilters = useAppStore((s) => s.quickFilters);
  const sort = useAppStore((s) => s.sort);
  const columnWidths = useAppStore((s) => s.columnWidths);
  const frozenColumns = useAppStore((s) => s.frozenColumns);
  const persistCurrentWorkspace = useAppStore((s) => s.persistCurrentWorkspace);

  // Autosave the workspace view (steps, filters, sort, widths, active page) to
  // localStorage + the already materialized OPFS tables. The raw data itself is
  // persisted by the engine via CREATE TABLE + CHECKPOINT during import.
  useEffect(() => {
    if (!dataset?.id) return;
    const timer = window.setTimeout(() => persistCurrentWorkspace(), 480);
    return () => window.clearTimeout(timer);
  }, [dataset?.id, pipelineSteps, quickFilters, sort, activeSection, columnWidths, frozenColumns, persistCurrentWorkspace]);

  const savedTime = lastSavedAt
    ? new Date(lastSavedAt).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
    : '';
  const persistent = engineOpfs && Boolean(dataset.persisted);
  const savedLabel = persistent ? (savedTime ? 'Saved locally · ' + savedTime : 'Saved locally') : 'This session only';

  return (
    <div className="wb" data-testid="workbench">
      <aside className="wb-sidebar" data-testid="sidebar">
        <button type="button" className="wb-brand-btn" data-testid="brand-home" onClick={goHome} title="Back to home (the workspace is saved automatically)">
          <Brand size={38} tone="dark" tagline="Local-first data workbench" />
        </button>

        <div className="wb-side-label"><span>Workflow</span><i>WORKFLOW</i></div>
        <nav className="wb-nav" aria-label="Workflow">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeSection === item.id;
            return (
              <button
                key={item.id}
                type="button"
                className={`wb-nav-item${active ? ' is-active' : ''}`}
                aria-current={active ? 'page' : undefined}
                data-testid={'nav-' + item.id}
                onClick={() => setActiveSection(item.id)}
              >
                <span className="wb-nav-no">{item.no}</span>
                <span className="wb-nav-icon"><Icon size={16} strokeWidth={1.9} /></span>
                <span className="wb-nav-labels"><strong>{item.label}</strong><span>{item.sub}</span></span>
                {active ? <span className="wb-nav-active-dot" /> : null}
              </button>
            );
          })}
        </nav>

        <div className="wb-side-dataset">
          <div className="wb-side-label wb-side-label-inline"><span>Current dataset</span><i>DATASET</i></div>
          <div className="wb-data-name" title={dataset.name}>{dataset.name}</div>
          <div className="wb-data-meta">
            <div><span>Rows</span><strong>{formatCount(dataset.rowCount)}</strong></div>
            <div><span>Columns</span><strong>{dataset.columns.length}</strong></div>
            <div><span>Size</span><strong>{formatBytes(dataset.sizeBytes)}</strong></div>
            <div><span>Source</span><strong>{dataset.files.length} {dataset.files.length === 1 ? 'file' : 'files'}{dataset.sheets && dataset.sheets.length > 1 ? ' · ' + dataset.sheets.length + ' sheets' : ''}</strong></div>
          </div>
          <div className="wb-data-chips">
            <span className="wb-data-chip">{SOURCE_FORMAT_LABELS[dataset.format as keyof typeof SOURCE_FORMAT_LABELS] ?? dataset.format}</span>
            {dataset.encoding && dataset.encoding.toUpperCase() !== 'UTF-8' ? <span className="wb-data-chip">{dataset.encoding}</span> : null}
            {dataset.rejectedCount > 0 ? <span className="wb-data-chip is-warn">{dataset.rejectedCount} bad rows isolated</span> : null}
          </div>
          <div className="wb-data-save"><span className={`wb-dot${persistent ? ' is-ok' : ' is-warn'}`} /> {persistent ? 'OPFS local persistence on' : 'In memory only for now'}</div>
          <button type="button" className="wb-side-import" onClick={onOpenImport}><Plus size={14} /> Import new data</button>
        </div>

        <div className="wb-side-foot">
          <div className="wb-engine-line">
            <span className="wb-engine-dot" />
            <span>DuckDB {engineVersion || 'v1.5.5'} · {engineOpfs ? 'OPFS' : 'Memory mode'}</span>
          </div>
          <div className="wb-privacy-line"><Lock size={12} /> Files stay on this device · 0 bytes uploaded</div>
        </div>
      </aside>

      <div className="wb-main">
        <header className="wb-topbar">
          <div className="wb-top-left">
            <button type="button" className="wb-mobile-brand" onClick={goHome} aria-label="Back to home"><Brand size={28} tone="light" tagline={false} /></button>
            <span className="wb-crumb-root">Workspace</span>
            <span className="wb-crumb-sep">/</span>
            <span className="wb-crumb-current">{SECTION_LABEL[activeSection]}</span>
            <span className="wb-crumb-dataset" title={dataset.name}><span className="wb-crumb-dataset-dot" />{dataset.name}</span>
          </div>
          <div className="wb-top-right">
            <span className={`wb-save-pill${persistent ? '' : ' is-temp'}`} data-testid="workspace-save-status" title="The workspace autosaves on this device and never syncs to the cloud">
              {persistent ? <Check size={12} /> : <HardDrive size={12} />} {savedLabel}
            </span>
            <span className="wb-engine-chip" data-testid="engine-status"><span className="wb-dot is-ok" /> {engineOpfs ? 'Local engine · OPFS' : 'Local engine · Memory'}</span>
            <button type="button" className="btn btn-primary btn-sm wb-import-btn" data-testid="new-import-btn" onClick={onOpenImport}><Upload size={14} /> Import new data</button>
          </div>
        </header>

        <nav className="wb-mobile-nav" aria-label="Workflow" data-testid="mobile-nav">
          {NAV_ITEMS.map((item) => (
            <button key={item.id} type="button" className={`wb-mobile-nav-item${activeSection === item.id ? ' is-active' : ''}`} onClick={() => setActiveSection(item.id)}>
              <span>{item.no}</span>{item.label}
            </button>
          ))}
        </nav>

        <div className="wb-content" data-testid="workbench-content">
          <Suspense fallback={<PageFallback />}>
            {activeSection === 'preview' ? <TablePage engine={engine} /> : null}
            {activeSection === 'profile' ? <ProfilePage engine={engine} /> : null}
            {activeSection === 'clean' ? <CleanPage engine={engine} /> : null}
            {activeSection === 'charts' ? <ChartsPage engine={engine} /> : null}
            {activeSection === 'export' ? <ExportPage engine={engine} /> : null}
          </Suspense>
        </div>
      </div>
    </div>
  );
}

export default Workbench;

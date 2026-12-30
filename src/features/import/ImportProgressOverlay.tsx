import type { ImportProgressState } from '../../hooks/useImportFlow';
import { BrandMark } from '../../components/Brand';
import { ShieldCheck } from 'lucide-react';
import './import.css';

export function ImportProgressOverlay({ progress }: { progress: ImportProgressState | null }) {
  if (!progress) return null;
  const pct = progress.ratio !== undefined ? Math.round(Math.max(0, Math.min(1, progress.ratio)) * 100) : null;
  return (
    <div className="import-overlay" role="status" aria-live="polite" data-testid="import-progress-overlay">
      <div className="import-overlay-card">
        <div className="import-overlay-top">
          <BrandMark size={42} inverse />
          <div className="import-overlay-kicker">LOCAL IMPORT · ON-DEVICE PARSING</div>
        </div>
        <div className="import-overlay-spinner-wrap">
          <div className="import-overlay-spinner"><span /><span /><span /></div>
        </div>
        <h3>{progress.title}</h3>
        <p className="import-overlay-label">{progress.label}{progress.file ? <span className="mono"> · {progress.file}</span> : null}</p>
        <div className={`import-overlay-bar${pct === null ? ' is-indeterminate' : ''}`}>
          <span style={pct === null ? undefined : { width: pct + '%' }} />
        </div>
        <div className="import-overlay-meta">
          <span>{pct === null ? 'Processing, please wait…' : pct + '%'}</span>
          <span><ShieldCheck size={12} /> Files are processed only on this device · 0 bytes uploaded</span>
        </div>
        <div className="import-overlay-tip">Large files take a few seconds to parse the first time; profiling starts automatically when parsing finishes — nothing else to do.</div>
      </div>
    </div>
  );
}

export default ImportProgressOverlay;

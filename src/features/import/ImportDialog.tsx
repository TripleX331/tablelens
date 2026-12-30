import { useEffect, useMemo, useRef, useState } from 'react';
import type { DragEvent, ReactNode } from 'react';
import {
  AlertCircle, Braces, Check, Database, FileSpreadsheet, FileText, Info, Layers, Plus,
  ShieldCheck, Sparkles, Table2, Trash2, Upload, X,
} from 'lucide-react';
import type { SourceFormat } from '../../types';
import type { EngineStatus } from '../../store/useAppStore';
import {
  ACCEPTED_EXTENSIONS, SOURCE_FORMAT_LABELS, buildImportGroups, detectFormatFromName,
  formatBytes, isLegacyXls, matchWildcard,
} from '../../lib/fileMeta';
import type { ImportGroup } from '../../lib/fileMeta';
import { dedupeFiles, deriveDatasetName, matchFilesByPattern } from '../../lib/importName';
import { SAMPLE_BY_ID } from '../../data/samples';
import type { SampleDataset } from '../../data/samples';
import './import.css';

export interface ImportDialogConfig {
  files: File[];
  format: SourceFormat;
  pattern: string;
  datasetName: string;
  tolerant: boolean;
  header: boolean;
  encoding: 'auto' | 'utf-8' | 'gb18030' | 'utf-16le';
  delimiter: string | 'auto';
}

interface ImportDialogProps {
  initialFiles: File[];
  engineStatus: EngineStatus;
  engineVersion: string;
  importing: boolean;
  error: string | null;
  onClose: () => void;
  onClearError: () => void;
  onStart: (config: ImportDialogConfig) => void | Promise<void>;
  onPickSample: (sample: SampleDataset) => void;
}

const FILE_ICONS: Record<SourceFormat, ReactNode> = {
  csv: <Table2 size={17} strokeWidth={1.8} />,
  tsv: <Table2 size={17} strokeWidth={1.8} />,
  parquet: <Database size={17} strokeWidth={1.8} />,
  json: <Braces size={17} strokeWidth={1.8} />,
  jsonl: <Braces size={17} strokeWidth={1.8} />,
  xlsx: <FileSpreadsheet size={17} strokeWidth={1.8} />,
};

const ENCODING_OPTIONS: { value: 'auto' | 'utf-8' | 'gb18030' | 'utf-16le'; label: string }[] = [
  { value: 'auto', label: 'Auto-detect (UTF-8 / GBK / UTF-16)' },
  { value: 'utf-8', label: 'UTF-8' },
  { value: 'gb18030', label: 'GB18030 / GBK (Chinese)' },
  { value: 'utf-16le', label: 'UTF-16 LE' },
];

const DELIMITER_OPTIONS: { value: string; label: string }[] = [
  { value: 'auto', label: 'Auto-detect' },
  { value: ',', label: 'Comma  ,' },
  { value: '\t', label: 'Tab  \\t' },
  { value: ';', label: 'Semicolon  ;' },
  { value: '|', label: 'Pipe  |' },
];

function groupInitial(files: File[]) {
  const accepted = dedupeFiles(files.filter((f) => Boolean(detectFormatFromName(f.name)) && f.size > 0));
  const groups = buildImportGroups(accepted);
  const first = groups[0];
  return { accepted, groups, first };
}

export function ImportDialog(props: ImportDialogProps) {
  const { initialFiles, engineStatus, engineVersion, importing, error, onClose, onClearError, onStart, onPickSample } = props;
  const initial = useMemo(() => groupInitial(initialFiles), [initialFiles]);
  const [files, setFiles] = useState<File[]>(initial.accepted);
  const [groupId, setGroupId] = useState<string>(initial.first?.id ?? '');
  const [pattern, setPattern] = useState<string>(initial.first?.pattern ?? '');
  const [datasetName, setDatasetName] = useState<string>(initial.first ? deriveDatasetName(initial.first.pattern, initial.first.files) : '');
  const [tolerant, setTolerant] = useState<boolean>(initial.first ? (initial.first.format === 'csv' || initial.first.format === 'tsv') : true);
  const [header, setHeader] = useState(true);
  const [encoding, setEncoding] = useState<'auto' | 'utf-8' | 'gb18030' | 'utf-16le'>('auto');
  const [delimiter, setDelimiter] = useState<string>('auto');
  const [fileError, setFileError] = useState<string | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const patternTouched = useRef(false);
  const nameTouched = useRef(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);

  const groups = useMemo(() => buildImportGroups(files), [files]);
  const activeGroup: ImportGroup | undefined = groups.find((g) => g.id === groupId) ?? groups[0];
  const activeFormat: SourceFormat | null = activeGroup?.format ?? null;
  const isDelimited = activeFormat === 'csv' || activeFormat === 'tsv';
  const isXlsx = activeFormat === 'xlsx';
  const matchedFiles = useMemo(() => activeGroup ? matchFilesByPattern(activeGroup.files, pattern) : [], [activeGroup, pattern]);
  const engineReady = engineStatus === 'ready';
  const matchedBytes = matchedFiles.reduce((sum, f) => sum + f.size, 0);
  const willMergeFiles = matchedFiles.length > 1;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !importing) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [importing, onClose]);

  useEffect(() => {
    const el = dialogRef.current;
    if (el) el.focus({ preventScroll: true });
  }, []);

  const applyGroup = (g: ImportGroup | undefined) => {
    if (!g) return;
    setGroupId(g.id);
    setPattern(g.pattern);
    setDatasetName(deriveDatasetName(g.pattern, g.files));
    patternTouched.current = false;
    nameTouched.current = false;
    setTolerant(g.format === 'csv' || g.format === 'tsv');
    setHeader(true);
    setEncoding('auto');
    setDelimiter('auto');
    setFileError(null);
    onClearError();
  };

  const addFiles = (incoming: File[]) => {
    if (incoming.length === 0) return;
    const accepted: File[] = [];
    const legacy: string[] = [];
    const unknown: string[] = [];
    for (const f of incoming) {
      if (isLegacyXls(f.name)) { legacy.push(f.name); continue; }
      if (!detectFormatFromName(f.name) || f.size === 0) { unknown.push(f.name); continue; }
      accepted.push(f);
    }
    const messages: string[] = [];
    if (legacy.length) messages.push(`Legacy .xls files aren't supported yet (${legacy.slice(0, 2).join(', ')}${legacy.length > 2 ? ', and more' : ''}). Save them as .xlsx or .csv first.`);
    if (unknown.length) messages.push(`Ignored unsupported or empty files: ${unknown.slice(0, 2).join(', ')}${unknown.length > 2 ? ', and more' : ''}.`);
    setFileError(messages.length ? messages.join(' ') : null);
    if (accepted.length === 0) return;
    const nextFiles = dedupeFiles([...files, ...accepted]);
    setFiles(nextFiles);
    const nextGroups = buildImportGroups(nextFiles);
    const keep = nextGroups.find((g) => g.id === activeGroup?.id) ?? nextGroups[0];
    if (!activeGroup || !nextGroups.some((g) => g.id === activeGroup.id)) {
      applyGroup(keep);
      return;
    }
    if (keep && !patternTouched.current) {
      setPattern(keep.pattern);
      if (!nameTouched.current) setDatasetName(deriveDatasetName(keep.pattern, keep.files));
    }
    onClearError();
  };

  const removeFile = (file: File) => {
    const nextFiles = files.filter((f) => f !== file);
    setFiles(nextFiles);
    if (nextFiles.length === 0) {
      setGroupId('');
      setPattern('');
      setDatasetName('');
      patternTouched.current = false;
      nameTouched.current = false;
      onClearError();
      return;
    }
    const nextGroups = buildImportGroups(nextFiles);
    const keep = nextGroups.find((g) => g.id === groupId) ?? nextGroups[0];
    if (keep && keep.id !== groupId) {
      applyGroup(keep);
      return;
    }
    if (keep && !patternTouched.current) {
      setPattern(keep.pattern);
      if (!nameTouched.current) setDatasetName(deriveDatasetName(keep.pattern, keep.files));
    }
  };

  const hasFiles = (event: DragEvent) => Array.from(event.dataTransfer?.types ?? []).includes('Files');
  const onDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    setDragActive(true);
  };
  const onDragLeave = (e: DragEvent<HTMLDivElement>) => {
    if (!hasFiles(e)) return;
    if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragActive(false);
  };
  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.stopPropagation();
    setDragActive(false);
    addFiles(Array.from(e.dataTransfer.files ?? []));
  };

  const validate = (): string | null => {
    if (!engineReady) return 'The local engine is still starting. Wait a few seconds and try again.';
    if (!activeGroup) return 'Drag in or choose a data file first.';
    if (matchedFiles.length === 0) return 'No files match the current wildcard. Adjust the pattern (for example, *.csv).';
    if (activeGroup.format === 'xlsx' && matchedFiles.length > 3) return 'Up to 3 Excel workbooks can be merged at once; import them in batches.';
    if (!datasetName.trim()) return 'Give this table a name.';
    return null;
  };

  const handleStart = () => {
    const problem = validate();
    if (problem) { setFileError(problem); return; }
    if (!activeGroup) return;
    onClearError();
    setFileError(null);
    void onStart({
      files: matchedFiles,
      format: activeGroup.format,
      pattern: pattern.trim() || '*',
      datasetName: datasetName.trim() || deriveDatasetName(pattern, matchedFiles),
      tolerant: isDelimited ? tolerant : false,
      header,
      encoding: isDelimited ? encoding : 'auto',
      delimiter: isDelimited ? delimiter : 'auto',
    });
  };

  const startLabel = importing ? 'Importing and profiling…' : engineReady ? (matchedFiles.length > 1 ? `Merge ${matchedFiles.length} files and start profiling` : 'Start import and profiling') : engineStatus === 'error' ? 'Local engine unavailable' : 'Local engine starting…';
  const samplesForDialog = [SAMPLE_BY_ID.orders, SAMPLE_BY_ID.xlsx, SAMPLE_BY_ID.parquet].filter(Boolean);

  return (
    <div
      className="modal-backdrop import-backdrop"
      onMouseDown={(e) => { if (e.target === e.currentTarget && !importing) onClose(); }}
    >
      <div
        ref={dialogRef}
        className={`modal modal-wide import-dialog${dragActive ? ' is-drag' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="import-title"
        tabIndex={-1}
        data-testid="import-dialog"
        onDragOver={onDragOver}
        onDragLeave={onDragLeave}
        onDrop={onDrop}
      >
        <div className="modal-head import-head">
          <div className="import-head-main">
            <div className="import-head-icon"><Upload size={20} strokeWidth={1.9} /></div>
            <div>
              <h2 className="modal-title" id="import-title">Hand your data to this device<span className="import-title-dot">.</span></h2>
              <p className="modal-sub">Zero-config reading for CSV / Parquet / JSONL / Excel; merge multiple files into one table with a wildcard. Parsing and compute happen in the browser — nothing is uploaded.</p>
            </div>
          </div>
          <button type="button" className="icon-btn import-close" aria-label="Close import dialog" data-testid="import-close" disabled={importing} onClick={onClose}><X size={18} /></button>
        </div>

        <div className="modal-body import-body">
          <input
            ref={inputRef}
            className="sr-only"
            type="file"
            multiple
            accept={ACCEPTED_EXTENSIONS.join(',')}
            data-testid="import-file-input"
            onChange={(e) => { const list = Array.from(e.target.files ?? []); e.target.value = ''; addFiles(list); }}
          />

          {files.length === 0 ? (
            <div className="import-empty">
              <div className="import-dropzone" data-testid="import-dropzone" role="button" tabIndex={0} onClick={() => inputRef.current?.click()} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); inputRef.current?.click(); } }}>
                <div className="import-dropzone-icon"><Upload size={25} strokeWidth={1.7} /></div>
                <strong>{dragActive ? 'Release to start on this device' : 'Drag files here, or click to choose'}</strong>
                <span>Pick several files at once; files of the same format can merge into one table</span>
                <div className="import-dropzone-formats">{['CSV', 'TSV', 'Parquet', 'JSON', 'JSONL', 'XLSX'].map((x) => <i key={x}>{x}</i>)}</div>
              </div>
              <button type="button" className="btn btn-primary import-pick-btn" onClick={() => inputRef.current?.click()}><Upload size={15} /> Choose local files</button>
              <div className="import-samples">
                <span>No files handy? Try a sample:</span>
                {samplesForDialog.map((sample) => (
                  <button key={sample.id} type="button" className="import-sample-chip" data-testid={`import-sample-${sample.id}`} disabled={!engineReady || importing} onClick={() => onPickSample(sample)}>{sample.title}</button>
                ))}
              </div>
            </div>
          ) : (
            <>
              <div className="import-files-head">
                <div className="import-files-title"><Layers size={15} /> File list <span className="import-count">{files.length}</span></div>
                <button type="button" className="btn btn-outline btn-sm" onClick={() => inputRef.current?.click()}><Plus size={14} /> Add more files</button>
              </div>

              {groups.length > 1 ? (
                <div className="import-group-tabs" role="tablist" aria-label="Choose a file format">
                  <span className="import-group-hint">Multiple formats detected — import one at a time:</span>
                  {groups.map((g) => (
                    <button key={g.id} type="button" role="tab" aria-selected={g.id === activeGroup?.id} className={`import-group-tab${g.id === activeGroup?.id ? ' is-active' : ''}`} data-testid={`import-group-${g.format}`} onClick={() => applyGroup(g)}>
                      {FILE_ICONS[g.format]} {SOURCE_FORMAT_LABELS[g.format]} <span>{g.files.length}</span>
                    </button>
                  ))}
                </div>
              ) : null}

              <div className="import-file-list" data-testid="import-file-list">
                {activeGroup?.files.map((file) => {
                  const matched = pattern.trim() === '' || matchWildcard(pattern.trim(), file.name);
                  return (
                    <div key={`${file.name}-${file.size}-${file.lastModified}`} className={`import-file-row${matched ? '' : ' is-unmatched'}`} data-testid="import-file-row">
                      <span className="import-file-icon">{FILE_ICONS[activeGroup.format]}</span>
                      <span className="import-file-name" title={file.name}>{file.name}</span>
                      <span className="import-file-size">{formatBytes(file.size)}</span>
                      <span className={`import-file-state${matched ? ' is-match' : ''}`}>{matched ? <><Check size={12} /> Included in merge</> : 'No match, skipped'}</span>
                      <button type="button" className="icon-btn import-file-remove" aria-label={`Remove ${file.name}`} title="Remove file" disabled={importing} onClick={() => removeFile(file)}><Trash2 size={14} /></button>
                    </div>
                  );
                })}
              </div>

              <div className="import-rule-card">
                <div className="import-rule-head">
                  <div>
                    <label className="field-label" htmlFor="import-pattern">Wildcard merge rule</label>
                    <span className="import-rule-sub">Use * to match any characters and ? to match a single character; matched files merge into one table.</span>
                  </div>
                  <span className={`import-match-pill${matchedFiles.length === 0 ? ' is-warn' : ''}`} data-testid="import-matched-count">{matchedFiles.length === 0 ? 'No matching files' : `${matchedFiles.length} / ${activeGroup?.files.length ?? 0} files included`}</span>
                </div>
                <div className="import-pattern-row">
                  <span className="import-pattern-prefix"><Sparkles size={13} /></span>
                  <input
                    id="import-pattern"
                    className="input mono import-pattern-input"
                    data-testid="import-pattern"
                    value={pattern}
                    spellCheck={false}
                    autoComplete="off"
                    placeholder="For example, orders_*.csv"
                    onChange={(e) => { const value = e.target.value; setPattern(value); patternTouched.current = true; if (!nameTouched.current) setDatasetName(deriveDatasetName(value, activeGroup?.files ?? [])); }}
                  />
                </div>
                <div className="import-rule-note">
                  {matchedFiles.length > 1 ? <><Info size={13} /> <span>Merging adds a <code>_source_file</code> column that records which file each row came from{isXlsx ? '; multiple sheets also add a _sheet column' : ''}.</span></> : null}
                  {matchedFiles.length === 1 ? <><Info size={13} /> <span>Only 1 file matched, so it will be imported as a single file.{isXlsx ? ' All sheets in the workbook are merged automatically, with a _sheet source column.' : ''}</span></> : null}
                  {matchedFiles.length === 0 ? <><AlertCircle size={13} /> <span>No files match the current rule. Try a broader wildcard (such as * or *.csv), or adjust the file names.</span></> : null}
                </div>
              </div>

              <div className="import-options">
                <div className="import-option-title"><Layers size={14} /> Import settings <span>Defaults are usually fine</span></div>
                <div className="import-options-grid">
                  {isDelimited ? (
                    <>
                      <div className="import-toggle-row">
                        <div>
                          <strong>Tolerant import · Isolate bad rows</strong>
                          <span>Bad rows whose field count is off are skipped and saved separately to rejected_rows.csv for review.</span>
                        </div>
                        <button type="button" className="switch" role="switch" aria-checked={tolerant} aria-label="Tolerant import" data-testid="import-tolerant-toggle" onClick={() => setTolerant((v) => !v)} />
                      </div>
                      <div className="import-toggle-row">
                        <div>
                          <strong>First row as header</strong>
                          <span>When off, columns are named column0, column1…</span>
                        </div>
                        <button type="button" className="switch" role="switch" aria-checked={header} aria-label="First row as header" data-testid="import-header-toggle" onClick={() => setHeader((v) => !v)} />
                      </div>
                      <div className="field import-option-field">
                        <label className="field-label" htmlFor="import-encoding">Text encoding</label>
                        <select id="import-encoding" className="select" data-testid="import-encoding-select" value={encoding} onChange={(e) => setEncoding(e.target.value as 'auto' | 'utf-8' | 'gb18030' | 'utf-16le')}>
                          {ENCODING_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                        </select>
                        <span className="field-hint">Auto-detects GBK / UTF-16 and transcodes to UTF-8 — no manual re-save needed.</span>
                      </div>
                      <div className="field import-option-field">
                        <label className="field-label" htmlFor="import-delimiter">Delimiter</label>
                        <select id="import-delimiter" className="select" data-testid="import-delimiter-select" value={delimiter} onChange={(e) => setDelimiter(e.target.value)}>
                          {DELIMITER_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                        </select>
                        <span className="field-hint">{activeFormat === 'tsv' ? 'TSV files default to Tab under auto-detect.' : 'Files ending in .tsv are parsed as Tab-delimited by default.'}</span>
                      </div>
                    </>
                  ) : isXlsx ? (
                    <div className="import-auto-note import-auto-note-wide">
                      <div className="import-auto-icon"><FileSpreadsheet size={18} /></div>
                      <div>
                        <strong>Automatic multi-sheet merge</strong>
                        <span>Reads every sheet in the workbook and merges them into one table, adding a <code>_sheet</code> column to record the source. Multiple files also add a <code>_source_file</code> column; the engine infers column types. No delimiter or encoding to set.</span>
                      </div>
                    </div>
                  ) : (
                    <div className="import-auto-note import-auto-note-wide">
                      <div className="import-auto-icon">{activeFormat === 'parquet' ? <Database size={18} /> : <Braces size={18} />}</div>
                      <div>
                        <strong>{activeFormat === 'parquet' ? 'Direct columnar Parquet read' : activeFormat === 'jsonl' ? 'Line-by-line JSONL parsing' : 'Automatic JSON structure detection'}</strong>
                        <span>{activeFormat === 'parquet' ? 'Reads field types and compressed data directly — no encoding or delimiter settings needed.' : 'Infers field types and nested structure record by record; multiple files align and merge by column name, missing columns are filled with NULL, and _source_file is added.'}</span>
                      </div>
                    </div>
                  )}
                </div>
              </div>

              <div className="import-name-row">
                <div className="field grow">
                  <label className="field-label" htmlFor="import-dataset-name">Table name <span className="import-optional">Shown in the sidebar and export filenames</span></label>
                  <input id="import-dataset-name" className="input" data-testid="import-dataset-name" value={datasetName} maxLength={60} placeholder="For example, E-commerce orders · 2025 (Q1–Q3)" onChange={(e) => { setDatasetName(e.target.value); nameTouched.current = true; }} />
                </div>
                <div className="import-summary-pill">
                  <span><Layers size={14} /> {matchedFiles.length} {matchedFiles.length === 1 ? 'file' : 'files'} → 1 table</span>
                  <strong>{formatBytes(matchedBytes)}</strong>
                </div>
              </div>

              <div className="import-engine-line">
                {engineReady ? (
                  <><span className="import-ready-dot" /> Local compute engine ready · DuckDB {engineVersion.replace(/^v/, '')} · Your data stays on this device <ShieldCheck size={13} /></>
                ) : engineStatus === 'error' ? (
                  <><AlertCircle size={13} /> Local engine failed to start. Close this dialog, refresh, and try again.</>
                ) : (
                  <><span className="spinner import-engine-spinner" /> Waking up the local compute engine (first load takes about 2–4 seconds)…</>
                )}
              </div>
            </>
          )}

          {fileError || error ? (
            <div className="import-error" role="alert" data-testid="import-error">
              <AlertCircle size={16} />
              <div className="grow">
                <strong>{error ? "Import didn't finish" : 'Check this'}</strong>
                <span>{error || fileError}</span>
              </div>
              <button type="button" className="icon-btn" aria-label="Dismiss error" onClick={() => { setFileError(null); onClearError(); }}><X size={14} /></button>
            </div>
          ) : null}
        </div>

        <div className="modal-foot import-foot">
          <div className="import-foot-note">
            {files.length > 0 ? <><ShieldCheck size={14} /> Profiling starts automatically after import — no extra click needed</> : <><ShieldCheck size={14} /> All processing stays on this device · 0 bytes uploaded</>}
          </div>
          <div className="import-foot-actions">
            <button type="button" className="btn btn-ghost" data-testid="import-cancel" disabled={importing} onClick={onClose}>Cancel</button>
            {files.length > 0 ? (
              <button type="button" className="btn btn-primary import-start-btn" data-testid="import-start" disabled={!engineReady || importing || matchedFiles.length === 0} onClick={handleStart}>
                {importing ? <span className="spinner spinner-light" /> : <Upload size={15} />} {startLabel}
              </button>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}

export default ImportDialog;

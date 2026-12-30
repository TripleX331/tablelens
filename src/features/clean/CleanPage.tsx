import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle, ArrowRight, Bookmark, Check, ChevronDown, Clock, Code2, Copy, Eye, Layers,
  Loader2, Play, Plus, Redo2, RotateCcw, Save, Sparkles, Table2, Trash2, Undo2, Wand2, X,
} from 'lucide-react';
import type { ColumnMeta, PipelineStep, PipelineStepType } from '../../types';
import type { QueryEngine } from '../../engine/types';
import type { CellValue } from '../../engine/types';
import { useAppStore, selectEffectiveSql } from '../../store/useAppStore';
import {
  STEP_META, STEP_ORDER, analyzePipeline, compileEffectiveSql, compilePipelineSql, createDefaultStep,
} from '../../lib/pipeline';
import { getStepInputColumns } from '../../lib/pipeline';
import { formatDateTime } from '../../lib/id';
import { formatCount } from '../../lib/fileMeta';
import { StepList, STEP_ICONS } from './StepEditor';
import SqlCodeEditor from './SqlEditor';
import { PREVIEW_DEBOUNCE_MS, PREVIEW_ROWS, formatMs, formatQueryError, sanitizeManualSql } from './utils';
import './clean.css';

export interface CleanPageProps {
  engine: QueryEngine;
}

const PREVIEW_COL_LIMIT = 8;

function stepTestId(type: PipelineStepType): string {
  return type === 'deduplicate' ? 'clean-add-dedupe' : 'clean-add-' + type;
}

function cellText(value: CellValue): string {
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return String(value);
    return new Intl.NumberFormat('en-US', { maximumFractionDigits: 4 }).format(value);
  }
  return String(value);
}

function toCount(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'bigint') return Number(value);
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

export function CleanPage({ engine }: CleanPageProps) {
  const dataset = useAppStore((s) => s.dataset);
  const steps = useAppStore((s) => s.pipelineSteps);
  const pastCount = useAppStore((s) => s.pastSteps.length);
  const futureCount = useAppStore((s) => s.futureSteps.length);
  const quickFilters = useAppStore((s) => s.quickFilters);
  const sort = useAppStore((s) => s.sort);
  const customSql = useAppStore((s) => s.customSql);
  const result = useAppStore((s) => s.result);
  const recipes = useAppStore((s) => s.recipes);
  const effectiveSql = useAppStore(selectEffectiveSql);
  const pushPipelineStep = useAppStore((s) => s.pushPipelineStep);
  const updatePipelineStep = useAppStore((s) => s.updatePipelineStep);
  const removePipelineStep = useAppStore((s) => s.removePipelineStep);
  const movePipelineStep = useAppStore((s) => s.movePipelineStep);
  const togglePipelineStep = useAppStore((s) => s.togglePipelineStep);
  const clearPipeline = useAppStore((s) => s.clearPipeline);
  const undoPipeline = useAppStore((s) => s.undoPipeline);
  const redoPipeline = useAppStore((s) => s.redoPipeline);
  const setCustomSql = useAppStore((s) => s.setCustomSql);
  const clearCustomSql = useAppStore((s) => s.clearCustomSql);
  const bumpQueryNonce = useAppStore((s) => s.bumpQueryNonce);
  const saveRecipe = useAppStore((s) => s.saveRecipe);
  const applyRecipe = useAppStore((s) => s.applyRecipe);
  const deleteRecipe = useAppStore((s) => s.deleteRecipe);
  const setActiveSection = useAppStore((s) => s.setActiveSection);
  const pushToast = useAppStore((s) => s.pushToast);

  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [focusTarget, setFocusTarget] = useState<{ id: string; nonce: number } | null>(null);
  const [probingStepId, setProbingStepId] = useState<string | null>(null);
  const [sqlOpen, setSqlOpen] = useState(false);
  const [sqlDraft, setSqlDraft] = useState<string>('');
  const [sqlCopied, setSqlCopied] = useState(false);
  const [saveOpen, setSaveOpen] = useState(false);
  const [recipeName, setRecipeName] = useState('');
  const [recipesOpen, setRecipesOpen] = useState(false);
  const [previewCols, setPreviewCols] = useState<ColumnMeta[]>([]);
  const [previewRows, setPreviewRows] = useState<CellValue[][]>([]);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewElapsed, setPreviewElapsed] = useState<number | null>(null);
  const [previewNonce, setPreviewNonce] = useState(0);
  const previewSeq = useRef(0);
  const recipeInputRef = useRef<HTMLInputElement | null>(null);

  const analysis = useMemo(() => analyzePipeline(dataset?.columns ?? [], steps), [dataset?.columns, steps]);
  const generatedSql = useMemo(
    () => dataset ? compileEffectiveSql(dataset.rawTable, dataset.columns, steps, quickFilters, sort) : '',
    [dataset, steps, quickFilters, sort],
  );
  const activeSql = customSql ?? generatedSql;
  const sqlDirty = sqlDraft !== activeSql;

  useEffect(() => {
    setSqlDraft(customSql ?? generatedSql);
  }, [customSql, generatedSql]);

  // Fetch the first 50 rows of the effective query for the live preview panel.
  useEffect(() => {
    if (!engine || !dataset || !effectiveSql) return;
    const seq = ++previewSeq.current;
    setPreviewLoading(true);
    setPreviewError(null);
    setPreviewRows([]);
    setPreviewCols([]);
    const timer = window.setTimeout(async () => {
      try {
        const meta = await engine.queryWindow(effectiveSql, 0, PREVIEW_ROWS);
        if (seq !== previewSeq.current) return;
        setPreviewCols(meta.columns);
        setPreviewRows(meta.rows);
        setPreviewElapsed(meta.elapsedMs);
        setPreviewLoading(false);
      } catch (error) {
        if (seq !== previewSeq.current) return;
        setPreviewError(formatQueryError(error));
        setPreviewLoading(false);
      }
    }, PREVIEW_DEBOUNCE_MS);
    return () => {
      window.clearTimeout(timer);
      if (previewSeq.current === seq) previewSeq.current += 1;
    };
  }, [engine, dataset?.rawTable, effectiveSql, previewNonce]);

  useEffect(() => {
    if (!saveOpen && !recipesOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { setSaveOpen(false); setRecipesOpen(false); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [saveOpen, recipesOpen]);

  useEffect(() => {
    if (saveOpen) {
      const timer = window.setTimeout(() => recipeInputRef.current?.focus(), 60);
      return () => window.clearTimeout(timer);
    }
  }, [saveOpen]);

  const engineReady = typeof engine.isReady === 'function' ? engine.isReady() : true;

  const addStep = useCallback((type: PipelineStepType) => {
    if (!dataset) return;
    const columns = analysis.outputColumns.length > 0 ? analysis.outputColumns : dataset.columns;
    const step = createDefaultStep(type, columns);
    pushPipelineStep(step);
    setExpandedId(step.id);
    setFocusTarget({ id: step.id, nonce: Date.now() });
  }, [dataset, analysis.outputColumns, pushPipelineStep]);

  const handleRetry = useCallback(() => {
    bumpQueryNonce();
    setPreviewNonce((n) => n + 1);
  }, [bumpQueryNonce]);

  const applySqlText = useCallback((text: string) => {
    const next = sanitizeManualSql(text);
    if (!next) {
      pushToast('warning', 'SQL cannot be empty', 'Enter a SELECT / WITH query, or restore auto-generated SQL.');
      return;
    }
    setSqlDraft(next);
    if (next === generatedSql) {
      clearCustomSql();
      pushToast('info', 'Synced with the pipeline', 'This SQL matches what the visual steps generate, so auto-generation stays on.');
    } else {
      setCustomSql(next);
      pushToast('success', 'Manual SQL applied', 'The preview, charts, and export will now use your edited SQL.');
    }
    setPreviewNonce((n) => n + 1);
    bumpQueryNonce();
  }, [generatedSql, clearCustomSql, setCustomSql, pushToast, bumpQueryNonce]);

  const resetSql = useCallback(() => {
    clearCustomSql();
    setSqlDraft(generatedSql);
    setPreviewNonce((n) => n + 1);
    bumpQueryNonce();
    pushToast('info', 'Auto-generated SQL restored', 'Pipeline steps are back in charge of SQL generation, and all steps apply again.');
  }, [clearCustomSql, generatedSql, pushToast, bumpQueryNonce]);

  const copySql = useCallback(async () => {
    const text = sqlOpen ? sqlDraft : activeSql;
    try {
      await navigator.clipboard.writeText(text);
      setSqlCopied(true);
      window.setTimeout(() => setSqlCopied(false), 1800);
      pushToast('success', 'SQL copied', 'Copied to the clipboard. Paste it into DuckDB or any other SQL tool.');
    } catch {
      pushToast('warning', 'Copy failed', 'The browser blocked clipboard access. Open the SQL panel and copy the text manually.');
    }
  }, [sqlOpen, sqlDraft, activeSql, pushToast]);

  const handleDetectEmpty = useCallback(async (step: PipelineStep, index: number) => {
    if (!dataset || probingStepId) return;
    const inputColumns = analysis.steps[index]?.inputColumns ?? getStepInputColumns(dataset.columns, steps, index);
    if (inputColumns.length === 0) return;
    setProbingStepId(step.id);
    try {
      const prefix = steps.slice(0, index);
      const prefixSql = compilePipelineSql(dataset.rawTable, dataset.columns, prefix);
      const exprs = inputColumns.map((column, i) =>
        'COUNT(*) FILTER (WHERE ' + '"' + column.name.replace(/"/g, '""') + '" IS NOT NULL AND TRIM(CAST(' + '"' + column.name.replace(/"/g, '""') + '" AS VARCHAR)) <> \'\') AS c' + i,
      );
      const probeSql = 'SELECT ' + exprs.join(', ') + ' FROM (\n' + prefixSql + '\n) AS __tl_probe';
      const meta = await engine.queryWindow(probeSql, 0, 1);
      const row = meta.rows[0] ?? [];
      let emptyNames = inputColumns.filter((_, i) => toCount(row[i]) === 0).map((column) => column.name);
      if (emptyNames.length === 0) {
        pushToast('info', 'No empty columns found', 'Every column in the current input has at least one non-empty value, so there is nothing to drop.');
        updatePipelineStep(step.id, { columns: [] } as Partial<PipelineStep>);
        return;
      }
      if (emptyNames.length >= inputColumns.length) {
        emptyNames = emptyNames.slice(0, inputColumns.length - 1);
        if (emptyNames.length === 0) {
          pushToast('warning', 'Cannot drop empty columns', 'Every column in the current input is empty, and the cleaning result must keep at least 1 column.');
          return;
        }
        pushToast('warning', 'Kept the last column', 'All columns are empty. To keep at least 1 column, only ' + emptyNames.length + ' ' + (emptyNames.length === 1 ? 'column was' : 'columns were') + ' selected.');
      } else {
        pushToast('success', 'Found ' + emptyNames.length + ' empty ' + (emptyNames.length === 1 ? 'column' : 'columns'), 'They are filled in below; adjust the selection as needed.');
      }
      updatePipelineStep(step.id, { columns: emptyNames } as Partial<PipelineStep>, true);
    } catch (error) {
      pushToast('error', 'Empty-column probe failed', formatQueryError(error));
    } finally {
      setProbingStepId(null);
    }
  }, [dataset, analysis.steps, steps, probingStepId, engine, pushToast, updatePipelineStep]);

  const handleClear = useCallback(() => {
    if (steps.length === 0) return;
    clearPipeline();
    setExpandedId(null);
    setFocusTarget(null);
    pushToast('info', 'Cleaning steps cleared', 'Use Undo in the top-left to restore the step chain.');
  }, [steps.length, clearPipeline, pushToast]);

  const handleUndo = useCallback(() => {
    undoPipeline();
    setExpandedId(null);
    setFocusTarget(null);
  }, [undoPipeline]);

  const handleRedo = useCallback(() => {
    redoPipeline();
    setExpandedId(null);
    setFocusTarget(null);
  }, [redoPipeline]);

  const openSaveRecipe = useCallback(() => {
    if (steps.length === 0) {
      pushToast('warning', 'No steps to save yet', 'Add at least one cleaning step before saving a reusable recipe.');
      return;
    }
    setRecipeName('');
    setSaveOpen(true);
  }, [steps.length, pushToast]);

  const confirmSaveRecipe = useCallback(() => {
    saveRecipe(recipeName);
    setSaveOpen(false);
    setRecipeName('');
  }, [saveRecipe, recipeName]);

  const handleApplyRecipe = useCallback((id: string) => {
    applyRecipe(id);
    setRecipesOpen(false);
    setExpandedId(null);
    setFocusTarget(null);
  }, [applyRecipe]);

  if (!dataset) {
    return (
      <div className="page clean-page" data-testid="clean-page">
        <div className="page-inner"><div className="empty-state"><div className="empty-state-title">No data loaded yet</div><div className="empty-state-desc">Import a file or sample dataset first.</div></div></div>
      </div>
    );
  }

  const freshResult = result.sql === effectiveSql && !result.loading && !result.error;
  const errorText = (result.sql === effectiveSql && result.error) ? result.error : previewError;
  const effectiveLoading = previewLoading || (!freshResult && result.loading);
  const outputRowsLabel = freshResult ? formatCount(result.rowCount) : effectiveLoading ? 'Calculating…' : result.error ? '—' : formatCount(previewRows.length) + (previewRows.length >= PREVIEW_ROWS ? '+' : '');
  const outputCols = freshResult && result.columns.length > 0 ? result.columns.length : customSql ? previewCols.length : analysis.outputColumns.length;
  const elapsedLabel = freshResult ? formatMs(result.elapsedMs) : previewElapsed != null ? formatMs(previewElapsed) : '—';
  const displayCols = previewCols.slice(0, PREVIEW_COL_LIMIT);
  const hiddenCols = Math.max(0, previewCols.length - displayCols.length);
  const sqlLineCount = activeSql.split('\n').length;
  const enabledCount = steps.filter((step) => !step.disabled).length;

  return (
    <div className="page clean-page" data-testid="clean-page">
      <div className="page-inner clean-inner">
        <div className="page-head clean-head">
          <div className="page-head-titles">
            <div className="eyebrow">PREPARE / CLEAN</div>
            <h1 className="page-title">Turn messy data <em>into a table you can trust.</em></h1>
            <p className="page-sub">Filter, deduplicate, rename, split, merge, and change types with no-code steps. Each step compiles live into editable DuckDB SQL—or open the advanced panel anytime to take over the query yourself.</p>
          </div>
          <div className="page-actions clean-actions">
            <div className="clean-history-group">
              <button type="button" className="icon-btn clean-head-iconbtn" data-testid="clean-undo" aria-label="Undo step" title={pastCount > 0 ? 'Undo the last step' : 'Nothing to undo'} disabled={pastCount === 0} onClick={handleUndo}><Undo2 size={16} /></button>
              <button type="button" className="icon-btn clean-head-iconbtn" data-testid="clean-redo" aria-label="Redo step" title={futureCount > 0 ? 'Redo' : 'Nothing to redo'} disabled={futureCount === 0} onClick={handleRedo}><Redo2 size={16} /></button>
            </div>
            <button type="button" className="btn btn-outline btn-sm clean-head-btn" data-testid="clean-recipes" onClick={() => setRecipesOpen(true)}><Bookmark size={14} /> Recipes{recipes.length > 0 ? <span className="clean-btn-count">{recipes.length}</span> : null}</button>
            <button type="button" className="btn btn-outline btn-sm clean-head-btn" data-testid="clean-save-recipe" onClick={openSaveRecipe}><Save size={14} /> Save as recipe</button>
            <button type="button" className="btn btn-ghost btn-sm clean-head-btn clean-head-clear" data-testid="clean-clear" onClick={handleClear} disabled={steps.length === 0}><Trash2 size={14} /> Clear</button>
          </div>
        </div>

        <div className="clean-stats card" data-testid="clean-stats" aria-label="Cleaning result summary">
          <div className="clean-stat"><span className="clean-stat-label"><Table2 size={13} /> Source rows</span><strong className="clean-stat-value">{formatCount(dataset.rowCount)}</strong></div>
          <i className="clean-stat-sep" />
          <div className="clean-stat"><span className="clean-stat-label"><Wand2 size={13} /> Enabled steps</span><strong className="clean-stat-value" data-testid="clean-stat-steps">{enabledCount}<em> / {steps.length}</em></strong></div>
          <i className="clean-stat-sep" />
          <div className="clean-stat clean-stat-main"><span className="clean-stat-label"><Layers size={13} /> Output rows</span><strong className="clean-stat-value" data-testid="clean-output-rows">{outputRowsLabel}</strong></div>
          <i className="clean-stat-sep" />
          <div className="clean-stat"><span className="clean-stat-label"><Eye size={13} /> Output columns</span><strong className="clean-stat-value" data-testid="clean-output-cols">{outputCols}</strong></div>
          <i className="clean-stat-sep" />
          <div className="clean-stat"><span className="clean-stat-label"><Clock size={13} /> Last run</span><strong className="clean-stat-value">{elapsedLabel}</strong></div>
          <div className={`clean-mode-pill${customSql ? ' is-manual' : ''}`} data-testid="clean-mode-badge">
            {customSql ? <Code2 size={13} /> : <Sparkles size={13} />} {customSql ? 'Manual SQL active' : 'Auto-generated SQL'}
          </div>
        </div>

        <div className="clean-layout">
          <section className="card clean-card clean-builder" aria-label="Cleaning step builder">
            <div className="clean-card-head">
              <div>
                <div className="clean-card-title"><span className="clean-card-step">01</span> Cleaning steps</div>
                <div className="clean-card-sub">Click an action to add a step · Reorder with the up and down buttons · Changes preview instantly</div>
              </div>
              <span className="clean-card-count">{steps.length} {steps.length === 1 ? 'step' : 'steps'}{analysis.skippedCount > 0 ? ' · ' + analysis.skippedCount + ' pending' : ''}</span>
            </div>

            <div className="clean-palette" role="group" aria-label="Add a cleaning step">
              {STEP_ORDER.map((type) => {
                const meta = STEP_META[type];
                const Icon = STEP_ICONS[type];
                return (
                  <button
                    key={type}
                    type="button"
                    className="clean-add-chip"
                    data-testid={stepTestId(type)}
                    title={meta.description}
                    onClick={() => addStep(type)}
                  >
                    <span className="clean-add-chip-icon"><Icon size={14} strokeWidth={1.9} /></span>
                    {meta.label}
                    <Plus size={12} className="clean-add-chip-plus" />
                  </button>
                );
              })}
            </div>

            <div className="clean-steps-wrap">
              {steps.length === 0 ? (
                <div className="clean-empty-state" data-testid="clean-empty-state">
                  <div className="clean-empty-art">
                    <span className="clean-empty-ring" />
                    <Sparkles size={22} strokeWidth={1.7} />
                  </div>
                  <strong>No cleaning steps yet</strong>
                  <p>Pick an action above to start, or load a saved recipe. Each step compiles into its own CTE—disable, reorder, or undo it anytime, or switch to advanced mode to edit the SQL directly.</p>
                  <div className="clean-empty-hints">
                    <span><Check size={12} /> Filters and dedupe only change the result, never the raw table</span>
                    <span><Check size={12} /> Incomplete steps or steps with missing columns are skipped safely</span>
                  </div>
                </div>
              ) : (
                <StepList
                  steps={steps}
                  analysis={analysis}
                  expandedId={expandedId}
                  focusTarget={focusTarget}
                  probingStepId={probingStepId}
                  engineReady={engineReady}
                  onExpand={(id) => setExpandedId(id)}
                  onUpdate={(id, patch) => updatePipelineStep(id, patch)}
                  onRemove={(id) => {
                    removePipelineStep(id);
                    setExpandedId((current) => (current === id ? null : current));
                  }}
                  onMove={(id, direction) => movePipelineStep(id, direction)}
                  onToggle={(id) => togglePipelineStep(id)}
                  onDetectEmpty={(step, index) => { void handleDetectEmpty(step, index); }}
                />
              )}
            </div>

            {quickFilters.length > 0 || sort ? (
              <div className="clean-inherited">
                <span><Eye size={13} /> View operations also active:</span>
                {quickFilters.map((f) => <i key={f.id} className="clean-inherited-chip">Filter {f.column} {f.operator}{f.value ? ' ' + f.value : ''}</i>)}
                {sort ? <i className="clean-inherited-chip">Sort {sort.column} {sort.direction === 'asc' ? 'ascending' : 'descending'}</i> : null}
                <button type="button" className="clean-linkbtn" onClick={() => setActiveSection('preview')}>Manage in Data preview</button>
              </div>
            ) : null}
          </section>

          <div className="clean-side">
            <section className="card clean-card clean-preview-card" aria-label="Transformed result preview">
              <div className="clean-card-head clean-preview-head">
                <div>
                  <div className="clean-card-title"><span className="clean-card-step">02</span> Result preview</div>
                  <div className="clean-card-sub">First {PREVIEW_ROWS} rows of the active SQL · See each step take effect live</div>
                </div>
                {freshResult ? <span className="clean-preview-live"><i /> Synced</span> : effectiveLoading ? <span className="clean-preview-live is-loading"><Loader2 size={12} className="clean-spin" /> Calculating</span> : <span className="clean-preview-live is-error"><AlertTriangle size={12} /> Needs attention</span>}
              </div>
              <div className="clean-preview-body" data-testid="clean-preview">
                {errorText ? (
                  <div className="clean-preview-error" data-testid="clean-preview-error" role="alert">
                    <span className="clean-error-icon"><AlertTriangle size={18} /></span>
                    <div className="clean-error-copy">
                      <strong>The current SQL did not run</strong>
                      <p>{customSql ? 'Check the syntax and column names in your manual SQL, or restore auto-generated SQL.' : 'Check the step settings and column names; the query reruns automatically once fixed.'}</p>
                      <pre className="clean-error-detail mono" data-testid="clean-sql-error">{errorText}</pre>
                      <div className="clean-error-actions">
                        {customSql ? <button type="button" className="btn btn-primary btn-sm" onClick={resetSql}><RotateCcw size={13} /> Restore auto-generated SQL</button> : null}
                        <button type="button" className="btn btn-outline btn-sm" onClick={handleRetry}><Play size={13} /> Retry</button>
                        {sqlOpen ? null : <button type="button" className="btn btn-ghost btn-sm" onClick={() => setSqlOpen(true)}><Code2 size={13} /> View SQL</button>}
                      </div>
                    </div>
                  </div>
                ) : effectiveLoading ? (
                  <div className="clean-preview-loading" data-testid="clean-preview-loading" role="status">
                    <div className="clean-preview-loading-head"><Loader2 size={15} className="clean-spin" /> Running the current query…</div>
                    <div className="clean-skeleton-table">
                      {Array.from({ length: 6 }).map((_, row) => (
                        <div className="clean-skeleton-row" key={row}>
                          {Array.from({ length: 5 }).map((__, col) => <span className="skeleton" key={col} style={{ width: 48 + ((row * 13 + col * 17) % 42) + '%' }} />)}
                        </div>
                      ))}
                    </div>
                  </div>
                ) : previewRows.length === 0 ? (
                  <div className="clean-preview-empty" data-testid="clean-preview-empty">
                    <div className="clean-preview-empty-icon"><Table2 size={22} strokeWidth={1.6} /></div>
                    <strong>No rows in this result</strong>
                    <p>{formatCount(freshResult ? result.rowCount : 0)} rows match the current conditions. Try loosening the filters, disabling a step, or restoring auto-generated SQL.</p>
                    <button type="button" className="btn btn-outline btn-sm" onClick={() => setActiveSection('preview')}><Eye size={13} /> View empty result in Data preview</button>
                  </div>
                ) : (
                  <div className="clean-preview-table-wrap">
                    <table className="clean-preview-table">
                      <thead>
                        <tr>
                          <th className="clean-preview-rownum">#</th>
                          {displayCols.map((column, index) => (
                            <th key={column.name + ':' + index} title={column.name + ' · ' + column.type}>
                              <span className="clean-preview-colname">{column.name}</span>
                              <span className="clean-preview-coltype">{column.type}</span>
                            </th>
                          ))}
                          {hiddenCols > 0 ? <th className="clean-preview-more">+{hiddenCols} {hiddenCols === 1 ? 'col' : 'cols'}</th> : null}
                        </tr>
                      </thead>
                      <tbody>
                        {previewRows.map((row, rowIndex) => (
                          <tr key={rowIndex} data-testid="clean-preview-row">
                            <td className="clean-preview-rownum">{rowIndex + 1}</td>
                            {displayCols.map((column, colIndex) => {
                              const value = row[colIndex];
                              const isNull = value === null || value === undefined;
                              const raw = cellText(value);
                              return (
                                <td key={column.name + ':' + colIndex} className={isNull ? 'is-null' : typeof value === 'number' ? 'is-num' : ''} title={isNull ? 'NULL' : raw} data-testid="clean-preview-cell">
                                  {isNull ? <span className="clean-cell-null">NULL</span> : raw}
                                </td>
                              );
                            })}
                            {hiddenCols > 0 ? <td className="clean-preview-more">…</td> : null}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
              <div className="clean-preview-foot">
                <span>
                  {freshResult ? <><strong>{formatCount(result.rowCount)}</strong> rows · {outputCols} cols · {formatMs(result.elapsedMs)}</> : customSql ? 'Manual SQL active' : 'Results generated by the pipeline'}
                  {freshResult && result.rowCount > PREVIEW_ROWS ? ' · Showing the first ' + PREVIEW_ROWS + ' rows' : ''}
                </span>
                <button type="button" className="btn btn-outline btn-sm clean-goto-preview" data-testid="clean-preview-goto" onClick={() => setActiveSection('preview')}>
                  Open all results in Data preview <ArrowRight size={14} />
                </button>
              </div>
            </section>

            <section className={`card clean-card clean-sql-card${sqlOpen ? ' is-open' : ''}`} data-testid="clean-sql-panel">
              <button type="button" className="clean-sql-toggle" data-testid="clean-sql-toggle" aria-expanded={sqlOpen} onClick={() => setSqlOpen((value) => !value)}>
                <span className="clean-sql-toggle-icon"><Code2 size={17} /></span>
                <span className="clean-sql-toggle-text">
                  <span className="clean-card-title">Advanced mode · View / edit SQL</span>
                  <span className="clean-card-sub">{sqlLineCount} {sqlLineCount === 1 ? 'line' : 'lines'} · Edit and run directly; restore auto-generated SQL to return to step mode</span>
                </span>
                <span className={`clean-sql-mode${customSql ? ' is-manual' : ''}`} data-testid="clean-generated-badge">{customSql ? 'Manual SQL active' : 'Auto SQL in sync'}</span>
                <ChevronDown size={17} className="clean-sql-chevron" />
              </button>
              {sqlOpen ? (
                <div className="clean-sql-body">
                  <div className="clean-sql-hint">
                    <span><Sparkles size={13} /> This SQL is compiled from the current steps, quick filters, and sort. Edit it freely, then press <kbd>Ctrl</kbd> / <kbd>⌘</kbd> + <kbd>Enter</kbd> or click Apply SQL &amp; run. Only a single read-only query is supported.</span>
                    {sqlDirty ? <span className="clean-sql-dirty"><i /> Unapplied changes</span> : customSql ? <span className="clean-sql-dirty is-manual"><i /> Using manual SQL</span> : null}
                  </div>
                  <div className="clean-sql-editor-wrap">
                    <SqlCodeEditor
                      value={sqlDraft}
                      onChange={(next) => setSqlDraft(next)}
                      onApply={applySqlText}
                      ariaLabel="Cleaning and query SQL editor"
                    />
                  </div>
                  <textarea className="sr-only" data-testid="clean-sql-draft" readOnly tabIndex={-1} aria-hidden="true" value={sqlDraft} />
                  <pre className="sr-only" data-testid="clean-generated-sql">{generatedSql}</pre>
                  {result.sql === effectiveSql && result.error ? (
                    <div className="clean-sql-error-banner" role="alert"><AlertTriangle size={14} /><span>{result.error}</span></div>
                  ) : null}
                  <div className="clean-sql-actions">
                    <div className="clean-sql-actions-left">
                      <button type="button" className="btn btn-primary btn-sm" data-testid="clean-sql-apply" onClick={() => applySqlText(sqlDraft)}><Play size={13} /> Apply SQL &amp; run</button>
                      {customSql ? <button type="button" className="btn btn-outline btn-sm" data-testid="clean-sql-reset" onClick={resetSql}><RotateCcw size={13} /> Restore auto-generated SQL</button> : <button type="button" className="btn btn-ghost btn-sm" data-testid="clean-sql-reset" onClick={() => setSqlDraft(generatedSql)} disabled={!sqlDirty}><RotateCcw size={13} /> Reset draft</button>}
                    </div>
                    <button type="button" className="btn btn-outline btn-sm" data-testid="clean-sql-copy" onClick={() => { void copySql(); }}>{sqlCopied ? <Check size={13} /> : <Copy size={13} />} {sqlCopied ? 'Copied' : 'Copy SQL'}</button>
                  </div>
                  <div className="clean-sql-foot">
                    <span><Code2 size={12} /> DuckDB SQL · Single read-only query · Table and column names safely quoted</span>
                    <span>{sqlDraft.split('\n').length} {sqlDraft.split('\n').length === 1 ? 'line' : 'lines'} · {sqlDraft.length} {sqlDraft.length === 1 ? 'character' : 'characters'}</span>
                  </div>
                </div>
              ) : null}
            </section>
          </div>
        </div>
      </div>

      {saveOpen ? (
        <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setSaveOpen(false); }}>
          <div className="modal clean-modal" role="dialog" aria-modal="true" aria-labelledby="clean-save-title" data-testid="clean-save-modal">
            <div className="modal-head">
              <div>
                <h2 className="modal-title" id="clean-save-title">Save as cleaning recipe</h2>
                <p className="modal-sub">Recipes are saved in this browser and can be reused on other datasets. Steps whose columns don't match are skipped safely.</p>
              </div>
              <button type="button" className="icon-btn" aria-label="Close" onClick={() => setSaveOpen(false)}><X size={17} /></button>
            </div>
            <div className="modal-body clean-modal-body">
              <div className="clean-recipe-summary">
                <span className="clean-recipe-summary-icon"><Bookmark size={17} /></span>
                <div><strong>{steps.length} {steps.length === 1 ? 'step' : 'steps'} · {enabledCount} enabled</strong><span>{steps.map((s) => STEP_META[s.type]?.label ?? s.type).join(' → ')}</span></div>
              </div>
              <label className="field">
                <span className="field-label">Recipe name</span>
                <input ref={recipeInputRef} className="input" data-testid="clean-recipe-name-input" value={recipeName} placeholder={'e.g., Standard orders cleanup · ' + steps.length + (steps.length === 1 ? ' step' : ' steps')} maxLength={40} onChange={(event) => setRecipeName(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); confirmSaveRecipe(); } }} />
                <span className="field-hint">Leave blank to name it "Cleaning recipe N" automatically. A recipe with the same name is updated.</span>
              </label>
            </div>
            <div className="modal-foot">
              <button type="button" className="btn btn-ghost" data-testid="clean-recipe-cancel" onClick={() => setSaveOpen(false)}>Cancel</button>
              <button type="button" className="btn btn-primary" data-testid="clean-recipe-confirm" onClick={confirmSaveRecipe}><Save size={14} /> Save recipe</button>
            </div>
          </div>
        </div>
      ) : null}

      {recipesOpen ? (
        <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setRecipesOpen(false); }}>
          <div className="modal clean-modal" role="dialog" aria-modal="true" aria-labelledby="clean-library-title" data-testid="clean-recipes-modal">
            <div className="modal-head">
              <div>
                <h2 className="modal-title" id="clean-library-title">Recipe library</h2>
                <p className="modal-sub">Saved cleaning step chains from this browser. Applying a recipe replaces the current steps (undo can restore them) and switches back to auto SQL.</p>
              </div>
              <button type="button" className="icon-btn" aria-label="Close" onClick={() => setRecipesOpen(false)}><X size={17} /></button>
            </div>
            <div className="modal-body clean-modal-body">
              {recipes.length === 0 ? (
                <div className="clean-recipes-empty" data-testid="clean-recipes-empty">
                  <div className="clean-recipes-empty-icon"><Bookmark size={22} strokeWidth={1.6} /></div>
                  <strong>No saved recipes yet</strong>
                  <p>Build a set of cleaning steps you use often (for example, "Deduplicate → Trim whitespace → Filter"), then click Save as recipe in the top-right corner. Reuse it on other datasets in one click.</p>
                  <button type="button" className="btn btn-primary btn-sm" onClick={() => { setRecipesOpen(false); openSaveRecipe(); }}><Plus size={14} /> Save current steps as recipe</button>
                </div>
              ) : (
                <ul className="clean-recipe-list">
                  {recipes.map((recipe) => (
                    <li key={recipe.id} className="clean-recipe-item" data-testid="clean-recipe-item">
                      <span className="clean-recipe-item-icon"><Bookmark size={16} /></span>
                      <div className="clean-recipe-item-text">
                        <strong>{recipe.name}</strong>
                        <span>{recipe.steps.length} {recipe.steps.length === 1 ? 'step' : 'steps'} · {formatDateTime(recipe.createdAt)}</span>
                        <div className="clean-recipe-steps">{recipe.steps.slice(0, 5).map((s) => <i key={s.id}>{STEP_META[s.type]?.label ?? s.type}</i>)}{recipe.steps.length > 5 ? <i>+{recipe.steps.length - 5}</i> : null}</div>
                      </div>
                      <div className="clean-recipe-item-actions">
                        <button type="button" className="icon-btn" aria-label={'Delete recipe ' + recipe.name} title="Delete recipe" data-testid="clean-recipe-delete" onClick={() => deleteRecipe(recipe.id)}><Trash2 size={14} /></button>
                        <button type="button" className="btn btn-primary btn-sm" data-testid="clean-recipe-apply" onClick={() => handleApplyRecipe(recipe.id)}><Play size={12} /> Apply</button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div className="modal-foot">
              <button type="button" className="btn btn-ghost" onClick={() => setRecipesOpen(false)}>Close</button>
              {recipes.length > 0 ? <button type="button" className="btn btn-outline" onClick={() => { setRecipesOpen(false); openSaveRecipe(); }}><Save size={14} /> Save current steps as recipe</button> : null}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

export default CleanPage;

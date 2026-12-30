import { useCallback, useRef, useState } from 'react';
import type { Dataset, SourceFormat } from '../types';
import type { ImportRequest, QueryEngine } from '../engine/types';
import { useAppStore } from '../store/useAppStore';
import { errorMessage, newId } from '../lib/id';
import { deriveDatasetName } from '../lib/importName';
import { formatBytes } from '../lib/fileMeta';

export interface ImportProgressState {
  title: string;
  label: string;
  file?: string;
  ratio?: number;
}

export interface RunImportConfig {
  files: File[];
  format: SourceFormat;
  pattern: string;
  datasetName?: string;
  tolerant?: boolean;
  header?: boolean;
  encoding?: ImportRequest['encoding'];
  delimiter?: string | 'auto';
  sourceKind: 'file' | 'sample';
}

const STAGE_RATIO: Record<string, number> = {
  register: 0.08,
  analyze: 0.16,
  materialize: 0.42,
  rejects: 0.82,
  checkpoint: 0.93,
  done: 1,
};

export function useImportFlow(engine: QueryEngine) {
  const [progress, setProgress] = useState<ImportProgressState | null>(null);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const busyRef = useRef(false);
  const seqRef = useRef(0);
  const registerDataset = useAppStore((s) => s.registerDataset);
  const closeImport = useAppStore((s) => s.closeImport);
  const pushToast = useAppStore((s) => s.pushToast);
  const dismissToastsByKind = useAppStore((s) => s.dismissToastsByKind);

  const clearError = useCallback(() => setError(null), []);

  const runImport = useCallback(async (config: RunImportConfig): Promise<Dataset | null> => {
    if (busyRef.current) return null;
    busyRef.current = true;
    const seq = ++seqRef.current;
    dismissToastsByKind('error');
    setError(null);
    setImporting(true);
    const fallbackName = deriveDatasetName(config.pattern, config.files);
    const name = (config.datasetName || fallbackName).trim() || fallbackName;
    const title = config.sourceKind === 'sample' ? `Loading sample “${name}”` : `Importing “${name}”`;
    setProgress({ title, label: 'Preparing the local parser…', ratio: 0.03 });
    try {
      if (!engine.isReady()) {
        throw new Error('The local engine is not ready yet. Wait a few seconds and try again.');
      }
      const base = newId('ds');
      const suffix = base.slice(3);
      const rawTable = 'raw_' + suffix;
      const request: ImportRequest = {
        files: config.files.map((f) => ({ name: f.name, size: f.size, format: config.format, file: f })),
        rawTable,
        header: config.header ?? true,
        encoding: config.encoding ?? 'auto',
        delimiter: config.delimiter ?? 'auto',
        tolerant: Boolean(config.tolerant),
      };
      const result = await engine.importFiles(request, (p) => {
        if (seq !== seqRef.current) return;
        const ratio = p.ratio ?? STAGE_RATIO[p.stage];
        setProgress((prev) => ({
          title,
          label: p.label || prev?.label || 'Processing…',
          file: p.file ?? prev?.file,
          ratio: ratio ?? prev?.ratio,
        }));
      });
      if (seq !== seqRef.current) return null;
      setProgress({ title, label: 'Saving the local workspace and preparing profiling…', ratio: 0.98 });
      const sizeBytes = config.files.reduce((sum, f) => sum + f.size, 0);
      const filesMeta = result.files?.length
        ? result.files
        : config.files.map((f) => ({ name: f.name, size: f.size, format: config.format }));
      const dataset: Dataset = {
        id: base,
        name,
        rawTable: result.rawTable || rawTable,
        files: filesMeta,
        pattern: config.pattern,
        format: result.format ?? config.format,
        columns: result.columns,
        rowCount: result.rowCount,
        sizeBytes,
        encoding: result.encoding,
        delimiter: result.delimiter,
        merged: Boolean(result.merged),
        sheets: result.sheets,
        rejectedCount: result.rejectedCount ?? 0,
        rejectedRows: result.rejectedRows ?? [],
        rejectedTable: result.rejectedTable ?? null,
        warnings: result.warnings ?? [],
        createdAt: Date.now(),
        sourceKind: config.sourceKind,
        persisted: engine.isOpfs(),
      };
      registerDataset(dataset);
      closeImport();
      setError(null);
      pushToast(
        'success',
        'Import complete, profiling started',
        `${result.rowCount.toLocaleString('en-US')} rows × ${result.columns.length} columns · ${formatBytes(sizeBytes)} · ${(result.elapsedMs / 1000).toFixed(2)}s`,
      );
      if (dataset.rejectedCount > 0) {
        pushToast(
          'warning',
          `Rejected ${dataset.rejectedCount.toLocaleString('en-US')} bad rows`,
          'Rows that failed to parse were saved separately. Download rejected_rows.csv from the Export page to inspect them.',
        );
      }
      setProgress(null);
      setImporting(false);
      busyRef.current = false;
      return dataset;
    } catch (err) {
      const message = errorMessage(err);
      if (seq === seqRef.current) {
        setError(message);
        setProgress(null);
        setImporting(false);
        busyRef.current = false;
        pushToast('error', 'Import failed', message.length > 320 ? message.slice(0, 320) + '…' : message);
      }
      return null;
    }
  }, [engine, registerDataset, closeImport, pushToast, dismissToastsByKind]);

  return { runImport, progress, importing, error, clearError };
}

export type ImportFlow = ReturnType<typeof useImportFlow>;

import { useEffect, useMemo, useRef, useState } from 'react';
import type { ChangeEvent, KeyboardEvent } from 'react';
import {
  ArrowLeft,
  ArrowUpRight,
  Braces,
  Check,
  ChevronDown,
  CircleCheck,
  CircleX,
  Clock,
  Copy,
  CopyCheck,
  Database,
  Download,
  FileDown,
  FileSpreadsheet,
  FileText,
  Info,
  Layers,
  Lightbulb,
  LockKeyhole,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Table2,
  Trash,
  X,
} from 'lucide-react';
import type { ExportFormat, ExportRecord } from '../../types';
import type { ExportProgress, ExportRequest, ExportResult, QueryEngine } from '../../engine/types';
import { useAppStore } from '../../store/useAppStore';
import { errorMessage, newId } from '../../lib/id';
import {
  COMPRESSION_OPTIONS,
  DEFAULT_EXPORT_PREFIX,
  DEFAULT_SHEET_NAME,
  DELIMITER_OPTIONS,
  EXPORT_EXTENSIONS,
  EXPORT_FORMATS,
  EXPORT_FORMAT_LABELS,
  REJECTED_REPORT_FILENAME,
  SHEET_NAME_MAX_LENGTH,
  XLSX_MAX_ROWS,
  buildExportFilename,
  copyTextToClipboard,
  defaultFilenamePrefix,
  effectiveExportRows,
  formatBytes,
  formatDuration,
  formatFullDateTime,
  formatHistoryTime,
  formatNumber,
  resolveDownloadFilename,
  resolveFilenamePrefix,
  sanitizeFilenameInputLive,
  sanitizeSheetName,
  sanitizeSheetNameLive,
  sheetLiveSanitizationHint,
  sheetNameCharCount,
  summarizeExportScope,
  triggerBlobDownload,
  validateSheetName,
  xlsxTruncates,
} from './helpers';
import type { ExportCompression, ExportDelimiter } from './helpers';
import './export.css';

export interface ExportPageProps {
  engine: QueryEngine;
}

type IconComponent = typeof FileText;

interface FormatMeta {
  format: ExportFormat;
  name: string;
  ext: string;
  tagline: string;
  description: string;
  Icon: IconComponent;
}

const FORMAT_META: readonly FormatMeta[] = [
  {
    format: 'csv',
    name: 'CSV',
    ext: '.csv',
    tagline: 'Universal exchange',
    description: 'Comma-separated and readable by Excel and databases alike; UTF-8 encoded so it opens cleanly.',
    Icon: FileText,
  },
  {
    format: 'parquet',
    name: 'Parquet',
    ext: '.parquet',
    tagline: 'Recommended · Compact',
    description: 'Columnar storage with Zstandard compression; built for large datasets and downstream analysis in DuckDB or BI tools.',
    Icon: Layers,
  },
  {
    format: 'jsonl',
    name: 'JSONL',
    ext: '.jsonl',
    tagline: 'Log- and developer-friendly',
    description: 'One JSON object per line, no wrapping array — a natural fit for scripts and stream processing.',
    Icon: Braces,
  },
  {
    format: 'xlsx',
    name: 'XLSX',
    ext: '.xlsx',
    tagline: 'Business handoff',
    description: 'Our own writer: branded header, frozen top row, and auto-filter; capped at 1,048,576 rows per sheet.',
    Icon: FileSpreadsheet,
  },
];

const FORMAT_BADGE_CLASS: Record<ExportFormat, string> = {
  csv: 'badge-teal',
  parquet: 'badge-forest',
  jsonl: 'badge-blue',
  xlsx: 'badge-coral',
};

const XLSX_STYLE_FEATURES: readonly string[] = ['Branded header', 'Frozen top row', 'Auto-filter', 'Auto-fit columns'];

const REJECTED_PREVIEW_LIMIT = 6;
const SQL_COPY_RESET_MS = 2200;
const NEW_RECORD_HIGHLIGHT_MS = 3600;
const CANCEL_CALL_GRACE_MS = 800;
const CANCEL_SETTLE_GRACE_MS = 1400;

interface ActiveRun {
  seq: number;
  format: ExportFormat;
  filename: string;
  rowCount: number;
  canceled: boolean;
  finished: boolean;
  promise: Promise<ExportResult> | null;
}

interface LockedExport {
  seq: number;
  format: ExportFormat;
  filename: string;
  rowCount: number;
}

interface ExportSuccessInfo {
  id: string;
  filename: string;
  format: ExportFormat;
  bytes: number;
  rows: number;
  durationMs: number;
  truncated: boolean;
  warnings: string[];
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, ms);
  });
}

/** Wait up to ms for a promise to settle; never rejects. */
async function promiseSettlesWithin(promise: Promise<unknown> | null, ms: number): Promise<boolean> {
  if (!promise) return true;
  let timer: number | null = null;
  try {
    const settled = await Promise.race([
      promise.then(() => true, () => true),
      new Promise<boolean>((resolve) => {
        timer = window.setTimeout(() => resolve(false), ms);
      }),
    ]);
    return settled;
  } finally {
    if (timer !== null) window.clearTimeout(timer);
  }
}

export function ExportPage({ engine }: ExportPageProps) {
  const dataset = useAppStore((s) => s.dataset);
  const result = useAppStore((s) => s.result);
  const customSql = useAppStore((s) => s.customSql);
  const pipelineSteps = useAppStore((s) => s.pipelineSteps);
  const quickFilters = useAppStore((s) => s.quickFilters);
  const sort = useAppStore((s) => s.sort);
  const exportHistory = useAppStore((s) => s.exportHistory);
  const addExportRecord = useAppStore((s) => s.addExportRecord);
  const clearExportHistory = useAppStore((s) => s.clearExportHistory);
  const setActiveSection = useAppStore((s) => s.setActiveSection);
  const pushToast = useAppStore((s) => s.pushToast);
  const bumpQueryNonce = useAppStore((s) => s.bumpQueryNonce);
  const openImport = useAppStore((s) => s.openImport);

  const [format, setFormat] = useState<ExportFormat>('csv');
  const [filenamePrefix, setFilenamePrefix] = useState<string>(() =>
    defaultFilenamePrefix(useAppStore.getState().dataset?.name ?? ''),
  );
  const [includeHeader, setIncludeHeader] = useState(true);
  const [delimiter, setDelimiter] = useState<ExportDelimiter>(',');
  const [compression, setCompression] = useState<ExportCompression>('zstd');
  const [sheetName, setSheetName] = useState(DEFAULT_SHEET_NAME);
  const [sheetNotice, setSheetNotice] = useState<string | null>(null);
  const [sqlOpen, setSqlOpen] = useState(false);
  const [copiedSql, setCopiedSql] = useState(false);
  const [rejectedOpen, setRejectedOpen] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [canceling, setCanceling] = useState(false);
  const [progress, setProgress] = useState<ExportProgress | null>(null);
  const [activeExport, setActiveExport] = useState<LockedExport | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [lastSuccess, setLastSuccess] = useState<ExportSuccessInfo | null>(null);
  const [justExportedId, setJustExportedId] = useState<string | null>(null);
  const [rejectedBusy, setRejectedBusy] = useState(false);
  const [rejectedError, setRejectedError] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const exportSeqRef = useRef(0);
  const activeRunRef = useRef<ActiveRun | null>(null);
  const rejectedSeqRef = useRef(0);
  const rejectedBusyRef = useRef(false);
  const copyTimerRef = useRef<number | null>(null);
  const highlightTimerRef = useRef<number | null>(null);
  const formatRefs = useRef<Partial<Record<ExportFormat, HTMLButtonElement | null>>>({});

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
      if (highlightTimerRef.current !== null) {
        window.clearTimeout(highlightTimerRef.current);
        highlightTimerRef.current = null;
      }
    };
  }, []);

  const datasetId = dataset?.id ?? null;
  const datasetName = dataset?.name ?? '';

  // A different dataset gets a fresh filename prefix, preview state and rejected-report state.
  useEffect(() => {
    setFilenamePrefix(defaultFilenamePrefix(datasetName));
    setSheetName(DEFAULT_SHEET_NAME);
    setSheetNotice(null);
    setExportError(null);
    setLastSuccess(null);
    setJustExportedId(null);
    setRejectedError(null);
    setRejectedOpen(true);
    setSqlOpen(false);
    if (highlightTimerRef.current !== null) {
      window.clearTimeout(highlightTimerRef.current);
      highlightTimerRef.current = null;
    }
    rejectedSeqRef.current += 1;
    rejectedBusyRef.current = false;
    setRejectedBusy(false);
    // Intentionally keyed on dataset identity/name only: typing must not reset user input.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [datasetId, datasetName]);

  // A new result invalidates old inline feedback. A running export keeps its own snapshot.
  useEffect(() => {
    setExportError(null);
    setLastSuccess(null);
    setCopiedSql(false);
  }, [result.version]);

  const sql = result.sql ?? '';
  const sqlReady = sql.trim().length > 0;
  const sqlLineCount = sql.split('\n').length;
  const loading = result.loading;
  const resultError = result.error;
  const rowCount = result.rowCount;
  const columnCount = result.columns.length;
  const noDataset = !dataset;
  const emptyResult = !noDataset && !loading && !resultError && rowCount === 0;

  const summary = useMemo(
    () =>
      summarizeExportScope({
        customSql,
        pipelineSteps,
        quickFilters,
        sort,
        rowCount,
        columnCount,
      }),
    [customSql, pipelineSteps, quickFilters, sort, rowCount, columnCount],
  );

  const finalFilename = buildExportFilename(filenamePrefix, format);
  const sheetResolved = sanitizeSheetName(sheetName);
  const sheetLength = sheetNameCharCount(sheetName);
  const xlsxOverLimit = format === 'xlsx' && xlsxTruncates(rowCount);
  const rowsForButton = effectiveExportRows(rowCount, format);
  const rejectedRows = dataset?.rejectedRows ?? [];
  const previewRows = useMemo(
    () => rejectedRows.slice(0, REJECTED_PREVIEW_LIMIT),
    [rejectedRows],
  );
  const hasRejected = Boolean(dataset && dataset.rejectedCount > 0);
  const showRejectedCard = hasRejected && Boolean(dataset?.rejectedTable);
  const showRejectedUnavailable = hasRejected && !dataset?.rejectedTable;
  const showCleanNote = Boolean(dataset && dataset.rejectedCount === 0);

  let disabledReason: string | null = null;
  if (exporting) disabledReason = 'Exporting — please wait…';
  else if (rejectedBusy) disabledReason = 'Generating the rejected-rows report — please wait…';
  else if (noDataset) disabledReason = 'No dataset loaded yet';
  else if (loading) disabledReason = 'Calculating results…';
  else if (resultError) disabledReason = "The current result failed to calculate, so export isn't available";
  else if (rowCount <= 0) disabledReason = 'The current result has no rows to export';
  else if (!sqlReady) disabledReason = "The current result isn't ready yet";
  const canExport = disabledReason === null;

  let buttonLabel: string;
  if (exporting) {
    buttonLabel = canceling
      ? 'Canceling export…'
      : 'Exporting ' + EXPORT_FORMAT_LABELS[activeExport?.format ?? format] + '…';
  } else if (noDataset) {
    buttonLabel = 'Nothing to export yet';
  } else if (loading) {
    buttonLabel = 'Calculating results…';
  } else if (resultError) {
    buttonLabel = 'Result has an error';
  } else if (rowCount <= 0) {
    buttonLabel = 'Nothing to export yet';
  } else if (rejectedBusy) {
    buttonLabel = 'Generating rejected-rows report…';
  } else if (!sqlReady) {
    buttonLabel = 'Waiting for results…';
  } else {
    buttonLabel = 'Export ' + EXPORT_FORMAT_LABELS[format] + ' · ' + formatNumber(rowsForButton) + ' rows';
  }

  let runMeta = formatNumber(rowsForButton) + ' rows';
  if (format === 'xlsx' && xlsxOverLimit) {
    runMeta = 'First ' + formatNumber(XLSX_MAX_ROWS) + ' rows only';
  }
  if (format === 'csv') {
    runMeta += ' · ' + (includeHeader ? 'Includes header' : 'No header');
  } else if (format === 'parquet') {
    const compressionLabel =
      compression === 'zstd'
        ? 'Zstandard'
        : compression === 'snappy'
          ? 'Snappy'
          : compression === 'gzip'
            ? 'Gzip'
            : 'No compression';
    runMeta += ' · ' + compressionLabel;
  } else if (format === 'jsonl') {
    runMeta += ' · NDJSON';
  } else if (format === 'xlsx') {
    runMeta += ' · Sheet "' + sheetResolved + '"';
  }

  const progressRatio =
    typeof progress?.ratio === 'number' ? Math.max(0, Math.min(1, progress.ratio)) : null;
  const progressPercent = progressRatio !== null ? Math.round(progressRatio * 100) : null;
  const progressRowsWritten =
    typeof progress?.rowsWritten === 'number' ? progress.rowsWritten : null;
  const runFormat = activeExport?.format ?? format;
  const runRows = activeExport?.rowCount ?? rowCount;
  const runFilename = activeExport?.filename ?? finalFilename;
  let progressValueText = 'Working…';
  if (runFormat === 'xlsx') {
    progressValueText =
      formatNumber(progressRowsWritten ?? 0) +
      ' / ' +
      formatNumber(effectiveExportRows(runRows, 'xlsx')) +
      ' rows' +
      (progressPercent !== null ? ' · ' + progressPercent + '%' : '');
  } else if (progressPercent !== null) {
    progressValueText = progressPercent + '%';
  }

  const clearTransientFeedback = () => {
    if (exportError) setExportError(null);
    if (lastSuccess) setLastSuccess(null);
  };

  const selectFormat = (next: ExportFormat) => {
    if (exporting) return;
    if (next !== format) setSheetNotice(null);
    setFormat(next);
    clearTransientFeedback();
  };

  const handleFormatKeyDown = (event: KeyboardEvent<HTMLButtonElement>, current: ExportFormat) => {
    if (exporting) return;
    const currentIndex = EXPORT_FORMATS.indexOf(current);
    let nextIndex: number | null = null;
    switch (event.key) {
      case 'ArrowRight':
      case 'ArrowDown':
        nextIndex = (currentIndex + 1) % EXPORT_FORMATS.length;
        break;
      case 'ArrowLeft':
      case 'ArrowUp':
        nextIndex = (currentIndex - 1 + EXPORT_FORMATS.length) % EXPORT_FORMATS.length;
        break;
      case 'Home':
        nextIndex = 0;
        break;
      case 'End':
        nextIndex = EXPORT_FORMATS.length - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    const nextFormat = EXPORT_FORMATS[nextIndex];
    selectFormat(nextFormat);
    formatRefs.current[nextFormat]?.focus();
  };

  const handleFilenameChange = (event: ChangeEvent<HTMLInputElement>) => {
    setFilenamePrefix(sanitizeFilenameInputLive(event.target.value));
    clearTransientFeedback();
  };

  const handleFilenameBlur = () => {
    setFilenamePrefix((current) => resolveFilenamePrefix(current));
  };

  const handleHeaderToggle = () => {
    if (exporting) return;
    setIncludeHeader((value) => !value);
    clearTransientFeedback();
  };

  const handleDelimiterChange = (event: ChangeEvent<HTMLSelectElement>) => {
    setDelimiter(event.target.value as ExportDelimiter);
    clearTransientFeedback();
  };

  const handleCompressionChange = (event: ChangeEvent<HTMLSelectElement>) => {
    setCompression(event.target.value as ExportCompression);
    clearTransientFeedback();
  };

  const handleSheetChange = (event: ChangeEvent<HTMLInputElement>) => {
    const raw = event.target.value;
    const live = sanitizeSheetNameLive(raw);
    setSheetName(live);
    setSheetNotice(sheetLiveSanitizationHint(raw) ?? validateSheetName(raw));
    clearTransientFeedback();
  };

  const handleSheetBlur = () => {
    setSheetName((current) => sanitizeSheetName(current));
    setSheetNotice(null);
  };

  const handleToggleSql = () => {
    setSqlOpen((value) => !value);
  };

  const handleCopySql = async () => {
    if (!sqlReady) return;
    const ok = await copyTextToClipboard(sql);
    if (!mountedRef.current) return;
    if (!ok) {
      pushToast('error', 'Copy failed', 'Your browser blocked clipboard access. Select the SQL and copy it manually.');
      return;
    }
    setCopiedSql(true);
    pushToast('success', 'Export SQL copied', 'Paste it into DuckDB or any SQL environment to reproduce this export scope.');
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => {
      copyTimerRef.current = null;
      if (mountedRef.current) setCopiedSql(false);
    }, SQL_COPY_RESET_MS);
  };

  const handleClearHistory = () => {
    if (exportHistory.length === 0) return;
    clearExportHistory();
    setJustExportedId(null);
    pushToast('info', 'Export history cleared', "Downloaded files aren't affected. New exports in this session will keep showing up here.");
  };

  /**
   * Idempotently finish a cancelled run: clear loading/progress, release the run slot and
   * toast once. If the engine did not settle in time (`detached`), the late result is ignored.
   */
  const finishCanceledRun = (run: ActiveRun, detached = false) => {
    if (run.finished) return;
    run.finished = true;
    if (activeRunRef.current === run) activeRunRef.current = null;
    if (mountedRef.current) {
      setExporting(false);
      setCanceling(false);
      setProgress(null);
      setActiveExport(null);
    }
    pushToast(
      detached ? 'warning' : 'info',
      'Export canceled',
      detached
        ? 'Requested a stop for ' + run.filename + '; any late result will be ignored and no file will download.'
        : 'Stopped generating ' + run.filename + '; no file was downloaded.',
    );
  };

  const handleExport = async () => {
    if (activeRunRef.current || exporting || rejectedBusyRef.current) return;
    if (!canExport || !dataset) return;

    const runSeq = exportSeqRef.current + 1;
    exportSeqRef.current = runSeq;
    const requestFormat = format;
    const requestFilename = buildExportFilename(filenamePrefix, requestFormat);
    const requestRowCount = rowCount;
    const requestSheetName = sanitizeSheetName(sheetName);
    const requestRowsForFallback = effectiveExportRows(requestRowCount, requestFormat);
    const run: ActiveRun = {
      seq: runSeq,
      format: requestFormat,
      filename: requestFilename,
      rowCount: requestRowCount,
      canceled: false,
      finished: false,
      promise: null,
    };
    activeRunRef.current = run;

    // Snapshot every option: changing the result or inputs mid-flight cannot alter this request.
    const request: ExportRequest = {
      sql,
      format: requestFormat,
      filename: requestFilename,
      header: includeHeader,
      delimiter,
      compression,
      sheetName: requestSheetName,
      xlsxMaxRows: XLSX_MAX_ROWS,
    };

    setExportError(null);
    setLastSuccess(null);
    setProgress(null);
    setActiveExport({
      seq: runSeq,
      format: requestFormat,
      filename: requestFilename,
      rowCount: requestRowCount,
    });
    setCanceling(false);
    setExporting(true);

    try {
      const exportPromise = engine.exportData(request, (update) => {
        if (!mountedRef.current) return;
        if (activeRunRef.current !== run || run.finished || run.canceled) return;
        setProgress(update);
      });
      run.promise = exportPromise;
      const response = await exportPromise;

      if (run.finished || run.canceled || activeRunRef.current !== run) {
        if (run.canceled && !run.finished) finishCanceledRun(run, false);
        return;
      }

      const downloadName = resolveDownloadFilename(response.filename, requestFilename, requestFormat);
      const bytes = Number.isFinite(response.bytes) ? response.bytes : response.blob.size;
      const rows = Number.isFinite(response.rows) ? response.rows : requestRowsForFallback;
      const durationMs = Number.isFinite(response.durationMs) ? response.durationMs : 0;
      const truncated = Boolean(response.truncated);
      const warnings = Array.isArray(response.warnings)
        ? response.warnings.filter((warning) => Boolean(warning && String(warning).trim()))
        : [];

      // Click the download anchor while still in the successful path; a failure here becomes
      // an export failure instead of a silent success.
      await triggerBlobDownload(response.blob, downloadName);

      run.finished = true;
      activeRunRef.current = null;

      const record: ExportRecord = {
        id: newId('export'),
        filename: downloadName,
        format: requestFormat,
        bytes,
        rows,
        durationMs,
        createdAt: Date.now(),
        ...(truncated ? { truncated: true } : {}),
      };
      addExportRecord(record);

      if (mountedRef.current) {
        setLastSuccess({
          id: record.id,
          filename: downloadName,
          format: requestFormat,
          bytes,
          rows,
          durationMs,
          truncated,
          warnings,
        });
        setProgress(null);
        setActiveExport(null);
        setExporting(false);
        setCanceling(false);
        setJustExportedId(record.id);
        if (highlightTimerRef.current !== null) window.clearTimeout(highlightTimerRef.current);
        highlightTimerRef.current = window.setTimeout(() => {
          highlightTimerRef.current = null;
          if (mountedRef.current) setJustExportedId(null);
        }, NEW_RECORD_HIGHLIGHT_MS);
      }

      pushToast(
        'success',
        'Export complete',
        downloadName + ' · ' + formatNumber(rows) + ' rows · ' + formatBytes(bytes),
      );
      const warningMessages: string[] = [];
      if (truncated) {
        warningMessages.push(
          'XLSX was truncated at the per-sheet limit: only the first ' +
            formatNumber(XLSX_MAX_ROWS) +
            ' rows were written. Export Parquet or CSV to get every row.',
        );
      }
      warningMessages.push(...warnings);
      if (warningMessages.length > 0) {
        pushToast(
          'warning',
          truncated ? 'Export truncated' : 'Export complete with notes',
          warningMessages.join(' '),
        );
      }
    } catch (error) {
      if (run.canceled) {
        finishCanceledRun(run, false);
        return;
      }
      if (run.finished || activeRunRef.current !== run) return;
      run.finished = true;
      activeRunRef.current = null;
      const message = errorMessage(error);
      if (mountedRef.current) {
        setExportError(message);
        setProgress(null);
        setActiveExport(null);
        setExporting(false);
        setCanceling(false);
      }
      pushToast('error', 'Export failed', message);
    } finally {
      if (activeRunRef.current === run) {
        activeRunRef.current = null;
        if (mountedRef.current) {
          setExporting(false);
          setCanceling(false);
          setProgress(null);
          setActiveExport(null);
        }
      }
    }
  };

  const handleCancel = async () => {
    const run = activeRunRef.current;
    if (!run || run.canceled || run.finished) return;
    run.canceled = true;
    if (mountedRef.current) setCanceling(true);

    // Best-effort cancellation: never let a stuck cancel() keep the UI loading forever.
    try {
      if (typeof engine.cancel === 'function') {
        await Promise.race([
          engine.cancel().catch(() => undefined),
          delay(CANCEL_CALL_GRACE_MS),
        ]);
      }
    } catch {
      /* best effort — fall through to settle / detach */
    }

    const settled = await promiseSettlesWithin(run.promise, CANCEL_SETTLE_GRACE_MS);
    if (run.finished) return;
    if (settled) {
      finishCanceledRun(run, false);
      return;
    }

    // The engine has not returned in time: detach the UI now, invalidate the pending run so
    // a late completion is ignored (no download, no history record).
    finishCanceledRun(run, true);
    exportSeqRef.current += 1;
  };

  const handleDownloadRejected = async () => {
    if (!dataset?.rejectedTable || rejectedBusyRef.current || exporting) return;
    const rejectedTable = dataset.rejectedTable;
    const rejectedCount = dataset.rejectedCount;
    const seq = rejectedSeqRef.current + 1;
    rejectedSeqRef.current = seq;
    rejectedBusyRef.current = true;
    setRejectedBusy(true);
    setRejectedError(null);

    try {
      const blob = await engine.exportRejected(rejectedTable, REJECTED_REPORT_FILENAME);
      if (seq !== rejectedSeqRef.current) return;
      await triggerBlobDownload(blob, REJECTED_REPORT_FILENAME);
      pushToast(
        'success',
        'Rejected-rows report downloaded',
        REJECTED_REPORT_FILENAME +
          ' · ' +
          formatNumber(rejectedCount) +
          ' rejected rows · ' +
          formatBytes(blob.size),
      );
    } catch (error) {
      if (seq !== rejectedSeqRef.current) return;
      const message = errorMessage(error);
      if (mountedRef.current) setRejectedError(message);
      pushToast('error', "Couldn't download the rejected-rows report", message);
    } finally {
      if (seq === rejectedSeqRef.current) {
        rejectedBusyRef.current = false;
        if (mountedRef.current) setRejectedBusy(false);
      }
    }
  };

  return (
    <div className="page export-page" data-testid="export-page">
      <div className="page-inner export-inner">
        <header className="page-head export-head">
          <div className="page-head-titles">
            <span className="eyebrow">EXPORT / DELIVERY</span>
            <h1 className="page-title">
              Hand your results to the <em>next stage.</em>
            </h1>
            <p className="page-sub">
              Convert and package files locally in your browser: export everything after the current cleaning, filters, and sort. Rows isolated during tolerant import can also be downloaded separately for review. Your data stays on this device.
            </p>
          </div>
          <div className="page-actions export-head-meta">
            <div className="export-head-pill" aria-live="polite">
              <span
                className={
                  'export-pill-dot' +
                  (loading ? ' is-loading' : resultError ? ' is-error' : '')
                }
                aria-hidden="true"
              />
              <span className="export-pill-label">
                {loading ? 'Calculating results' : resultError ? 'Result unavailable' : 'Current result'}
              </span>
              <span className="export-pill-value mono">
                {loading ? (
                  <span className="spinner export-pill-spinner" aria-hidden="true" />
                ) : resultError ? (
                  '—'
                ) : (
                  formatNumber(rowCount) + ' rows × ' + formatNumber(columnCount) + ' cols'
                )}
              </span>
            </div>
            {dataset && (
              <div className="export-head-dataset" title={dataset.name}>
                <Database size={13} aria-hidden="true" />
                <span className="truncate">{dataset.name}</span>
                {dataset.format && dataset.format !== 'mixed' && (
                  <span className="export-head-format mono">{dataset.format.toUpperCase()}</span>
                )}
              </div>
            )}
          </div>
        </header>

        <div className="export-grid">
          <div className="export-main">
            <section className="card export-card" aria-labelledby="export-formats-title">
              <div className="export-card-head">
                <div className="export-card-heading">
                  <span className="export-step mono" aria-hidden="true">
                    01
                  </span>
                  <div>
                    <h2 id="export-formats-title" className="export-card-title">
                      Choose a delivery format
                    </h2>
                    <p className="export-card-sub">
                      Four formats for four downstream needs. Click a card or use the arrow keys to switch.
                    </p>
                  </div>
                </div>
                <span className="badge badge-lime export-local-badge">
                  <LockKeyhole size={12} aria-hidden="true" /> Converted locally
                </span>
              </div>
              <div
                className="export-format-grid"
                role="radiogroup"
                aria-labelledby="export-formats-title"
              >
                {FORMAT_META.map((item) => {
                  const selected = format === item.format;
                  const FormatIcon = item.Icon;
                  return (
                    <button
                      key={item.format}
                      ref={(node) => {
                        formatRefs.current[item.format] = node;
                      }}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      className={'export-format-option' + (selected ? ' is-selected' : '')}
                      data-testid={'export-format-' + item.format}
                      disabled={exporting}
                      onClick={() => selectFormat(item.format)}
                      onKeyDown={(event) => handleFormatKeyDown(event, item.format)}
                    >
                      <span className="export-format-top">
                        <span className="export-format-icon">
                          <FormatIcon size={20} strokeWidth={1.8} aria-hidden="true" />
                        </span>
                        <span className="export-format-check" aria-hidden="true">
                          {selected && <Check size={13} strokeWidth={3.2} />}
                        </span>
                      </span>
                      <span className="export-format-name-row">
                        <span className="export-format-name">{item.name}</span>
                        <span className="export-format-ext mono">{item.ext}</span>
                      </span>
                      <span className="export-format-tagline">{item.tagline}</span>
                      <span className="export-format-desc">{item.description}</span>
                    </button>
                  );
                })}
              </div>
            </section>

            <section className="card export-card" aria-labelledby="export-options-title">
              <div className="export-card-head">
                <div className="export-card-heading">
                  <span className="export-step mono" aria-hidden="true">
                    02
                  </span>
                  <div>
                    <h2 id="export-options-title" className="export-card-title">
                      Set export options
                    </h2>
                    <p className="export-card-sub">
                      File name and format settings; the extension updates automatically with your choice.
                    </p>
                  </div>
                </div>
                <span className={'badge export-current-badge ' + FORMAT_BADGE_CLASS[format]}>
                  {EXPORT_FORMAT_LABELS[format]} · {EXPORT_EXTENSIONS[format]}
                </span>
              </div>

              <div className="export-options-body">
                <div className="field export-filename-field">
                  <div className="export-field-head">
                    <label className="field-label" htmlFor="export-filename-input">
                      File name
                    </label>
                    <span className="field-hint">Illegal characters are replaced with -, and an empty name falls back to tablelens-export</span>
                  </div>
                  <div className={'export-filename-box' + (exporting ? ' is-disabled' : '')}>
                    <FileText size={16} aria-hidden="true" className="export-filename-icon" />
                    <input
                      id="export-filename-input"
                      className="export-filename-input"
                      data-testid="export-filename"
                      type="text"
                      value={filenamePrefix}
                      placeholder={DEFAULT_EXPORT_PREFIX}
                      onChange={handleFilenameChange}
                      onBlur={handleFilenameBlur}
                      disabled={exporting}
                      autoComplete="off"
                      autoCapitalize="off"
                      spellCheck={false}
                      aria-describedby="export-filename-help"
                    />
                    <span className="export-filename-ext mono" aria-hidden="true">
                      {EXPORT_EXTENSIONS[format]}
                    </span>
                  </div>
                  <div className="export-filename-meta" id="export-filename-help">
                    <span>Full file name</span>
                    <code className="export-final-name mono" data-testid="export-final-filename">
                      {finalFilename}
                    </code>
                  </div>
                </div>

                <div className="export-options-panel">
                  {format === 'csv' && (
                    <>
                      <div className="export-option-grid">
                        <div className="export-option-row">
                          <div className="export-option-copy">
                            <span className="export-option-label" id="export-header-label">
                              Include header row
                            </span>
                            <span className="export-option-desc">
                              Write column names on the first row so Excel and databases can recognize fields.
                            </span>
                          </div>
                          <button
                            type="button"
                            role="switch"
                            aria-checked={includeHeader}
                            aria-labelledby="export-header-label"
                            className="switch"
                            data-testid="export-header-toggle"
                            onClick={handleHeaderToggle}
                            disabled={exporting}
                          />
                        </div>
                        <label className="field export-field">
                          <span className="field-label">Delimiter</span>
                          <select
                            className="select"
                            data-testid="export-delimiter"
                            value={delimiter}
                            onChange={handleDelimiterChange}
                            disabled={exporting}
                          >
                            {DELIMITER_OPTIONS.map((option) => (
                              <option key={option.display} value={option.value}>
                                {option.label} ({option.display})
                              </option>
                            ))}
                          </select>
                        </label>
                      </div>
                      <p className="export-format-note">
                        <CircleCheck size={14} aria-hidden="true" />
                        <span>UTF-8 encoded · Opens in Excel</span>
                        <span className="export-note-sep" aria-hidden="true">
                          /
                        </span>
                        <span>Values containing the delimiter are quoted automatically</span>
                      </p>
                    </>
                  )}

                  {format === 'parquet' && (
                    <>
                      <div className="export-option-grid export-option-grid-single">
                        <label className="field export-field">
                          <span className="field-label">Compression</span>
                          <select
                            className="select"
                            data-testid="export-compression"
                            value={compression}
                            onChange={handleCompressionChange}
                            disabled={exporting}
                          >
                            {COMPRESSION_OPTIONS.map((option) => (
                              <option key={option.value} value={option.value}>
                                {option.label}
                              </option>
                            ))}
                          </select>
                          <span className="field-hint">
                            Zstandard balances compression ratio and read/write speed, a good fit for most analysis workloads.
                          </span>
                        </label>
                        <div className="export-parquet-facts" aria-label="Parquet features">
                          <span className="export-fact-chip">
                            <Layers size={13} aria-hidden="true" /> Columnar storage
                          </span>
                          <span className="export-fact-chip">
                            <Sparkles size={13} aria-hidden="true" /> Column pruning on read
                          </span>
                          <span className="export-fact-chip">
                            <Database size={13} aria-hidden="true" /> DuckDB / BI-ready
                          </span>
                        </div>
                      </div>
                      <p className="export-format-note">
                        <CircleCheck size={14} aria-hidden="true" />
                        <span>Columnar compression for downstream analysis</span>
                        <span className="export-note-sep" aria-hidden="true">
                          /
                        </span>
                        <span>Scans only the columns you need</span>
                      </p>
                    </>
                  )}

                  {format === 'jsonl' && (
                    <div className="export-jsonl-block">
                      <p className="export-format-note">
                        <CircleCheck size={14} aria-hidden="true" />
                        <span>One JSON object per line · UTF-8 · No wrapping array</span>
                      </p>
                      <div className="export-jsonl-sample" aria-hidden="true">
                        <span className="export-jsonl-line">
                          <i className="export-jsonl-ln mono">01</i>
                          <code>{'{"id": 1001, "region": "East China", "amount": 128.5}'}</code>
                        </span>
                        <span className="export-jsonl-line">
                          <i className="export-jsonl-ln mono">02</i>
                          <code>{'{"id": 1002, "region": "South China", "amount": 86.0}'}</code>
                        </span>
                      </div>
                      <p className="field-hint">
                        No extra options needed: every line is a standalone JSON object, ready for log pipelines, script imports, and stream processing.
                      </p>
                    </div>
                  )}

                  {format === 'xlsx' && (
                    <>
                      <div className="export-xlsx-top">
                        <div className="field export-sheet-field">
                          <div className="export-field-head">
                            <label className="field-label" htmlFor="export-sheet-input">
                              Sheet name
                            </label>
                            <span className="export-sheet-count mono" aria-hidden="true">
                              {sheetLength}/{SHEET_NAME_MAX_LENGTH}
                            </span>
                          </div>
                          <input
                            id="export-sheet-input"
                            className="input"
                            data-testid="export-sheet-name"
                            type="text"
                            value={sheetName}
                            placeholder={DEFAULT_SHEET_NAME}
                            onChange={handleSheetChange}
                            onBlur={handleSheetBlur}
                            disabled={exporting}
                            autoComplete="off"
                            spellCheck={false}
                            aria-describedby="export-sheet-help"
                          />
                          <span className="field-hint" id="export-sheet-help">
                            [ ] : * ? / and backslashes aren't allowed; 31 characters max; leave empty to use "{DEFAULT_SHEET_NAME}".
                          </span>
                        </div>
                        <div className="export-xlsx-styles">
                          <span className="field-label">Built-in styling</span>
                          <div className="export-xlsx-style-grid">
                            {XLSX_STYLE_FEATURES.map((feature) => (
                              <span key={feature} className="export-style-chip">
                                <Check size={12} strokeWidth={3} aria-hidden="true" />
                                {feature}
                              </span>
                            ))}
                          </div>
                          <span className="field-hint">Our own writer · Single sheet · Single file</span>
                        </div>
                      </div>

                      {sheetNotice && (
                        <p className="export-field-notice" role="status">
                          <Info size={13} aria-hidden="true" /> {sheetNotice}
                        </p>
                      )}

                      {xlsxOverLimit ? (
                        <div className="export-xlsx-warning" role="alert" data-testid="export-xlsx-warning">
                          <span className="export-xlsx-warning-icon">
                            <Info size={16} aria-hidden="true" />
                          </span>
                          <div className="export-xlsx-warning-body">
                            <p className="export-xlsx-warning-title">
                              XLSX caps each sheet at 1,048,576 rows. The current result has {formatNumber(rowCount)} rows, so only the first 1,048,576 will be exported.
                            </p>
                            <p className="export-xlsx-warning-desc">
                              The remaining {formatNumber(Math.max(0, rowCount - XLSX_MAX_ROWS))} rows won't be written to the file. To deliver everything, switch to Parquet or CSV; you can still export XLSX, and history will flag it as "Truncated".
                            </p>
                            <div className="export-xlsx-warning-actions">
                              <button
                                type="button"
                                className="btn btn-sm btn-outline"
                                onClick={() => selectFormat('parquet')}
                                disabled={exporting}
                              >
                                Switch to Parquet
                              </button>
                              <button
                                type="button"
                                className="btn btn-sm btn-outline"
                                onClick={() => selectFormat('csv')}
                                disabled={exporting}
                              >
                                Switch to CSV
                              </button>
                            </div>
                          </div>
                        </div>
                      ) : (
                        <p className="export-xlsx-ok" data-testid="export-xlsx-limit-hint">
                          <CircleCheck size={14} aria-hidden="true" /> XLSX caps each sheet at 1,048,576 rows · The current result is within the limit
                        </p>
                      )}
                    </>
                  )}
                </div>
              </div>
            </section>

            <section
              className="card export-card export-scope-card"
              data-testid="export-scope-summary"
              aria-labelledby="export-scope-title"
            >
              <div className="export-card-head">
                <div className="export-card-heading">
                  <span className="export-step mono" aria-hidden="true">
                    03
                  </span>
                  <div>
                    <h2 id="export-scope-title" className="export-card-title">
                      Export scope
                    </h2>
                    <p className="export-card-sub">What you see is what you get. Confirm the scope, then generate the file.</p>
                  </div>
                </div>
                <span
                  className={
                    'badge export-mode-badge ' +
                    (summary.mode === 'sql' ? 'badge-coral' : 'badge-forest')
                  }
                >
                  {summary.mode === 'sql' ? (
                    <Database size={12} aria-hidden="true" />
                  ) : (
                    <Sparkles size={12} aria-hidden="true" />
                  )}
                  {summary.modeLabel}
                </span>
              </div>

              <div className="export-scope-note">
                <span className="export-scope-note-eq" aria-hidden="true">
                  =
                </span>
                <p>{summary.scopeNote}</p>
              </div>

              {noDataset ? (
                <div className="export-empty" data-testid="export-empty">
                  <span className="export-empty-icon">
                    <Table2 size={22} aria-hidden="true" />
                  </span>
                  <div className="export-empty-copy">
                    <p className="export-empty-title">No dataset to export yet</p>
                    <p className="export-empty-desc">
                      Import or open some data, clean and filter it, then come back here to deliver.
                    </p>
                    <div className="export-empty-actions">
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        onClick={() => openImport()}
                      >
                        <FileDown size={14} aria-hidden="true" /> Import data
                      </button>
                    </div>
                  </div>
                </div>
              ) : loading ? (
                <div className="export-loading" role="status" aria-live="polite">
                  <span className="spinner" aria-hidden="true" />
                  <div>
                    <p className="export-loading-title">Calculating results…</p>
                    <p className="export-loading-desc">
                      The current SQL is running in the engine; export is unavailable until it finishes.
                    </p>
                  </div>
                </div>
              ) : resultError ? (
                <div className="export-error-bar export-result-error" role="alert" data-testid="export-error">
                  <span className="export-error-icon">
                    <CircleX size={17} aria-hidden="true" />
                  </span>
                  <div className="export-error-body">
                    <p className="export-error-title">The current result failed to calculate, so export is unavailable</p>
                    <p className="export-error-msg">{resultError}</p>
                    <div className="export-error-actions">
                      <button
                        type="button"
                        className="btn btn-sm btn-outline"
                        onClick={() => bumpQueryNonce()}
                      >
                        <RefreshCw size={13} aria-hidden="true" /> Retry calculation
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-ghost"
                        onClick={() => setActiveSection('clean')}
                      >
                        <ArrowLeft size={13} aria-hidden="true" /> Back to Clean
                      </button>
                    </div>
                  </div>
                </div>
              ) : emptyResult ? (
                <div className="export-empty" data-testid="export-empty">
                  <span className="export-empty-icon">
                    <Table2 size={22} aria-hidden="true" />
                  </span>
                  <div className="export-empty-copy">
                    <p className="export-empty-title">No rows to export in this result</p>
                    <p className="export-empty-desc">
                      Filters may be too strict, or cleaning removed every row. Adjust the conditions and come back to export.
                    </p>
                    <div className="export-empty-actions">
                      <button
                        type="button"
                        className="btn btn-sm btn-outline"
                        onClick={() => setActiveSection('clean')}
                      >
                        <ArrowLeft size={13} aria-hidden="true" /> Back to Clean
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-ghost"
                        onClick={() => setActiveSection('preview')}
                      >
                        View in Data preview <ArrowUpRight size={13} aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                </div>
              ) : (
                <>
                  <div className="export-scope-hero">
                    <div className="export-scope-rows">
                      <span className="export-scope-label">Rows to export</span>
                      <span className="export-scope-number">{formatNumber(rowCount)}</span>
                      <span className="export-scope-unit">rows</span>
                    </div>
                    <div className="export-scope-cols">
                      <span className="export-scope-col-num mono">{formatNumber(columnCount)}</span>
                      <span>cols</span>
                      <span className="export-scope-hero-sep" aria-hidden="true" />
                      <span className="export-scope-all">All rows</span>
                    </div>
                  </div>
                  <dl className="export-scope-facts">
                    <div className="export-scope-fact">
                      <dt>Current mode</dt>
                      <dd>{summary.modeLabel}</dd>
                    </div>
                    <div className="export-scope-fact">
                      <dt>Active filters</dt>
                      <dd>{summary.filterLabel}</dd>
                    </div>
                    <div className="export-scope-fact">
                      <dt>Sort</dt>
                      <dd className="truncate" title={summary.sortLabel}>
                        {summary.sortLabel}
                      </dd>
                    </div>
                  </dl>
                </>
              )}

              {dataset && !resultError && !emptyResult && (
                <div className="export-scope-actions">
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => setActiveSection('clean')}
                  >
                    <ArrowLeft size={14} aria-hidden="true" /> Back to Clean
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => setActiveSection('preview')}
                  >
                    <Table2 size={14} aria-hidden="true" /> View in Data preview{' '}
                    <ArrowUpRight size={13} aria-hidden="true" />
                  </button>
                </div>
              )}
            </section>

            <section className="card export-run-card" aria-labelledby="export-run-title">
              <div className="export-run-main">
                <div className="export-run-copy">
                  <div className="export-card-heading">
                    <span className="export-step mono" aria-hidden="true">
                      04
                    </span>
                    <div>
                      <h2 id="export-run-title" className="export-card-title">
                        Run export
                      </h2>
                      <p className="export-card-sub">
                        The browser downloads the file as soon as it's ready — no server involved.
                      </p>
                    </div>
                  </div>
                  <div className="export-run-summary">
                    <span
                      className={'export-run-format-dot export-run-format-' + format}
                      aria-hidden="true"
                    />
                    <span className="export-run-file" title={finalFilename}>
                      {finalFilename}
                    </span>
                    <span className="export-run-meta">{runMeta}</span>
                  </div>
                </div>
                <div className="export-run-actions">
                  <button
                    type="button"
                    className={'btn btn-lg export-cta-btn' + (exporting ? ' is-busy' : '')}
                    data-testid="export-button"
                    onClick={handleExport}
                    disabled={!canExport}
                    aria-busy={exporting}
                    title={disabledReason ?? 'Export ' + EXPORT_FORMAT_LABELS[format] + ' file'}
                  >
                    {exporting ? (
                      <span className="spinner spinner-light export-cta-spinner" aria-hidden="true" />
                    ) : (
                      <span className="export-cta-icon" aria-hidden="true">
                        <Download size={17} strokeWidth={2.4} />
                      </span>
                    )}
                    <span className="export-cta-label">{buttonLabel}</span>
                  </button>
                  {exporting && (
                    <button
                      type="button"
                      className="btn btn-sm btn-outline export-cancel-btn"
                      data-testid="export-cancel"
                      onClick={handleCancel}
                      disabled={canceling}
                    >
                      {canceling ? (
                        <>
                          <span className="spinner export-cancel-spinner" aria-hidden="true" /> Canceling…
                        </>
                      ) : (
                        'Cancel export'
                      )}
                    </button>
                  )}
                  {disabledReason && !exporting && (
                    <span className="export-run-hint">{disabledReason}</span>
                  )}
                </div>
              </div>

              {exportError && !resultError && (
                <div
                  className="export-error-bar export-run-error"
                  role="alert"
                  data-testid="export-error"
                >
                  <span className="export-error-icon">
                    <CircleX size={17} aria-hidden="true" />
                  </span>
                  <div className="export-error-body">
                    <p className="export-error-title">Export failed — no file was created</p>
                    <p className="export-error-msg">{exportError}</p>
                    <div className="export-error-actions">
                      <button
                        type="button"
                        className="btn btn-sm btn-outline"
                        onClick={handleExport}
                        disabled={!canExport}
                      >
                        <RefreshCw size={13} aria-hidden="true" /> Retry export
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-ghost"
                        onClick={() => setExportError(null)}
                      >
                        Close
                      </button>
                    </div>
                  </div>
                  <button
                    type="button"
                    className="icon-btn export-error-dismiss"
                    aria-label="Dismiss error"
                    onClick={() => setExportError(null)}
                  >
                    <X size={15} aria-hidden="true" />
                  </button>
                </div>
              )}

              {exporting && (
                <div
                  className="export-progress"
                  data-testid="export-progress"
                  role="status"
                  aria-live="polite"
                >
                  <div className="export-progress-head">
                    <span className="export-progress-label">
                      <span className="spinner export-progress-spinner" aria-hidden="true" />
                      {progress?.label || 'Preparing export…'}
                    </span>
                    <span className="export-progress-value mono">{progressValueText}</span>
                  </div>
                  <div
                    className={
                      'export-progress-track' +
                      (progressRatio !== null ? '' : ' is-indeterminate')
                    }
                    role="progressbar"
                    aria-label="Export progress"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={progressPercent ?? undefined}
                  >
                    <span
                      className="export-progress-fill"
                      style={progressPercent !== null ? { width: progressPercent + '%' } : undefined}
                    />
                  </div>
                  <p className="export-progress-meta">
                    Generating <span className="mono">{runFilename}</span>
                    {runFormat === 'xlsx'
                      ? ' · Streamed row by row, downloads automatically when done'
                      : ' · Downloads automatically when done'}
                  </p>
                </div>
              )}

              {lastSuccess && !exporting && (
                <div className="export-success" data-testid="export-success" role="status">
                  <span className="export-success-icon">
                    <CircleCheck size={18} aria-hidden="true" />
                  </span>
                  <div className="export-success-body">
                    <p className="export-success-title">
                      Created and download started
                      {lastSuccess.truncated && (
                        <span className="badge badge-amber export-success-trunc">Truncated</span>
                      )}
                    </p>
                    <p className="export-success-meta">
                      <span className="mono export-success-name" title={lastSuccess.filename}>
                        {lastSuccess.filename}
                      </span>
                      <span className="export-success-sep" aria-hidden="true">
                        ·
                      </span>
                      <span>{formatNumber(lastSuccess.rows)} rows</span>
                      <span className="export-success-sep" aria-hidden="true">
                        ·
                      </span>
                      <span>{formatBytes(lastSuccess.bytes)}</span>
                      <span className="export-success-sep" aria-hidden="true">
                        ·
                      </span>
                      <span>{formatDuration(lastSuccess.durationMs)}</span>
                    </p>
                    {lastSuccess.truncated && (
                      <p className="export-success-note">
                        Truncated at the XLSX per-sheet limit: only the first 1,048,576 rows were written. For all{' '}
                        {formatNumber(rowCount)} rows, switch to Parquet or CSV.
                      </p>
                    )}
                    {lastSuccess.warnings.map((warning, index) => (
                      <p className="export-success-note" key={index + '-' + warning}>
                        <Info size={12} aria-hidden="true" /> {warning}
                      </p>
                    ))}
                  </div>
                </div>
              )}

              <div className="export-run-foot">
                <ShieldCheck size={14} aria-hidden="true" />
                <span>Generated locally · Nothing uploaded · Closing the page clears this session's history</span>
                {exporting && <span className="export-run-foot-note">Format and row count are locked while exporting</span>}
              </div>
            </section>

            <section className="card export-sql-card" aria-labelledby="export-sql-title">
              <div className={'export-sql-head' + (sqlOpen ? ' is-open' : '')}>
                <button
                  type="button"
                  className="export-sql-toggle"
                  data-testid="export-sql-toggle"
                  aria-expanded={sqlOpen}
                  aria-controls="export-sql-panel"
                  onClick={handleToggleSql}
                >
                  <span className="export-step export-step-ghost mono" aria-hidden="true">
                    05
                  </span>
                  <span className="export-sql-toggle-copy">
                    <span className="export-card-title" id="export-sql-title">
                      {sqlOpen ? 'Hide export SQL' : 'Show export SQL'}
                    </span>
                    <span className="export-card-sub">
                      The read-only statement actually executed
                      {summary.mode === 'sql' ? ' · Manual SQL is active' : ' · Updates automatically with cleaning steps'}
                    </span>
                  </span>
                  <span className="export-sql-toggle-right">
                    <span
                      className={
                        'badge ' + (summary.mode === 'sql' ? 'badge-coral' : 'badge-muted')
                      }
                    >
                      {summary.modeLabel}
                    </span>
                    <ChevronDown
                      size={17}
                      className={'export-sql-chevron' + (sqlOpen ? ' is-open' : '')}
                      aria-hidden="true"
                    />
                  </span>
                </button>
              </div>
              {sqlOpen && (
                <div className="export-sql-panel" id="export-sql-panel">
                  <div className="export-sql-toolbar">
                    <span className="export-sql-toolbar-label mono">
                      <Braces size={13} aria-hidden="true" /> result.sql
                      {sqlReady ? ' · ' + sqlLineCount + (sqlLineCount === 1 ? ' line' : ' lines') : ''}
                    </span>
                    <button
                      type="button"
                      className="btn btn-sm btn-outline export-sql-copy"
                      onClick={handleCopySql}
                      disabled={!sqlReady}
                      data-testid="export-sql-copy"
                    >
                      {copiedSql ? (
                        <CopyCheck size={13} aria-hidden="true" />
                      ) : (
                        <Copy size={13} aria-hidden="true" />
                      )}
                      {copiedSql ? 'Copied' : 'Copy SQL'}
                    </button>
                  </div>
                  <pre className="export-sql-pre mono" data-testid="export-sql-preview" tabIndex={0}>
                    {sqlReady ? sql : '-- No export SQL available yet'}
                  </pre>
                  <p className="export-sql-foot">
                    Export uses this SQL as its single source of truth; it updates when you change cleaning, quick filters, or sorting.
                  </p>
                </div>
              )}
            </section>
          </div>

          <aside className="export-side" aria-label="Export history and isolated bad rows">
            <section
              className="card export-history-card"
              data-testid="export-history"
              aria-labelledby="export-history-title"
            >
              <div className="export-side-head">
                <div>
                  <h2 className="export-card-title" id="export-history-title">
                    This session's exports
                  </h2>
                  <p className="export-card-sub">This session only — nothing is written to local storage.</p>
                </div>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm export-history-clear"
                  onClick={handleClearHistory}
                  disabled={exportHistory.length === 0}
                  data-testid="export-history-clear"
                  title={exportHistory.length === 0 ? 'No exports yet' : "Clear this session's export history"}
                >
                  <Trash size={13} aria-hidden="true" /> Clear
                </button>
              </div>

              {exportHistory.length === 0 ? (
                <div className="export-history-empty">
                  <span className="export-history-empty-icon">
                    <FileDown size={22} aria-hidden="true" />
                  </span>
                  <p className="export-history-empty-title">Your exports will show up here</p>
                  <p className="export-history-empty-desc">
                    After an export, the file name, row count, size, and duration land here so you can check what you delivered.
                  </p>
                </div>
              ) : (
                <ol className="export-history-list">
                  {exportHistory.map((record) => (
                    <li
                      key={record.id}
                      className={
                        'export-history-item' + (record.id === justExportedId ? ' is-new' : '')
                      }
                      data-testid="export-history-item"
                    >
                      <div className="export-history-item-top">
                        <span
                          className={
                            'badge export-history-badge ' + FORMAT_BADGE_CLASS[record.format]
                          }
                        >
                          {EXPORT_FORMAT_LABELS[record.format]}
                        </span>
                        <span
                          className="export-history-time"
                          title={'Exported ' + formatFullDateTime(record.createdAt)}
                        >
                          <Clock size={11} aria-hidden="true" /> {formatHistoryTime(record.createdAt)}
                        </span>
                      </div>
                      <p className="export-history-name mono" title={record.filename}>
                        {record.filename}
                      </p>
                      <div className="export-history-meta">
                        <span>{formatNumber(record.rows)} rows</span>
                        <i aria-hidden="true" />
                        <span>{formatBytes(record.bytes)}</span>
                        <i aria-hidden="true" />
                        <span>{formatDuration(record.durationMs)}</span>
                      </div>
                      {record.truncated && (
                        <p className="export-history-trunc">
                          <Info size={12} aria-hidden="true" /> Truncated at 1,048,576 rows
                        </p>
                      )}
                    </li>
                  ))}
                </ol>
              )}

              {exportHistory.length > 0 && (
                <p className="export-history-foot">
                  {exportHistory.length} total · Kept in this page only, not written to local storage.
                </p>
              )}
            </section>

            {showRejectedCard && dataset && (
              <section
                className="card export-rejected-card"
                data-testid="export-rejected-card"
                aria-labelledby="export-rejected-title"
              >
                <div className="export-rejected-head">
                  <span className="export-rejected-icon">
                    <ShieldCheck size={18} aria-hidden="true" />
                  </span>
                  <div className="export-rejected-copy">
                    <h2 className="export-card-title" id="export-rejected-title">
                      {formatNumber(dataset.rejectedCount)} bad rows isolated
                    </h2>
                    <p className="export-card-sub">
                      Tolerant import skipped these unparseable rows; the raw data stays in an isolation table and can be downloaded for manual review.
                    </p>
                  </div>
                  <span className="badge badge-amber">Isolated bad rows</span>
                </div>

                <div className="export-rejected-actions">
                  <button
                    type="button"
                    className="btn btn-outline btn-sm export-rejected-btn"
                    data-testid="export-rejected-btn"
                    onClick={handleDownloadRejected}
                    disabled={rejectedBusy || exporting}
                    title={exporting ? 'Wait for the current export to finish' : 'Download isolated bad rows as CSV'}
                  >
                    {rejectedBusy ? (
                      <>
                        <span className="spinner export-rejected-spinner" aria-hidden="true" /> Generating…
                      </>
                    ) : (
                      <>
                        <Download size={14} aria-hidden="true" /> Download rejected_rows.csv
                      </>
                    )}
                  </button>
                  {previewRows.length > 0 && (
                    <button
                      type="button"
                      className="export-rejected-toggle"
                      data-testid="export-rejected-preview-toggle"
                      aria-expanded={rejectedOpen}
                      aria-controls="export-rejected-preview"
                      onClick={() => setRejectedOpen((value) => !value)}
                    >
                      {rejectedOpen ? 'Hide preview' : 'Show preview (first ' + previewRows.length + ' rows)'}
                      <ChevronDown
                        size={14}
                        className={'export-sql-chevron' + (rejectedOpen ? ' is-open' : '')}
                        aria-hidden="true"
                      />
                    </button>
                  )}
                </div>

                {rejectedError && (
                  <div
                    className="export-rejected-error"
                    role="alert"
                    data-testid="export-rejected-error"
                  >
                    <CircleX size={14} aria-hidden="true" />
                    <div className="grow">
                      <p>Download failed: {rejectedError}</p>
                      <button
                        type="button"
                        className="export-link-btn"
                        onClick={handleDownloadRejected}
                        disabled={rejectedBusy || exporting}
                      >
                        Retry
                      </button>
                    </div>
                  </div>
                )}

                {rejectedOpen && previewRows.length > 0 && (
                  <div
                    className="export-rejected-preview"
                    id="export-rejected-preview"
                    data-testid="export-rejected-preview"
                  >
                    {previewRows.map((row, index) => (
                      <div
                        className="export-rejected-row"
                        key={row.line + '-' + row.errorType + '-' + index}
                      >
                        <div className="export-rejected-row-head">
                          <span className="export-rejected-line mono">
                            Line {formatNumber(row.line)}
                          </span>
                          <span className="export-rejected-type mono" title={row.errorType}>
                            {row.errorType || 'Parse failed'}
                          </span>
                          {row.sourceFile && (
                            <span
                              className="export-rejected-source truncate"
                              title={row.sourceFile}
                            >
                              {row.sourceFile}
                            </span>
                          )}
                        </div>
                        <p className="export-rejected-msg" title={row.errorMessage}>
                          {row.errorMessage || "This row couldn't be parsed"}
                        </p>
                        <code className="export-rejected-csv mono" title={row.csvLine}>
                          {row.csvLine || '(empty line)'}
                        </code>
                      </div>
                    ))}
                    <p className="export-rejected-more">
                      {dataset.rejectedCount > previewRows.length
                        ? 'Previewing the first ' +
                          previewRows.length +
                          ' rows · Download rejected_rows.csv for all ' +
                          formatNumber(dataset.rejectedCount) +
                          ' rows'
                        : formatNumber(dataset.rejectedCount) +
                          ' isolated rows · Download the CSV to see every raw line'}
                    </p>
                  </div>
                )}
              </section>
            )}

            {showRejectedUnavailable && (
              <section
                className="card export-rejected-card export-rejected-card-muted"
                aria-label="Bad-row isolation notice"
              >
                <div className="export-rejected-head">
                  <span className="export-rejected-icon">
                    <Info size={18} aria-hidden="true" />
                  </span>
                  <div className="export-rejected-copy">
                    <h2 className="export-card-title">
                      {formatNumber(dataset?.rejectedCount ?? 0)} bad rows detected
                    </h2>
                    <p className="export-card-sub">
                      The isolation table for this dataset isn't available, so rejected_rows.csv can't be generated. Re-import with tolerant import enabled and try again.
                    </p>
                  </div>
                </div>
              </section>
            )}

            {showCleanNote && (
              <div className="export-rejected-clean" data-testid="export-rejected-clean">
                <span className="export-clean-dot" aria-hidden="true" />
                <CircleCheck size={15} aria-hidden="true" />
                <span>No unparseable rows found in this import</span>
              </div>
            )}

            <section className="card export-tips" aria-labelledby="export-tips-title">
              <div className="export-tips-head">
                <span className="export-tips-icon">
                  <Lightbulb size={17} aria-hidden="true" />
                </span>
                <div>
                  <h2 className="export-card-title" id="export-tips-title">
                    Tips
                  </h2>
                  <p className="export-card-sub">Help your files land smoothly at the next stop.</p>
                </div>
              </div>
              <ul className="export-tips-list">
                <li>
                  <span className="export-tip-index mono" aria-hidden="true">
                    01
                  </span>
                  <div>
                    <strong>Large dataset? Reach for Parquet</strong>
                    <p>
                      Columnar storage plus Zstandard compression keeps files smaller and ready for further analysis in DuckDB, Python, or BI tools.
                    </p>
                  </div>
                </li>
                <li>
                  <span className="export-tip-index mono" aria-hidden="true">
                    02
                  </span>
                  <div>
                    <strong>Sharing with the business? Use XLSX</strong>
                    <p>
                      Branded header, frozen top row, auto-filter, and auto-fit columns let recipients filter and read right away. Above 1,048,576 rows, switch to Parquet or CSV.
                    </p>
                  </div>
                </li>
                <li>
                  <span className="export-tip-index mono" aria-hidden="true">
                    03
                  </span>
                  <div>
                    <strong>Everything happens in your browser</strong>
                    <p>
                      Conversion and packaging run locally and nothing is uploaded. Export history lives only in this session and clears on refresh.
                    </p>
                  </div>
                </li>
              </ul>
            </section>
          </aside>
        </div>
      </div>
    </div>
  );
}

export default ExportPage;

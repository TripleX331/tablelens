// TableLens DuckDB-Wasm engine: imports, queries, profiling, exports, OPFS persistence.
// All DuckDB work runs in DuckDB's own Web Worker; this adapter owns orchestration,
// Arrow conversion, CSV encoding/tolerance, XLSX streaming export and cancellation.
import * as duckdb from '@duckdb/duckdb-wasm';
import wasmUrl from '@duckdb/duckdb-wasm/dist/duckdb-eh.wasm?url';
import workerUrl from '@duckdb/duckdb-wasm/dist/duckdb-browser-eh.worker.js?url';
import { Table, tableToIPC } from 'apache-arrow';
import type {
  ColumnMeta, ColumnProfile, ColumnValue, ExportFormat, RejectedRow, SourceFileInfo, SourceFormat,
} from '../types';
import type {
  CellValue, EngineInitResult, ExportProgress, ExportRequest, ExportResult, ImportProgress,
  ImportRequest, ImportResult, ProfileBaseOverview, QueryCount, QueryEngine, QueryResultMeta,
} from './types';
import {
  assertSafeIdentifier, CancelledError, describeQuerySql, isCancelledMessage, quoteIdent, quoteLiteral,
  rawErrorMessage, sanitizeReadOnlySql, translateQueryError, wrapReadOnlySql,
} from './sql';
import {
  columnsFromBatchSchema, rowsFromBatches, toNumber, xlsxRowsFromBatch,
  type ArrowBatchLike,
} from './arrow';
import { runProfileColumn, runProfileOverview } from './profile';
import { listXlsxSheets } from '../lib/xlsx/sheets';
import { MAX_XLSX_ROWS, writeXlsx } from '../lib/xlsx/writer';

export { WasmDuckDBEngine };

const OPFS_DB_PATH = 'opfs://tablelens.duckdb';
const REJECT_LIMIT = 10_000;
const MAX_DUPLICATE_SCAN_ROWS = 300_000;
const MAX_WINDOW_LIMIT = 50_000;
const DEFAULT_XLSX_ROWS = MAX_XLSX_ROWS;

type OpKind = 'query' | 'import' | 'copy' | 'export-xlsx';

interface Runtime {
  worker: Worker;
  db: duckdb.AsyncDuckDB;
  conn: duckdb.AsyncDuckDBConnection;
  opfs: boolean;
  version: string;
}

interface ActiveOp {
  kind: OpKind;
  cancelRequested: boolean;
  finished: boolean;
  cancel: () => Promise<void>;
}

interface OpContext {
  runtime: Runtime;
  active: ActiveOp;
}

const nowMs = (): number => (typeof performance !== 'undefined' ? performance.now() : Date.now());
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

// ── File helpers ──────────────────────────────────────────────────────────────

const FORMAT_EXT: Record<SourceFormat, string> = {
  csv: 'csv', tsv: 'tsv', parquet: 'parquet', json: 'json', jsonl: 'jsonl', xlsx: 'xlsx',
};

function isSourceFormat(value: unknown): value is SourceFormat {
  return typeof value === 'string' && value in FORMAT_EXT;
}

function fileNameOf(file: File, fallback: string): string {
  return typeof file?.name === 'string' && file.name ? file.name : fallback;
}

type EncodingChoice = { encoding: 'utf-8' | 'gb18030' | 'utf-16le'; label: string; bom: boolean };

function isValidUtf8(bytes: Uint8Array): boolean {
  // Try trimming up to 3 trailing bytes in case the sample cut a multibyte character.
  for (let trim = 0; trim <= 3; trim++) {
    const end = bytes.length - trim;
    if (end <= 0) return true;
    try {
      new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, end));
      return true;
    } catch {
      /* try next */
    }
  }
  return false;
}

function detectEncoding(sample: Uint8Array, requested: ImportRequest['encoding']): EncodingChoice {
  const hasUtf8Bom = sample.length >= 3 && sample[0] === 0xef && sample[1] === 0xbb && sample[2] === 0xbf;
  const hasUtf16LeBom = sample.length >= 2 && sample[0] === 0xff && sample[1] === 0xfe;
  const hasUtf16BeBom = sample.length >= 2 && sample[0] === 0xfe && sample[1] === 0xff;
  if (requested === 'utf-8') return { encoding: 'utf-8', label: 'UTF-8', bom: hasUtf8Bom };
  if (requested === 'gb18030') return { encoding: 'gb18030', label: 'GB18030', bom: false };
  if (requested === 'utf-16le') return { encoding: 'utf-16le', label: 'UTF-16LE', bom: hasUtf16LeBom };
  if (hasUtf8Bom) return { encoding: 'utf-8', label: 'UTF-8', bom: true };
  if (hasUtf16LeBom) return { encoding: 'utf-16le', label: 'UTF-16LE', bom: true };
  if (hasUtf16BeBom) throw new Error('UTF-16 BE encoding was detected and is not supported yet. Re-save the file as UTF-8 or UTF-16 LE and import it again.');
  // NUL bytes strongly suggest UTF-16 without a BOM.
  let nulCount = 0;
  const probe = sample.subarray(0, Math.min(sample.length, 4096));
  for (let i = 0; i < probe.length; i++) if (probe[i] === 0) nulCount++;
  if (probe.length > 0 && nulCount / probe.length > 0.12) return { encoding: 'utf-16le', label: 'UTF-16LE', bom: false };
  if (isValidUtf8(sample)) return { encoding: 'utf-8', label: 'UTF-8', bom: false };
  return { encoding: 'gb18030', label: 'GB18030', bom: false };
}

function decodeSample(sample: Uint8Array, encoding: string): string {
  try {
    return new TextDecoder(encoding === 'utf-16le' ? 'utf-16le' : encoding === 'gb18030' ? 'gb18030' : 'utf-8').decode(sample);
  } catch {
    return new TextDecoder('utf-8').decode(sample);
  }
}

function transcodeToUtf8(bytes: Uint8Array, encoding: 'utf-8' | 'gb18030' | 'utf-16le'): Uint8Array {
  let text: string;
  if (encoding === 'utf-8') {
    text = new TextDecoder('utf-8').decode(bytes);
  } else {
    text = new TextDecoder(encoding).decode(bytes);
  }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  return new TextEncoder().encode(text);
}

function countDelimiterOutsideQuotes(line: string, delimiter: string): number {
  let inQuotes = false;
  let count = 0;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') { i++; continue; }
      inQuotes = !inQuotes;
    } else if (!inQuotes && ch === delimiter) {
      count++;
    }
  }
  return count;
}

function detectDelimiter(text: string, format: SourceFormat, requested: string | 'auto' | undefined): string {
  if (requested && requested !== 'auto' && typeof requested === 'string') return requested.slice(0, 1) || ',';
  if (format === 'tsv') return '\t';
  const candidates = [',', '\t', ';', '|'];
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).filter((line) => line.trim().length > 0).slice(0, 30);
  if (lines.length === 0) return ',';
  let best = ',';
  let bestScore = 0;
  for (const candidate of candidates) {
    const counts = lines.map((line) => countDelimiterOutsideQuotes(line, candidate)).filter((n) => n > 0);
    if (counts.length === 0) continue;
    const freq = new Map<number, number>();
    for (const n of counts) freq.set(n, (freq.get(n) ?? 0) + 1);
    let modeCount = 0;
    let modeFreq = 0;
    for (const [value, f] of freq) { if (f > modeFreq || (f === modeFreq && value > modeCount)) { modeFreq = f; modeCount = value; } }
    const score = modeFreq * 100 + (modeCount >= 1 ? 10 : 0) + Math.min(9, modeCount);
    if (score > bestScore) { bestScore = score; best = candidate; }
  }
  return best;
}

function delimiterLabel(value: string): string {
  if (value === '\t') return 'Tab';
  if (value === ',') return 'Comma';
  if (value === ';') return 'Semicolon';
  if (value === '|') return 'Pipe';
  return value;
}

function normalizeCsvDelimiter(value: string | undefined): string {
  if (value === ',' || value === ';' || value === '|') return value;
  if (value === '\t') return '\t';
  return ',';
}

function normalizeCompression(value: ExportRequest['compression']): string {
  if (value === 'snappy') return 'snappy';
  if (value === 'gzip') return 'gzip';
  if (value === 'none') return 'uncompressed';
  return 'zstd';
}

function safeExportFilename(name: string | undefined, format: ExportFormat): string {
  let base = String(name ?? '').trim().replace(/\\/g, '/').split('/').pop() ?? '';
  base = base.replace(/[\\/:*?"<>|\x00-\x1f]/g, '-').replace(/\s+/g, ' ').replace(/^[.\s-]+|[.\s]+$/g, '');
  base = base.replace(/\.(csv|tsv|parquet|jsonl|json|xlsx)$/i, '');
  if (base.length > 100) base = base.slice(0, 100).trim();
  if (!base) base = 'tablelens-export';
  return base + '.' + format;
}

function exportMime(format: ExportFormat): string {
  if (format === 'csv') return 'text/csv;charset=utf-8';
  if (format === 'parquet') return 'application/vnd.apache.parquet';
  if (format === 'jsonl') return 'application/x-ndjson;charset=utf-8';
  return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
}

function importHint(format: SourceFormat, tolerant: boolean): string {
  if ((format === 'csv' || format === 'tsv') && !tolerant) return ' Try enabling “Tolerant import · isolate bad rows”, or check the encoding / delimiter / header settings.';
  if (format === 'xlsx') return ' Make sure the file is an unencrypted .xlsx (legacy .xls is not supported) with at least one worksheet that contains data.';
  if (format === 'json' || format === 'jsonl') return ' Make sure the file is valid JSON: an array of objects or one JSON object per line.';
  return ' Check that the file is complete and not corrupted.';
}

function toArrayBufferView(value: Uint8Array): BlobPart {
  const copy = new Uint8Array(value.byteLength);
  copy.set(value);
  return copy.buffer;
}

// ── Engine ────────────────────────────────────────────────────────────────────

class WasmDuckDBEngine implements QueryEngine {
  private runtime: Runtime | null = null;
  private initPromise: Promise<EngineInitResult> | null = null;
  private ready = false;
  private opfs = false;
  private version = '';
  private queue: Promise<void> = Promise.resolve();
  private active: ActiveOp | null = null;
  private runtimeDead = false;
  private recovering: Promise<void> | null = null;
  private disposed = false;

  isReady(): boolean { return this.ready && !this.runtimeDead; }
  isOpfs(): boolean { return this.opfs; }
  getVersion(): string { return this.version; }

  async init(onProgress?: (p: { label: string; ratio?: number }) => void): Promise<EngineInitResult> {
    if (this.ready && this.runtime && !this.runtimeDead) {
      return { version: this.version, opfs: this.opfs, excel: true };
    }
    if (this.initPromise) return this.initPromise;
    this.initPromise = this.doInit(onProgress);
    try {
      return await this.initPromise;
    } finally {
      this.initPromise = null;
    }
  }

  private async doInit(onProgress?: (p: { label: string; ratio?: number }) => void): Promise<EngineInitResult> {
    this.disposed = false;
    onProgress?.({ label: 'Loading DuckDB-Wasm…', ratio: 0.06 });
    const canOpfs = typeof navigator !== 'undefined' && typeof navigator.storage?.getDirectory === 'function';
    let runtime: Runtime | null = null;
    let opfs = false;
    if (canOpfs) {
      try {
        runtime = await this.createRuntime(true);
        opfs = true;
      } catch (error) {
        console.warn('[TableLens] Local OPFS database unavailable; falling back to memory mode:', error);
        runtime = null;
      }
    }
    if (!runtime) {
      onProgress?.({ label: 'Starting the local engine in memory mode…', ratio: 0.3 });
      runtime = await this.createRuntime(false);
      opfs = false;
    }
    this.runtime = runtime;
    this.runtimeDead = false;
    this.opfs = opfs;
    this.version = runtime.version;
    onProgress?.({ label: 'Loading the local Excel extension…', ratio: 0.72 });
    const excel = await this.loadExcelExtension(runtime);
    this.ready = true;
    onProgress?.({ label: 'Local compute engine ready', ratio: 1 });
    return { version: this.version, opfs: this.opfs, excel };
  }

  private async createRuntime(useOpfs: boolean): Promise<Runtime> {
    const worker = new Worker(workerUrl);
    const db = new duckdb.AsyncDuckDB(new duckdb.VoidLogger(), worker);
    try {
      await db.instantiate(wasmUrl);
      if (useOpfs) {
        await db.open({ path: OPFS_DB_PATH, accessMode: duckdb.DuckDBAccessMode.READ_WRITE });
      }
      const conn = await db.connect();
      const version = await db.getVersion();
      return { worker, db, conn, opfs: useOpfs, version };
    } catch (error) {
      try { await db.terminate(); } catch { /* ignore */ }
      throw error;
    }
  }

  private async hardResetRuntime(): Promise<void> {
    if (this.runtimeDead) return;
    this.runtimeDead = true;
    const runtime = this.runtime;
    if (runtime) {
      try { await runtime.db.terminate(); } catch { /* ignore */ }
    }
  }

  private async ensureRuntimeUsable(): Promise<void> {
    if (this.disposed) throw new Error('The local engine was released. Refresh the page and try again.');
    if (this.recovering) { await this.recovering; return; }
    if (this.runtime && !this.runtimeDead) return;
    if (!this.ready) {
      await this.init();
      return;
    }
    this.recovering = this.recoverRuntime();
    try {
      await this.recovering;
    } finally {
      this.recovering = null;
    }
  }

  private async recoverRuntime(): Promise<void> {
    const old = this.runtime;
    this.runtime = null;
    this.runtimeDead = false;
    if (old) { try { await old.db.terminate(); } catch { /* ignore */ } }
    let runtime: Runtime;
    try {
      runtime = await this.createRuntime(this.opfs);
    } catch (error) {
      if (!this.opfs) throw error;
      console.warn('[TableLens] Could not reopen the OPFS database; falling back to memory mode:', error);
      this.opfs = false;
      runtime = await this.createRuntime(false);
    }
    this.runtime = runtime;
    this.version = runtime.version;
    await this.loadExcelExtension(runtime);
  }

  /** Load the bundled Excel extension from the same origin (no third-party network requests). */
  private async loadExcelExtension(runtime: Runtime): Promise<boolean> {
    try {
      const base = typeof document !== 'undefined' && document.baseURI ? document.baseURI : 'http://localhost/';
      const repo = new URL('duckdb/extensions', base).href.replace(/\/$/, '');
      await runtime.conn.query('SET custom_extension_repository=' + quoteLiteral(repo));
      await runtime.conn.query('INSTALL excel');
      await runtime.conn.query('LOAD excel');
      return true;
    } catch (error) {
      console.warn('[TableLens] Failed to load the local Excel extension; XLSX import may be unavailable:', error);
      return false;
    }
  }

  private async cancelActive(active: ActiveOp, runtime: Runtime): Promise<void> {
    try {
      if (active.kind === 'copy') {
        // DuckDB-Wasm cannot interrupt COPY promptly; try briefly and hard-reset the
        // OPFS worker if it is still busy. Persisted tables survive the restart.
        try { void runtime.conn.cancelSent().catch(() => undefined); } catch { /* ignore */ }
        if (runtime.opfs) {
          setTimeout(() => {
            if (this.active === active && !active.finished) void this.hardResetRuntime();
          }, 420);
        }
        return;
      }
      await runtime.conn.cancelSent();
    } catch {
      /* best effort */
    }
  }

  private enqueue<T>(kind: OpKind, fn: (ctx: OpContext) => Promise<T>): Promise<T> {
    const run = async (): Promise<T> => {
      await this.ensureRuntimeUsable();
      const runtime = this.runtime as Runtime;
      const active: ActiveOp = { kind, cancelRequested: false, finished: false, cancel: async () => undefined };
      active.cancel = async () => {
        if (active.cancelRequested || active.finished) return;
        active.cancelRequested = true;
        await this.cancelActive(active, runtime);
      };
      this.active = active;
      try {
        const result = await fn({ runtime, active });
        active.finished = true;
        return result;
      } catch (error) {
        active.finished = true;
        const raw = rawErrorMessage(error);
        if (active.cancelRequested || error instanceof CancelledError || isCancelledMessage(raw)) {
          throw new CancelledError('Operation cancelled');
        }
        throw translateQueryError(error);
      } finally {
        active.finished = true;
        if (this.active === active) this.active = null;
      }
    };
    const next = this.queue.then(run, run);
    this.queue = next.then(() => undefined, () => undefined);
    return next;
  }

  async cancel(): Promise<void> {
    const active = this.active;
    if (!active || active.finished) return;
    await active.cancel();
  }

  // ── Core SQL helpers (must be called inside an enqueued operation) ───────────

  private async send(runtime: Runtime, sql: string): Promise<ArrowBatchLike[]> {
    const reader = await runtime.conn.send(sql);
    const batches: ArrowBatchLike[] = [];
    for await (const batch of reader as unknown as AsyncIterable<ArrowBatchLike>) {
      batches.push(batch);
    }
    return batches;
  }

  private async queryRows(runtime: Runtime, sql: string): Promise<CellValue[][]> {
    const batches = await this.send(runtime, sql);
    return rowsFromBatches(batches);
  }

  private async exec(runtime: Runtime, sql: string): Promise<void> {
    await this.send(runtime, sql);
  }

  private async getColumnsInternal(runtime: Runtime, cleanSql: string): Promise<ColumnMeta[]> {
    const rows = await this.queryRows(runtime, describeQuerySql(cleanSql));
    return rows.map((row) => ({
      name: String(row[0] ?? ''),
      type: String(row[1] ?? 'VARCHAR'),
      nullable: row[2] == null ? undefined : String(row[2]).toUpperCase() === 'YES',
    }));
  }

  private async describeTable(runtime: Runtime, table: string): Promise<ColumnMeta[]> {
    const rows = await this.queryRows(runtime, 'DESCRIBE ' + quoteIdent(table));
    return rows.map((row) => ({
      name: String(row[0] ?? ''),
      type: String(row[1] ?? 'VARCHAR'),
      nullable: row[2] == null ? undefined : String(row[2]).toUpperCase() === 'YES',
    }));
  }

  private async countRowsInternal(runtime: Runtime, cleanSql: string): Promise<number> {
    const rows = await this.queryRows(runtime, 'SELECT COUNT(*) AS __tl_count FROM (\n' + cleanSql + '\n) AS __tl_sub');
    return Math.max(0, Math.round(toNumber(rows[0]?.[0], 0)));
  }

  // ── Public query API ─────────────────────────────────────────────────────────

  async getColumns(sql: string): Promise<ColumnMeta[]> {
    return this.enqueue('query', async ({ runtime }) => {
      const clean = sanitizeReadOnlySql(sql);
      return this.getColumnsInternal(runtime, clean);
    });
  }

  async countRows(sql: string): Promise<QueryCount> {
    return this.enqueue('query', async ({ runtime }) => {
      const start = nowMs();
      const clean = sanitizeReadOnlySql(sql);
      const count = await this.countRowsInternal(runtime, clean);
      return { count, elapsedMs: Math.max(0, nowMs() - start) };
    });
  }

  async queryWindow(sql: string, offset: number, limit: number): Promise<QueryResultMeta> {
    return this.enqueue('query', async ({ runtime }) => {
      const start = nowMs();
      const clean = sanitizeReadOnlySql(sql);
      const limitN = Math.max(0, Math.min(MAX_WINDOW_LIMIT, Math.floor(Number(limit) || 0)));
      const offsetN = Math.max(0, Math.floor(Number(offset) || 0));
      const wrapped = wrapReadOnlySql(clean, ' LIMIT ' + limitN + ' OFFSET ' + offsetN);
      const batches = await this.send(runtime, wrapped);
      const rows = rowsFromBatches(batches, limitN);
      let columns: ColumnMeta[];
      let ipcBytes: Uint8Array = new Uint8Array(0);
      if (batches.length > 0) {
        columns = columnsFromBatchSchema(batches[0]);
        try {
          const table = new Table(batches as never);
          ipcBytes = tableToIPC(table, 'stream');
        } catch {
          ipcBytes = new Uint8Array(0);
        }
      } else {
        columns = await this.getColumnsInternal(runtime, clean);
      }
      return { columns, rows, totalRows: rows.length, elapsedMs: Math.max(0, nowMs() - start), ipcBytes };
    });
  }

  async getColumnValues(sql: string, column: string, search?: string, limit = 100): Promise<ColumnValue[]> {
    return this.enqueue('query', async ({ runtime }) => {
      const clean = sanitizeReadOnlySql(sql);
      const limitN = Math.max(1, Math.min(500, Math.floor(Number(limit) || 100)));
      const qcol = quoteIdent(column);
      const conditions = [qcol + ' IS NOT NULL'];
      const term = typeof search === 'string' ? search.trim() : '';
      if (term) conditions.push('contains(lower(CAST(' + qcol + ' AS VARCHAR)), lower(' + quoteLiteral(term) + '))');
      const query =
        'SELECT CAST(' + qcol + ' AS VARCHAR) AS value, COUNT(*) AS cnt FROM (\n' + clean + '\n) AS __tl_sub WHERE ' + conditions.join(' AND ') +
        ' GROUP BY 1 ORDER BY 2 DESC, 1 ASC LIMIT ' + limitN;
      const rows = await this.queryRows(runtime, query);
      const out: ColumnValue[] = [];
      for (const row of rows) {
        if (row[0] == null) continue;
        out.push({ value: String(row[0]), count: Math.max(0, Math.round(toNumber(row[1], 0))) });
      }
      return out;
    });
  }

  // ── Profiling ────────────────────────────────────────────────────────────────

  async profileOverview(sql: string): Promise<ProfileBaseOverview> {
    return this.enqueue('query', async ({ runtime }) => {
      const clean = sanitizeReadOnlySql(sql);
      return runProfileOverview((query) => this.queryRows(runtime, query), clean);
    });
  }

  async profileColumn(sql: string, column: ColumnMeta, rowCount: number): Promise<ColumnProfile> {
    return this.enqueue('query', async ({ runtime }) => {
      const clean = sanitizeReadOnlySql(sql);
      return runProfileColumn((query) => this.queryRows(runtime, query), clean, column, rowCount);
    });
  }

  // ── Import ───────────────────────────────────────────────────────────────────

  async importFiles(req: ImportRequest, onProgress?: (p: ImportProgress) => void): Promise<ImportResult> {
    return this.enqueue('import', async ({ runtime, active }) => {
      const start = nowMs();
      const rawTable = assertSafeIdentifier(req.rawTable, 'target table name');
      if (!rawTable.startsWith('raw_')) throw new Error('Internal table names must start with raw_.');
      const files = Array.isArray(req.files) ? req.files : [];
      if (files.length === 0) throw new Error('No files to import.');
      const format = files[0]?.format;
      if (!isSourceFormat(format)) throw new Error('Unsupported file format.');
      if (files.some((f) => f.format !== format)) throw new Error('One import can contain only one file format. Import mixed formats in separate batches.');
      const tolerant = Boolean(req.tolerant) && (format === 'csv' || format === 'tsv');
      const header = req.header !== false;
      const rawSuffix = rawTable.replace(/^raw_/, '').replace(/[^A-Za-z0-9_]/g, '') || Date.now().toString(36);
      const rejectTable = 'rej_' + rawTable;
      const suffix = rawSuffix + '_' + Date.now().toString(36);
      const registered: { alias: string; file: File; fileName: string; rejectedTemp?: string; scannedTemp?: string; encodingLabel?: string; delimiter?: string }[] = [];
      const tempTables: string[] = [];
      const warnings: string[] = [];
      let materialized = false;
      let rejectsWritten = false;

      const cleanup = async (): Promise<void> => {
        for (const item of registered) {
          try { await runtime.db.dropFile(item.alias); } catch { /* ignore */ }
        }
        for (const table of tempTables) {
          try { await this.exec(runtime, 'DROP TABLE IF EXISTS ' + quoteIdent(table)); } catch { /* ignore */ }
        }
      };

      try {
        onProgress?.({ stage: 'register', label: 'Registering local files and detecting encodings…', ratio: 0.08 });
        let encodingLabel: string | undefined;
        let detectedDelimiter: string | null = null;
        let xlsxSheetsByFile: Map<number, string[]> | null = null;
        let xlsxSheetSources: { alias: string; fileName: string; sheetName: string }[] = [];

        for (let i = 0; i < files.length; i++) {
          const input = files[i];
          const file = input?.file;
          if (!(file instanceof Blob)) throw new Error('File ' + (i + 1) + ' is not a valid file object. Please choose the files again.');
          const fileName = fileNameOf(file, input?.name || 'file_' + (i + 1));
          if (file.size === 0) throw new Error('File “' + fileName + '” is empty and cannot be imported.');
          onProgress?.({ stage: 'register', label: 'Registering ' + fileName, file: fileName, ratio: 0.08 + (0.1 * i) / files.length });
          const alias = 'tl_src_' + suffix + '_' + i + '.' + FORMAT_EXT[format];

          if (format === 'xlsx') {
            const bytes = new Uint8Array(await file.arrayBuffer());
            let sheets: string[];
            try {
              const listed = await listXlsxSheets(bytes);
              sheets = listed.map((s) => s.name);
            } catch (error) {
              throw new Error('Could not read workbook “' + fileName + '”: ' + rawErrorMessage(error));
            }
            if (sheets.length === 0) throw new Error('Workbook “' + fileName + '” has no worksheets.');
            await runtime.db.registerFileBuffer(alias, bytes);
            registered.push({ alias, file, fileName });
            if (!xlsxSheetsByFile) xlsxSheetsByFile = new Map();
            xlsxSheetsByFile.set(i, sheets);
          } else if (format === 'csv' || format === 'tsv') {
            const sampleSize = Math.min(file.size, 131_072);
            const sample = new Uint8Array(await file.slice(0, sampleSize).arrayBuffer());
            const choice = detectEncoding(sample, req.encoding ?? 'auto');
            encodingLabel = choice.label;
            const sampleText = decodeSample(sample, choice.encoding);
            const delimiter = detectDelimiter(sampleText, format, req.delimiter);
            detectedDelimiter = delimiter;
            const needsTranscode = choice.encoding !== 'utf-8' || choice.bom;
            if (needsTranscode) {
              const bytes = new Uint8Array(await file.arrayBuffer());
              const utf8 = choice.encoding === 'utf-8' ? transcodeToUtf8(bytes, 'utf-8') : transcodeToUtf8(bytes, choice.encoding);
              await runtime.db.registerFileBuffer(alias, utf8);
            } else {
              await runtime.db.registerFileHandle(alias, file, duckdb.DuckDBDataProtocol.BROWSER_FILEREADER, true);
            }
            let rejectedTemp: string | undefined;
            let scannedTemp: string | undefined;
            if (tolerant) {
              rejectedTemp = 'tl_tmp_rej_' + suffix + '_' + i;
              scannedTemp = 'tl_tmp_scan_' + suffix + '_' + i;
              tempTables.push(rejectedTemp, scannedTemp);
            }
            registered.push({ alias, file, fileName, rejectedTemp, scannedTemp, encodingLabel: choice.label, delimiter });
          } else {
            await runtime.db.registerFileHandle(alias, file, duckdb.DuckDBDataProtocol.BROWSER_FILEREADER, true);
            registered.push({ alias, file, fileName });
          }
        }

        onProgress?.({ stage: 'analyze', label: 'Inferring field types and worksheet structure…', ratio: 0.22 });
        const sourceMeta = files.length > 1;
        const subqueries: string[] = [];

        if (format === 'xlsx') {
          // Validate each sheet with LIMIT 1 so empty sheets can be skipped gracefully.
          for (let i = 0; i < files.length; i++) {
            const item = registered[i];
            const sheets = xlsxSheetsByFile?.get(i) ?? [];
            for (const sheetName of sheets) {
              const sheetSql = 'SELECT * FROM read_xlsx(' + quoteLiteral(item.alias) + ', sheet=' + quoteLiteral(sheetName) + ', header=' + (header ? 'true' : 'false') + ') LIMIT 1';
              try {
                await this.queryRows(runtime, sheetSql);
                xlsxSheetSources.push({ alias: item.alias, fileName: item.fileName, sheetName });
              } catch (error) {
                const message = rawErrorMessage(error);
                if (/No rows found|empty|xlsx file/i.test(message) && /No rows found/i.test(message)) {
                  warnings.push('Sheet “' + sheetName + '” is empty and was skipped.');
                } else {
                  throw new Error('Could not read sheet “' + sheetName + '” from “' + item.fileName + '”: ' + message);
                }
              }
            }
          }
          if (xlsxSheetSources.length === 0) throw new Error('The workbook has no readable data rows: every worksheet is empty.');
          const multiSheet = xlsxSheetSources.length > 1;
          for (const source of xlsxSheetSources) {
            const meta = (multiSheet ? ', ' + quoteLiteral(source.sheetName) + ' AS _sheet' : '') + (sourceMeta ? ', ' + quoteLiteral(source.fileName) + ' AS _source_file' : '');
            subqueries.push('SELECT *' + meta + ' FROM read_xlsx(' + quoteLiteral(source.alias) + ', sheet=' + quoteLiteral(source.sheetName) + ', header=' + (header ? 'true' : 'false') + ')');
          }
        } else if (format === 'csv' || format === 'tsv') {
          for (const item of registered) {
            const meta = sourceMeta ? ', ' + quoteLiteral(item.fileName) + ' AS _source_file' : '';
            const options = ['header=' + (header ? 'true' : 'false'), 'delim=' + quoteLiteral(item.delimiter ?? ','), 'parallel=false'];
            if (tolerant && item.rejectedTemp && item.scannedTemp) {
              options.push('ignore_errors=true', 'store_rejects=true', 'rejects_table=' + quoteLiteral(item.rejectedTemp), 'rejects_scan=' + quoteLiteral(item.scannedTemp), 'rejects_limit=' + REJECT_LIMIT);
            }
            subqueries.push('SELECT *' + meta + ' FROM read_csv_auto(' + quoteLiteral(item.alias) + ', ' + options.join(', ') + ')');
          }
        } else if (format === 'parquet') {
          for (const item of registered) {
            const meta = sourceMeta ? ', ' + quoteLiteral(item.fileName) + ' AS _source_file' : '';
            subqueries.push('SELECT *' + meta + ' FROM read_parquet(' + quoteLiteral(item.alias) + ')');
          }
        } else {
          for (const item of registered) {
            const meta = sourceMeta ? ', ' + quoteLiteral(item.fileName) + ' AS _source_file' : '';
            subqueries.push('SELECT *' + meta + ' FROM read_json_auto(' + quoteLiteral(item.alias) + ')');
          }
        }

        if (subqueries.length === 0) throw new Error('No importable data source was found.');
        const unionSql = subqueries.join('\nUNION ALL BY NAME\n');
        onProgress?.({ stage: 'materialize', label: files.length > 1 ? 'Merging ' + files.length + ' files and writing them locally…' : 'Reading and writing the local table…', ratio: 0.38 });
        await this.exec(runtime, 'CREATE OR REPLACE TABLE ' + quoteIdent(rawTable) + ' AS SELECT * FROM (\n' + unionSql + '\n) AS __tl_import');
        materialized = true;
        onProgress?.({ stage: 'materialize', label: 'Table created. Counting rows and tidying up…', ratio: 0.72 });

        // Collect rejected rows into a persistent table + preview.
        let rejectedCount = 0;
        let rejectedTable: string | null = null;
        let rejectedRows: RejectedRow[] = [];
        if (tolerant) {
          onProgress?.({ stage: 'rejects', label: 'Collecting the rejected rows…', ratio: 0.78 });
          const rejectBranches: string[] = [];
          for (const item of registered) {
            if (!item.rejectedTemp) continue;
            try {
              const countRows = await this.queryRows(runtime, 'SELECT COUNT(*) AS n FROM ' + quoteIdent(item.rejectedTemp));
              if (toNumber(countRows[0]?.[0], 0) > 0) {
                rejectBranches.push(
                  'SELECT ' + quoteLiteral(item.fileName) + ' AS source_file, CAST("line" AS BIGINT) AS line, CAST(ANY_VALUE("error_type") AS VARCHAR) AS error_type, CAST(ANY_VALUE("error_message") AS VARCHAR) AS error_message, CAST(ANY_VALUE("csv_line") AS VARCHAR) AS csv_line FROM ' + quoteIdent(item.rejectedTemp) + ' GROUP BY "line"',
                );
              }
            } catch {
              // No rejects table was created because the file had no malformed rows.
            }
          }
          if (rejectBranches.length > 0) {
            await this.exec(runtime, 'CREATE OR REPLACE TABLE ' + quoteIdent(rejectTable) + ' AS\n' + rejectBranches.join('\nUNION ALL\n'));
            rejectsWritten = true;
            const cntRows = await this.queryRows(runtime, 'SELECT COUNT(*) AS n FROM ' + quoteIdent(rejectTable));
            rejectedCount = Math.max(0, Math.round(toNumber(cntRows[0]?.[0], 0)));
            const previewRows = await this.queryRows(runtime, 'SELECT source_file, line, error_type, error_message, csv_line FROM ' + quoteIdent(rejectTable) + ' ORDER BY source_file, line LIMIT 100');
            rejectedRows = previewRows.map((row) => ({
              sourceFile: row[0] == null ? undefined : String(row[0]),
              line: Math.max(0, Math.round(toNumber(row[1], 0))),
              errorType: String(row[2] ?? ''),
              errorMessage: String(row[3] ?? ''),
              csvLine: row[4] == null ? '' : String(row[4]),
            }));
            rejectedTable = rejectTable;
          } else {
            try { await this.exec(runtime, 'DROP TABLE IF EXISTS ' + quoteIdent(rejectTable)); } catch { /* ignore */ }
          }
        } else {
          try { await this.exec(runtime, 'DROP TABLE IF EXISTS ' + quoteIdent(rejectTable)); } catch { /* ignore */ }
        }

        const columns = await this.describeTable(runtime, rawTable);
        const rowCount = await this.countRowsInternal(runtime, 'SELECT * FROM ' + quoteIdent(rawTable));
        onProgress?.({ stage: 'checkpoint', label: 'Writing to the local workspace…', ratio: 0.9 });
        await cleanup();
        try { await this.exec(runtime, 'CHECKPOINT'); } catch (error) { warnings.push('CHECKPOINT did not finish, but the data is available in local memory: ' + rawErrorMessage(error)); }
        onProgress?.({ stage: 'done', label: 'Import complete', ratio: 1 });

        const filesMeta: SourceFileInfo[] = files.map((input, i) => {
          const name = fileNameOf(input.file, input.name || 'file_' + (i + 1));
          const entry: SourceFileInfo = { name, size: input.file?.size ?? input.size ?? 0, format };
          if (format === 'xlsx') entry.sheets = xlsxSheetsByFile?.get(i) ?? [];
          return entry;
        });
        const merged = files.length > 1 || (format === 'xlsx' && xlsxSheetSources.length > 1);
        return {
          rawTable, columns, rowCount, files: filesMeta, format,
          encoding: encodingLabel,
          delimiter: detectedDelimiter,
          merged,
          sheets: format === 'xlsx' ? xlsxSheetSources.map((s) => s.sheetName) : undefined,
          rejectedCount, rejectedRows, rejectedTable, warnings,
          elapsedMs: Math.max(0, nowMs() - start),
        };
      } catch (error) {
        await cleanup();
        if (materialized) {
          try { await this.exec(runtime, 'DROP TABLE IF EXISTS ' + quoteIdent(rawTable)); } catch { /* ignore */ }
          try { await this.exec(runtime, 'DROP TABLE IF EXISTS ' + quoteIdent('rej_' + rawTable)); } catch { /* ignore */ }
        }
        if (active.cancelRequested || error instanceof CancelledError || isCancelledMessage(rawErrorMessage(error))) {
          throw new CancelledError('Import cancelled');
        }
        let message = rawErrorMessage(error);
        for (const item of registered) {
          message = message.split(item.alias).join('“' + item.fileName + '”');
        }
        if (/No rows found/i.test(message) && format === 'xlsx') throw new Error('The Excel workbook has no readable data rows (all worksheets are empty).');
        if ((format === 'csv' || format === 'tsv') && !tolerant && /sniff|Invalid Input Error|CSV|conversion|quote/i.test(message)) {
          const names = files.slice(0, 3).map((f) => '“' + fileNameOf(f.file, f.name) + '”').join(', ');
          throw new Error('CSV files ' + names + ' contain rows that could not be parsed (common causes: shifted fields, unclosed quotes, or inconsistent delimiters/encodings). Turn on “Tolerant import · isolate bad rows” to skip them automatically and keep rejected_rows.csv, or check the delimiter / encoding / header settings and try again.');
        }
        if (/^(Could not read|Workbook|The workbook|The Excel workbook|UTF-16 BE|One import|Unsupported|File|No )/.test(message)) throw new Error(message);
        if (message.length > 700) message = message.slice(0, 700) + '…';
        throw new Error('Import failed: ' + message + importHint(format, tolerant));
      }
    });
  }

  // ── Exports ──────────────────────────────────────────────────────────────────

  async exportData(req: ExportRequest, onProgress?: (p: ExportProgress) => void): Promise<ExportResult> {
    const format = req?.format;
    if (format !== 'csv' && format !== 'parquet' && format !== 'jsonl' && format !== 'xlsx') {
      throw new Error('Unsupported export format: ' + String(format));
    }
    const kind: OpKind = format === 'xlsx' ? 'export-xlsx' : 'copy';
    return this.enqueue(kind, async ({ runtime, active }) => {
      const start = nowMs();
      const clean = sanitizeReadOnlySql(req.sql);
      const filename = safeExportFilename(req.filename, format);
      const token = Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
      onProgress?.({ stage: 'prepare', label: 'Preparing the export query…', ratio: 0.04 });

      if (format === 'xlsx') {
        const requestedLimit = typeof req.xlsxMaxRows === 'number' && Number.isFinite(req.xlsxMaxRows) ? Math.floor(req.xlsxMaxRows) : DEFAULT_XLSX_ROWS;
        const limit = Math.max(0, Math.min(MAX_XLSX_ROWS, requestedLimit));
        const total = await this.countRowsInternal(runtime, clean);
        const columns = await this.getColumnsInternal(runtime, clean);
        const warnings: string[] = [];
        const truncated = total > limit;
        if (truncated) {
          warnings.push('XLSX worksheets support up to ' + MAX_XLSX_ROWS.toLocaleString('en-US') + ' rows. Only the first ' + limit.toLocaleString('en-US') + ' rows were written; use Parquet or CSV to export all ' + total.toLocaleString('en-US') + ' rows.');
        }
        const rowsToWrite = Math.min(total, limit);
        const streamSql = wrapReadOnlySql(clean, ' LIMIT ' + (limit + 1));
        const runtimeRef = runtime;
        const activeRef = active;
        async function* streamRows(): AsyncGenerator<unknown[]> {
          const reader = await runtimeRef.conn.send(streamSql);
          try {
            for await (const batch of reader as unknown as AsyncIterable<ArrowBatchLike>) {
              for (const row of xlsxRowsFromBatch(batch)) {
                if (activeRef.cancelRequested) throw new CancelledError('Export cancelled');
                yield row;
              }
            }
          } finally {
            // Writer stops pulling at the row cap; the query is already LIMITed to cap + 1 so it finishes promptly.
          }
        }
        onProgress?.({ stage: 'writing', label: 'Writing XLSX…', ratio: 0.1, rowsWritten: 0 });
        const result = await writeXlsx({
          sheetName: req.sheetName || 'Data',
          columns: columns.map((column) => ({ name: column.name, type: column.type })),
          stream: streamRows(),
          maxRows: limit,
          onProgress: (rowsWritten) => {
            const ratio = 0.1 + 0.78 * (rowsToWrite > 0 ? Math.min(1, rowsWritten / rowsToWrite) : 1);
            onProgress?.({ stage: 'writing', label: 'Writing XLSX · ' + rowsWritten.toLocaleString('en-US') + ' rows', ratio, rowsWritten });
          },
        });
        onProgress?.({ stage: 'packaging', label: 'Packaging XLSX…', ratio: 0.93 });
        const isTruncated = Boolean(result.truncated) || truncated;
        onProgress?.({ stage: 'done', label: 'Export complete', ratio: 1, rowsWritten: result.rowsWritten });
        return {
          blob: result.blob, filename, bytes: result.blob.size, rows: result.rowsWritten,
          durationMs: Math.max(0, nowMs() - start), truncated: isTruncated, warnings,
        };
      }

      const total = await this.countRowsInternal(runtime, clean);
      const tempPath = '/tmp/tl_export_' + token + '.' + format;
      let copySql: string;
      if (format === 'csv') {
        const delimiter = normalizeCsvDelimiter(req.delimiter);
        copySql = 'COPY (\n' + clean + '\n) TO ' + quoteLiteral(tempPath) + ' (FORMAT csv, HEADER ' + (req.header === false ? 'false' : 'true') + ', DELIMITER ' + quoteLiteral(delimiter) + ')';
      } else if (format === 'parquet') {
        copySql = 'COPY (\n' + clean + '\n) TO ' + quoteLiteral(tempPath) + ' (FORMAT parquet, COMPRESSION ' + normalizeCompression(req.compression) + ')';
      } else {
        copySql = 'COPY (\n' + clean + '\n) TO ' + quoteLiteral(tempPath) + ' (FORMAT json)';
      }
      onProgress?.({ stage: 'writing', label: 'Generating ' + format.toUpperCase() + ' file…', ratio: 0.25 });
      try {
        await this.exec(runtime, copySql);
        onProgress?.({ stage: 'packaging', label: 'Packaging the file for download…', ratio: 0.84 });
        const bytes = await runtime.db.copyFileToBuffer(tempPath);
        try { await runtime.db.dropFile(tempPath); } catch { /* ignore */ }
        const blob = new Blob([toArrayBufferView(bytes)], { type: exportMime(format) });
        onProgress?.({ stage: 'done', label: 'Export complete', ratio: 1 });
        return {
          blob, filename, bytes: blob.size, rows: total,
          durationMs: Math.max(0, nowMs() - start), warnings: [],
        };
      } catch (error) {
        try { await runtime.db.dropFile(tempPath); } catch { /* ignore */ }
        throw error;
      }
    });
  }

  async exportRejected(rejectedTable: string, _filename?: string): Promise<Blob> {
    const table = assertSafeIdentifier(rejectedTable, 'rejected-rows table name');
    if (!table.startsWith('rej_')) throw new Error('Invalid rejected-rows table name.');
    return this.enqueue('copy', async ({ runtime }) => {
      const tempPath = '/tmp/tl_rejected_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7) + '.csv';
      const select = 'SELECT source_file, line, error_type, error_message, csv_line FROM ' + quoteIdent(table);
      try {
        await this.exec(runtime, 'COPY (' + select + ') TO ' + quoteLiteral(tempPath) + ' (FORMAT csv, HEADER true)');
        const bytes = await runtime.db.copyFileToBuffer(tempPath);
        try { await runtime.db.dropFile(tempPath); } catch { /* ignore */ }
        return new Blob([toArrayBufferView(bytes)], { type: 'text/csv;charset=utf-8' });
      } catch (error) {
        try { await runtime.db.dropFile(tempPath); } catch { /* ignore */ }
        throw error;
      }
    });
  }

  // ── Workspace table management ───────────────────────────────────────────────

  async listTables(): Promise<string[]> {
    return this.enqueue('query', async ({ runtime }) => {
      const rows = await this.queryRows(runtime, "SELECT table_name FROM information_schema.tables WHERE table_schema = 'main' ORDER BY table_name");
      return rows
        .map((row) => String(row[0] ?? ''))
        .filter((name) => name && !name.startsWith('rej_') && !name.startsWith('tl_tmp_'));
    });
  }

  async dropTable(rawTable: string): Promise<void> {
    const table = assertSafeIdentifier(rawTable, 'raw table name');
    if (!table.startsWith('raw_')) throw new Error('Only local tables created by import can be deleted.');
    return this.enqueue('query', async ({ runtime }) => {
      await this.exec(runtime, 'DROP TABLE IF EXISTS ' + quoteIdent(table));
      try { await this.exec(runtime, 'DROP TABLE IF EXISTS ' + quoteIdent('rej_' + table)); } catch { /* ignore */ }
      try { await this.exec(runtime, 'CHECKPOINT'); } catch { /* ignore */ }
    });
  }

  async checkpoint(): Promise<void> {
    return this.enqueue('query', async ({ runtime }) => {
      await this.exec(runtime, 'CHECKPOINT');
    });
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    this.ready = false;
    this.runtimeDead = false;
    const runtime = this.runtime;
    this.runtime = null;
    this.active = null;
    if (runtime) {
      try { await runtime.db.terminate(); } catch { /* ignore */ }
    }
  }
}

// Single shared engine instance for the whole app.
export const wasmEngine: QueryEngine = new WasmDuckDBEngine();

export default wasmEngine;
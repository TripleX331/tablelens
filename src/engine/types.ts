import type {
  ColumnMeta, ColumnProfile, ColumnValue, ExportFormat, ProfileKind,
  RejectedRow, SourceFileInfo, SourceFormat,
} from '../types';

export type CellValue = string | number | boolean | null;

export interface EngineInitResult {
  version: string;
  opfs: boolean;
  excel: boolean;
}

export interface ImportFileInput {
  name: string;
  size: number;
  format: SourceFormat;
  file: File;
}

export interface ImportRequest {
  files: ImportFileInput[];
  /** Unquoted DuckDB identifier, e.g. ds_ab12cd34_raw */
  rawTable: string;
  header?: boolean;
  encoding?: 'auto' | 'utf-8' | 'gb18030' | 'utf-16le';
  delimiter?: string | 'auto';
  /** CSV/TSV only: skip malformed rows and capture them in a rejects table. */
  tolerant?: boolean;
}

export interface ImportProgress {
  stage: 'register' | 'analyze' | 'materialize' | 'rejects' | 'checkpoint' | 'done';
  label: string;
  file?: string;
  ratio?: number;
}

export interface ImportResult {
  rawTable: string;
  columns: ColumnMeta[];
  rowCount: number;
  files: SourceFileInfo[];
  format: SourceFormat;
  encoding?: string;
  delimiter?: string | null;
  merged: boolean;
  sheets?: string[];
  rejectedCount: number;
  rejectedRows: RejectedRow[];
  rejectedTable?: string | null;
  warnings: string[];
  elapsedMs: number;
}

export interface QueryResultMeta {
  columns: ColumnMeta[];
  rows: CellValue[][];
  totalRows: number;
  elapsedMs: number;
  /** Arrow IPC stream bytes (transferred/decoded from DuckDB's Arrow Table). */
  ipcBytes: Uint8Array;
}

export interface QueryCount {
  count: number;
  elapsedMs: number;
}

export interface ExportRequest {
  sql: string;
  format: ExportFormat;
  filename: string;
  header?: boolean;
  delimiter?: string;
  compression?: 'zstd' | 'snappy' | 'gzip' | 'none';
  sheetName?: string;
  xlsxMaxRows?: number;
}

export interface ExportProgress {
  stage: 'prepare' | 'writing' | 'packaging' | 'done';
  label: string;
  ratio?: number;
  rowsWritten?: number;
}

export interface ExportResult {
  blob: Blob;
  filename: string;
  bytes: number;
  rows: number;
  durationMs: number;
  truncated?: boolean;
  warnings?: string[];
}

export interface ProfileBaseOverview {
  rowCount: number;
  columnCount: number;
  duplicateRows: number | null;
  elapsedMs: number;
}

export interface QueryEngine {
  init(onProgress?: (p: { label: string; ratio?: number }) => void): Promise<EngineInitResult>;
  isReady(): boolean;
  isOpfs(): boolean;
  getVersion(): string;
  importFiles(req: ImportRequest, onProgress?: (p: ImportProgress) => void): Promise<ImportResult>;
  queryWindow(sql: string, offset: number, limit: number): Promise<QueryResultMeta>;
  getColumns(sql: string): Promise<ColumnMeta[]>;
  countRows(sql: string): Promise<QueryCount>;
  profileOverview(sql: string): Promise<ProfileBaseOverview>;
  profileColumn(sql: string, column: ColumnMeta, rowCount: number): Promise<ColumnProfile>;
  getColumnValues(sql: string, column: string, search?: string, limit?: number): Promise<ColumnValue[]>;
  exportData(req: ExportRequest, onProgress?: (p: ExportProgress) => void): Promise<ExportResult>;
  exportRejected(rejectedTable: string, filename?: string): Promise<Blob>;
  /** Best-effort cancellation of the currently running operation. */
  cancel(): Promise<void>;
  listTables(): Promise<string[]>;
  dropTable(rawTable: string): Promise<void>;
  checkpoint(): Promise<void>;
  dispose(): Promise<void>;
}
// Shared domain types for TableLens.

export type SectionId = 'preview' | 'profile' | 'clean' | 'charts' | 'export';
export type SourceFormat = 'csv' | 'tsv' | 'parquet' | 'json' | 'jsonl' | 'xlsx';
export type ColumnTypeFamily = 'number' | 'temporal' | 'boolean' | 'string' | 'other';

export interface ColumnMeta {
  name: string;
  type: string;
  nullable?: boolean;
}

export interface SourceFileInfo {
  name: string;
  size: number;
  format: SourceFormat;
  sheets?: string[];
}

export interface RejectedRow {
  sourceFile?: string;
  line: number;
  errorType: string;
  errorMessage: string;
  csvLine: string;
}

export interface Dataset {
  id: string;
  name: string;
  /** Unquoted DuckDB identifier of the materialized raw table. */
  rawTable: string;
  files: SourceFileInfo[];
  pattern?: string;
  format: SourceFormat | 'mixed';
  columns: ColumnMeta[];
  rowCount: number;
  sizeBytes: number;
  encoding?: string;
  delimiter?: string | null;
  merged: boolean;
  sheets?: string[];
  rejectedCount: number;
  /** Preview rows (kept small for persistence); full rejects live in rejectedTable. */
  rejectedRows: RejectedRow[];
  rejectedTable?: string | null;
  warnings: string[];
  createdAt: number;
  sourceKind: 'file' | 'sample' | 'workspace';
  persisted?: boolean;
}

// ── Cleaning pipeline ────────────────────────────────────────────────────────

export type FilterOperator =
  | 'eq' | 'neq' | 'gt' | 'gte' | 'lt' | 'lte'
  | 'contains' | 'not_contains' | 'starts_with' | 'ends_with'
  | 'is_null' | 'is_not_null' | 'in' | 'between';

export type CastTargetType =
  | 'INTEGER' | 'BIGINT' | 'DOUBLE' | 'DECIMAL(18,2)' | 'VARCHAR' | 'BOOLEAN' | 'DATE' | 'TIMESTAMP';

export type ViewFilterOperator =
  | 'eq' | 'neq' | 'contains' | 'not_contains' | 'starts_with' | 'ends_with'
  | 'gt' | 'gte' | 'lt' | 'lte' | 'is_null' | 'is_not_null' | 'in';

interface BaseStep {
  id: string;
  disabled?: boolean;
}

export type PipelineStep =
  | (BaseStep & { type: 'filter'; column: string; operator: FilterOperator; value?: string; value2?: string; values?: string[] })
  | (BaseStep & { type: 'removeEmptyRows'; columns?: string[] })
  | (BaseStep & { type: 'deduplicate'; columns?: string[] })
  | (BaseStep & { type: 'renameColumn'; column: string; newName: string })
  | (BaseStep & { type: 'castColumn'; column: string; targetType: CastTargetType })
  | (BaseStep & { type: 'dropColumns'; columns: string[] })
  | (BaseStep & { type: 'removeEmptyColumns'; columns?: string[] })
  | (BaseStep & { type: 'splitColumn'; column: string; delimiter: string; newColumns: string[]; dropOriginal?: boolean })
  | (BaseStep & { type: 'mergeColumns'; columns: string[]; separator: string; newColumn: string; dropSource?: boolean })
  | (BaseStep & { type: 'trim'; columns?: string[] });

export type PipelineStepType = PipelineStep['type'];

export interface QuickFilter {
  id: string;
  column: string;
  operator: ViewFilterOperator;
  value?: string;
  values?: string[];
}

export interface SortState {
  column: string;
  direction: 'asc' | 'desc';
}

export interface PipelineRecipe {
  id: string;
  name: string;
  steps: PipelineStep[];
  createdAt: number;
}

// ── Profiling ────────────────────────────────────────────────────────────────

export type ProfileKind = 'numeric' | 'temporal' | 'categorical' | 'boolean' | 'other';

export interface HistogramBin {
  label: string;
  count: number;
  lower?: number;
  upper?: number;
}

export interface ColumnValue {
  value: string;
  count: number;
}

export interface ColumnProfile {
  column: string;
  type: string;
  kind: ProfileKind;
  rowCount: number;
  nonNullCount: number;
  nullCount: number;
  nullRate: number;
  distinctCount: number;
  min?: string | null;
  max?: string | null;
  q1?: number | null;
  median?: number | null;
  q3?: number | null;
  /** Formatted quartiles for every kind (numeric, temporal, …). */
  quartileLabels?: [string, string, string];
  mean?: number | null;
  std?: number | null;
  histogram: HistogramBin[];
  topValues: ColumnValue[];
  outlierCount?: number | null;
  elapsedMs: number;
  error?: string;
}

export type IssueSeverity = 'high' | 'medium' | 'low';

export interface ProfileIssue {
  id: string;
  severity: IssueSeverity;
  title: string;
  detail: string;
  column?: string;
}

export interface ProfileOverview {
  rowCount: number;
  columnCount: number;
  totalCells: number;
  missingCells: number;
  completeness: number;
  duplicateRows: number | null;
  healthScore: number;
  issues: ProfileIssue[];
  elapsedMs: number;
  profiledColumns: number;
}

// ── Charts ───────────────────────────────────────────────────────────────────

export type ChartType = 'bar' | 'line' | 'scatter' | 'box';
export type ChartAggregate = 'sum' | 'avg' | 'count' | 'min' | 'max' | 'median';

export interface ChartConfig {
  type: ChartType;
  xColumn: string;
  yColumn: string;
  aggregate: ChartAggregate;
  limit: number;
}

// ── Export / UI ──────────────────────────────────────────────────────────────

export type ExportFormat = 'csv' | 'parquet' | 'jsonl' | 'xlsx';

export interface ExportRecord {
  id: string;
  filename: string;
  format: ExportFormat;
  bytes: number;
  rows: number;
  durationMs: number;
  createdAt: number;
  truncated?: boolean;
}

export type ToastKind = 'info' | 'success' | 'error' | 'warning';

export interface Toast {
  id: string;
  kind: ToastKind;
  title: string;
  message?: string;
}

export interface SavedWorkspace {
  id: string;
  name: string;
  dataset: Dataset;
  steps: PipelineStep[];
  quickFilters: QuickFilter[];
  sort: SortState | null;
  activeSection: SectionId;
  columnWidths?: Record<string, number>;
  frozenColumns?: string[];
  createdAt: number;
  updatedAt: number;
  persistent: boolean;
}

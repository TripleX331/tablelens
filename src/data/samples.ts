import type { SourceFormat } from '../types';

/**
 * Resolve a file from `public/` against the configured Vite base, so built-in
 * samples work both at `/` (dev/preview) and under a project sub-path such as
 * `/tablelens/` on GitHub Pages.
 */
export function publicAssetUrl(path: string): string {
  const base = import.meta.env.BASE_URL || '/';
  return base.replace(/\/+$/, '') + '/' + path.replace(/^\/+/, '');
}

export interface SampleFile {
  name: string;
  path: string;
}

export interface SampleDataset {
  id: string;
  eyebrow: string;
  title: string;
  description: string;
  datasetName: string;
  pattern: string;
  format: SourceFormat;
  files: SampleFile[];
  rowCount: number;
  columnCount: number;
  sizeLabel: string;
  tags: string[];
  tone: 'coral' | 'forest' | 'amber' | 'blue' | 'teal';
  /** Enable tolerant CSV import so malformed lines are isolated into rejected_rows.csv. */
  tolerant?: boolean;
  /** Expected number of rejected rows, used only in hints. */
  expectedRejected?: number;
}

export const SAMPLE_DATASETS: SampleDataset[] = [
  {
    id: 'orders',
    eyebrow: 'Dirty-data drill',
    title: 'E-commerce orders · Three quarters',
    description: 'Three quarterly CSVs merged into one table by wildcard. Missing values, duplicates, extreme amounts and 12 misaligned bad rows are all in here — perfect for trying profile → clean → export.',
    datasetName: 'E-commerce orders · 2025 (Q1–Q3)',
    pattern: 'orders_*.csv',
    format: 'csv',
    files: [
      { name: 'orders_2025Q1.csv', path: publicAssetUrl('samples/orders_2025Q1.csv') },
      { name: 'orders_2025Q2.csv', path: publicAssetUrl('samples/orders_2025Q2.csv') },
      { name: 'orders_2025Q3.csv', path: publicAssetUrl('samples/orders_2025Q3.csv') },
    ],
    rowCount: 120000,
    columnCount: 14,
    sizeLabel: '12.3 MB',
    tags: ['3 CSV files', 'Wildcard merge', '12 bad rows', 'Missing / duplicates / outliers'],
    tone: 'coral',
    tolerant: true,
    expectedRejected: 12,
  },
  {
    id: 'parquet',
    eyebrow: 'Columnar at scale',
    title: 'Shipment tracking · Parquet',
    description: '120,000 shipment records with dates, booleans and floats. Try direct Parquet reads and smooth scrolling across a large table.',
    datasetName: 'Shipments · 2025 Q4',
    pattern: 'shipments.parquet',
    format: 'parquet',
    files: [{ name: 'shipments.parquet', path: publicAssetUrl('samples/shipments.parquet') }],
    rowCount: 120000,
    columnCount: 13,
    sizeLabel: '1.3 MB',
    tags: ['Parquet', '120,000 rows', 'Dates / booleans / floats'],
    tone: 'forest',
  },
  {
    id: 'xlsx',
    eyebrow: 'Multi-sheet auto-merge',
    title: 'Regional sales · Multi-sheet workbook',
    description: 'One workbook holds three sheets — East China, North China and South China. TableLens merges them on import and adds a _sheet source column, so no copy-paste is needed.',
    datasetName: 'Regional sales · 2025 workbook',
    pattern: 'regional_sales_2025.xlsx',
    format: 'xlsx',
    files: [{ name: 'regional_sales_2025.xlsx', path: publicAssetUrl('samples/regional_sales_2025.xlsx') }],
    rowCount: 12000,
    columnCount: 12,
    sizeLabel: '0.7 MB',
    tags: ['XLSX', '3 sheets', 'Auto-merge', '_sheet source column'],
    tone: 'amber',
  },
  {
    id: 'events',
    eyebrow: 'JSONL event log',
    title: 'User events · Double 11',
    description: '30,000 JSONL tracking events with timestamps, devices, cities, experiment groups and conversion value — great for line charts and conversion analysis.',
    datasetName: 'User events · Double 11',
    pattern: 'events.jsonl',
    format: 'jsonl',
    files: [{ name: 'events.jsonl', path: publicAssetUrl('samples/events.jsonl') }],
    rowCount: 30000,
    columnCount: 9,
    sizeLabel: '5.6 MB',
    tags: ['JSONL', '30,000 rows', 'Time series', 'Conversion value'],
    tone: 'blue',
  },
  {
    id: 'gbk',
    eyebrow: 'Chinese encoding detection',
    title: 'Customer list · GBK',
    description: 'A genuine GBK-encoded Chinese customer table. No settings needed: TableLens detects the encoding and transcodes it to UTF-8 before analysis.',
    datasetName: 'Customer list · GBK',
    pattern: 'customers_gbk.csv',
    format: 'csv',
    files: [{ name: 'customers_gbk.csv', path: publicAssetUrl('samples/customers_gbk.csv') }],
    rowCount: 3200,
    columnCount: 11,
    sizeLabel: '0.2 MB',
    tags: ['GBK auto-transcode', '3,200 rows', 'Chinese names', 'Membership analysis'],
    tone: 'teal',
  },
];

export const SAMPLE_BY_ID: Record<string, SampleDataset> = Object.fromEntries(SAMPLE_DATASETS.map((s) => [s.id, s]));

export function sampleMime(format: SourceFormat): string {
  switch (format) {
    case 'csv': case 'tsv': return 'text/csv';
    case 'json': case 'jsonl': return 'application/x-ndjson';
    case 'xlsx': return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    case 'parquet': return 'application/vnd.apache.parquet';
  }
}

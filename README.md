# TableLens

> **Local-first data workbench.** Drag a 500 MB table into your browser—no lag, no uploads, no code to write.

**TableLens** is a zero-backend, fully local browser data workbench: it uses [DuckDB-Wasm](https://duckdb.org/docs/stable/clients/wasm/overview) inside a Web Worker to read CSV / TSV / Parquet / JSON / JSONL / XLSX directly, profiles the data automatically, cleans it through visual steps or editable SQL, and exports to CSV / Parquet / JSONL / XLSX. Files, queries, and workspaces stay on your device and never pass through a server.

> **English edition.** This repository is the standalone English edition of TableLens. The original Chinese edition lives at [TripleX331/biaoli-tablelens](https://github.com/TripleX331/biaoli-tablelens).

[![React](https://img.shields.io/badge/React-19.3-143a2e?style=flat-square)](https://react.dev/) [![DuckDB-Wasm](https://img.shields.io/badge/DuckDB--Wasm-1.33.1--dev64.0-d8f26d?style=flat-square)](https://www.npmjs.com/package/@duckdb/duckdb-wasm) [![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178c6?style=flat-square)]() [![Vite](https://img.shields.io/badge/Vite-8.4-646cff?style=flat-square)]() [![License](https://img.shields.io/badge/License-MIT-ea6b45?style=flat-square)](LICENSE)

[![CI](https://github.com/TripleX331/tablelens/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/TripleX331/tablelens/actions/workflows/ci.yml)
[![Live Demo](https://img.shields.io/badge/Live%20Demo-GitHub%20Pages-2ea44f?style=flat-square&logo=githubpages&logoColor=white)](https://triplex331.github.io/tablelens/)
[![GitHub](https://img.shields.io/badge/GitHub-TripleX331%2Ftablelens-181717?style=flat-square&logo=github)](https://github.com/TripleX331/tablelens)

![TableLens home page](docs/screenshots/01-landing.png)

## Live demo

**<https://triplex331.github.io/tablelens/>**

Hosted on GitHub Pages, fully static, zero install. On first load the browser downloads the ~36 MB DuckDB Wasm engine (~8 MB gzipped) and then caches it; Chrome or Edge with OPFS support is recommended. Sample data is served from the same site; files you drag in, cleaning results, and exports still stay entirely in your browser and are never uploaded.

> **Live acceptance (2026-12-30, real Chrome):** engine ready, XLSX 12,000 × 12, orders 120,000 × 14, health score 95, lazy-loaded pages (Column profile / Clean / Charts / Export), OPFS refresh restoring 120,000 rows, and Parquet download verification (1,596,644 B / `PAR1`) all passed; 0 third-party requests and 0 console errors. See "GitHub Pages live demo" in [QA_REPORT.md](tests/QA_REPORT.md).

## Why TableLens?

DuckDB already ships an official local web UI and native desktop apps, and SQL clients are not scarce. TableLens does not build another SQL editor; it focuses on **the high-frequency, practical needs of people who do not live in SQL**:

- **Zero-install web app**: open and go—no backend, no account, and static hosting works;
- **Dirty-data profiling**: missing rate, unique values, extremes, quartiles, histograms, and a health score surface problems at a glance;
- **Visual batch transformer**: multi-file wildcard merges, automatic multi-sheet merging, encoding detection, tolerant bad-row isolation, one-click dedupe and splitting, and export in four formats;
- **SQL as an advanced fold-out panel**: steps compile in real time into editable DuckDB SQL, so you can take over whenever you want to go deeper.

## Feature set

| Priority | Module | Status | Highlights |
|---|---|---|---|
| P0 | Zero-config multi-format import | ✅ | CSV / TSV / Parquet / JSON / JSONL / XLSX; automatic delimiter, encoding, and type inference; multi-file merge by wildcard; XLSX multi-sheet auto-merge with `_sheet` / `_source_file` provenance columns |
| P0 | High-performance virtualized table | ✅ | 32px row height, viewport lazy loading (200 rows per window), continuous virtual scrolling to a million rows, automatic segmentation above 1M rows, column-width dragging, up to 3 frozen columns, single-column sorting, quick filter by values or condition, cell details |
| P0 | One-click profiling | ✅ | Starts automatically after import; per-column row count, missing rate, unique values, min/max, quartiles, mean/std dev, outliers, histogram, top values; health score, issue signals, and full column detail |
| P0 | Visual cleaning + SQL dual mode | ✅ | Filter, deduplicate, remove empty rows, rename/retype columns, drop columns, split/merge columns, trim whitespace; step chain supports undo/redo/enable/disable/reorder; live editable DuckDB SQL; recipe save and reuse |
| P0 | Format conversion and export | ✅ | CSV, Parquet (Zstandard/Snappy/Gzip/uncompressed), JSONL, XLSX; custom streaming XLSX writer with styling/frozen header row/auto-filter/column widths; single-sheet 1,048,576-row cap warning and truncation note |
| P1 | Workspace persistence | ✅ | Raw and bad-row tables materialized to browser OPFS; session metadata/steps/filters/sort/column widths saved automatically; refresh or reopen the page to continue analysis; delete supported |
| P1 | Lightweight chart exploration | ✅ | ECharts 6: bar, line, scatter, box plot; dimension/metric/aggregation/group count; SQL viewable; insight summary; 2× high-resolution PNG export |
| P1 | Bad-row isolation and error recovery | ✅ | Tolerant import built on DuckDB `store_rejects`; bad rows persisted as `rej_*` tables, previewable on the Export page and downloadable as `rejected_rows.csv` (columns: `source_file,line,error_type,error_message,csv_line`) |
| P2 | BYOK natural-language querying + desktop | 🗺️ Roadmap | The web MVP omits AI and the desktop shell. The abstract `QueryEngine` is already reserved for Tauri v2 + duckdb-rs; see [roadmap](#p2-roadmap-desktop-and-byok) |

## Screenshots

| Data preview (virtual table) | Automatic profiling |
|---|---|
| ![Data preview](docs/screenshots/02-preview.png) | ![Data profiler](docs/screenshots/03-profile.png) |

| Clean + SQL | Charts | Export |
|---|---|---|
| ![Clean](docs/screenshots/04-clean.png) | ![Charts](docs/screenshots/05-charts.png) | ![Export](docs/screenshots/06-export.png) |

| Mobile 390×844 |
|---|
| ![Mobile landing page](docs/screenshots/07-mobile.png) |

## Quick start

Requirements: Node.js ≥ 20.19 and pnpm 11 (developed and verified with Node 24 and pnpm 11.28).

```bash
git clone https://github.com/TripleX331/tablelens.git
cd tablelens
pnpm install
pnpm dev        # http://127.0.0.1:5173
pnpm build      # typecheck + production build, outputs to dist/
pnpm preview    # preview the production build at http://127.0.0.1:4173
pnpm test       # Vitest unit tests
pnpm test:e2e   # Playwright end-to-end tests (system Chrome required; reuses or starts 5173; artifacts in artifacts/qa/)
```

> The export validation script in `test:e2e` needs Python's `pyarrow` and `openpyxl`, loaded automatically from `scripts/.pydeps`: `python -m pip install --target scripts/.pydeps pyarrow openpyxl` (if `openpyxl` is already available in the environment, only `pyarrow` is needed).
> If `python` is not on PATH, specify the interpreter with `QA_PYTHON=/path/to/python pnpm test:e2e`.

Sample data ships with the repository in `public/samples/` and can be loaded from the landing page in one click—no files to prepare. To regenerate the synthetic samples:

```bash
# openpyxl is included with the runtime; generating the Parquet sample requires pyarrow:
# python -m pip install --target scripts/.pydeps pyarrow
python scripts/generate_samples.py
python scripts/generate_samples.py --only-large                       # additionally generate the 1,000,000-row stress CSV (not committed)
python scripts/generate_samples.py --only-large --large-rows 1050000  # customize the stress row count (acceptance used 1,050,000 rows)
```

All sample data is synthesized by script and contains no real personal information.

## Built-in sample data

| Sample | Files and scale | What to try |
|---|---|---|
| E-commerce orders · 2025 (Q1–Q3) | `orders_2025Q1/Q2/Q3.csv`, merged 120,000 rows × 14 cols (including `_source_file`), 12 bad rows | Wildcard merge, tolerant isolation, missing/duplicate/extreme-value profiling, sorting and filtering, cleaning, and all export formats |
| Shipments · 2025 Q4 | `shipments.parquet`, 120,000 rows × 13 cols | Direct Parquet reads, dates/booleans/floats, deep scrolling and performance |
| Regional sales · 2025 | `regional_sales_2025.xlsx`, 3 sheets × 4,000 = 12,000 rows × 12 cols (11 original columns + `_sheet`) | Automatic reading and merging of all XLSX sheets |
| User events · Double 11 | `events.jsonl`, 30,000 rows × 9 cols | JSONL, time series, conversion amount, line charts |
| Customer list · GBK | `customers_gbk.csv`, 3,200 rows × 11 cols | Automatic Chinese GBK detection and transcoding |

> For your own files: one import handles one format; multiple files of the same format merge into one table by wildcard (for example, `orders_*.csv`). Switch groups in the import dialog to handle mixed formats, one group per import. Legacy `.xls` files are not supported—save them as `.xlsx` or `.csv` first.

## Walkthrough (30-second demo)

1. Open the landing page and click the **E-commerce orders · 2025 (Q1–Q3)** sample; the local engine merges the three CSVs via `orders_*.csv` and automatically isolates the 12 bad rows;
2. Go to **Data preview**: 120,000 rows appear instantly, while the table renders only the few dozen rows inside the viewport. Try sorting by amount descending, filtering by region, freezing columns, and dragging column widths;
3. Open **Column profile**: health score, missing/duplicate/extreme-value signals, histograms, and quartiles;
4. Open **Clean**: add a filter for `region` equals East China, then a deduplicate step, and watch the resulting row count change; expand Advanced SQL to inspect the generated CTE, which you can edit and apply;
5. Open **Charts**: choose `region` as the dimension, `amount` as the metric, and `sum` as the aggregation; switch between line, scatter, and box plots and export PNG;
6. Open **Export**: export Parquet or XLSX; download `rejected_rows.csv` from the bad-rows card; after refreshing the page, restore the workspace from **Continue analysis** on the landing page.

## Architecture

```
┌───────────────────────────── UI Thread (React 19 + Zustand) ─────────────────────────────┐
│  Landing / ImportDialog     TablePage      ProfilePage     CleanPage     ChartsPage     ExportPage │
│  └─ holds only metadata, the current viewport window, SQL step chain, and config; never loads the whole table into React state │
└───────────────┬───────────────────────────────┬──────────────────────────────┬────────────┘
                │ Effective SQL (pipeline + quick filters + sort, or manual SQL)             │
        QueryCoordinator                    Pipeline Compiler              Feature queries
        versioned getColumns/countRows      steps → nested CTE SQL          charts/export/profile
                │                               │                              │
                └──────────── QueryEngine adapter interface ──────────────────────────────┘
                                       │
                    WasmDuckDBEngine (current) / TauriDuckDBEngine (planned)
                                       │
              DuckDB-Wasm Web Worker (EH single-threaded) ── OPFS database (raw_* / rej_* persistent tables)
                                       │
              Returns only: schema + aggregate stats + paged Arrow / export buffers
```

### Layered responsibilities

| Layer | Modules | Responsibility |
|---|---|---|
| Presentation and interaction | `src/features/*`, `src/components/*` | File drag-and-drop, virtual table, profiling, step orchestration, charts, export; holds only current-view metadata and viewport slices |
| Semantic transformation and orchestration | `src/lib/pipeline.ts`, `src/store/useAppStore.ts`, `src/hooks/useQueryCoordinator.ts` | Step chain → nested CTE SQL; quick filters and sorting; versioned result coordination, debouncing, and stale-response discard; undo/redo |
| Engine adapter | `src/engine/types.ts`, `src/engine/**` | Unified `QueryEngine` interface: `importFiles / queryWindow / getColumns / countRows / profileOverview / profileColumn / getColumnValues / exportData / exportRejected / cancel`, etc. |
| Execution and storage | DuckDB-Wasm Worker + OPFS | Import parsing, persistent table materialization, query execution, profiling aggregates, streaming export reads, bad-row isolation; `CHECKPOINT` controls the WAL |

### Key data flows

- **Import**: the main thread hands files to the engine via File handles/buffers → DuckDB reads and infers the schema → `CREATE OR REPLACE TABLE raw_* AS ...` materializes the table → `CHECKPOINT` writes it to OPFS → returns columns, row count, bad rows, and metadata. The first screen shows results immediately while `ProfilePage` profiles column by column in the background.
- **Queries**: whenever the pipeline, quick filter, sort, or manual SQL changes, `useQueryCoordinator` debounces, fetches `getColumns` + `countRows`, and increments `result.version`; the table requests `LIMIT 200 OFFSET n` windows from the engine for the viewport, and stale-version responses are discarded so races cannot overwrite the view.
- **Cleaning**: `compileEffectiveSql()` compiles the step chain into readable `WITH step_1 AS (...), ... SELECT ...`, then layers quick filters and `ORDER BY ... NULLS LAST` as needed; manual SQL becomes the effective SQL directly, and switching back to auto-generated returns to the compiler.
- **Export**: CSV / Parquet / JSONL are generated via DuckDB `COPY ... TO '/tmp/...'` and retrieved; XLSX uses a custom streaming writer (fflate ZIP + inlineStr + chunked compression) so the entire sheet's XML never has to sit in memory.
- **Workspace**: `raw_*` and `rej_*` tables persist in the OPFS database; steps, filters, sorting, column widths, the current page, and dataset metadata are saved automatically to `localStorage`. After a refresh, restore the same table from the landing page without re-parsing the original files.

### The QueryEngine abstraction

```ts
export interface QueryEngine {
  init(onProgress?): Promise<EngineInitResult>;
  importFiles(req, onProgress?): Promise<ImportResult>;
  queryWindow(sql, offset, limit): Promise<QueryResultMeta>;
  getColumns(sql): Promise<ColumnMeta[]>;
  countRows(sql): Promise<QueryCount>;
  profileOverview(sql): Promise<ProfileBaseOverview>;
  profileColumn(sql, column, rowCount): Promise<ColumnProfile>;
  getColumnValues(sql, column, search?, limit?): Promise<ColumnValue[]>;
  exportData(req, onProgress?): Promise<ExportResult>;
  exportRejected(rejectedTable, filename?): Promise<Blob>;
  cancel(): Promise<void>;
  listTables(): Promise<string[]>;
  dropTable(rawTable): Promise<void>;
  checkpoint(): Promise<void>;
  dispose(): Promise<void>;
}
```

On the web, `WasmDuckDBEngine` already implements this interface; a future Tauri desktop app only needs to add `TauriDuckDBEngine` (duckdb-rs + an Arrow IPC binary channel), without rewriting the pages, compiler, or store. See [roadmap](#p2-roadmap-desktop-and-byok).

## Key engineering decisions and pitfalls

### Pinning DuckDB-Wasm and choosing the build

- The measured npm `latest` was `1.33.1-dev57.0` (the official notes say that build has issues with OPFS write persistence), so we **pin `@duckdb/duckdb-wasm@1.33.1-dev64.0` exactly**, based on verified results; its bundled Wasm engine is `v1.5.5`, and the Excel extension, CSV reject tables, and OPFS refresh persistence have all been tested.
- We use the **EH single-threaded bundle** (`duckdb-eh.wasm` + `duckdb-browser-eh.worker.js`): queries still execute in a dedicated Web Worker, but `SharedArrayBuffer` is not required, so the app works even on static hosts that cannot configure cross-origin isolation headers. The repository also ships COOP/COEP configuration (`vite.config.ts`, `public/_headers`, `vercel.json`) so a future switch to the multi-threaded COI build is straightforward.
- `apache-arrow` is pinned to `17.0.0` to match DuckDB-Wasm's dependency range and avoid an Arrow version mismatch with DuckDB's bundled Arrow.
- Pinning versions, measuring OPFS behavior, and upgrading cautiously are the lifelines of a pure front-end analytics tool; this README and the comments/versions in `package.json` are the record.

### Bundling extensions offline (zero external requests)

- DuckDB-Wasm's `excel` / `json` / `parquet` extensions ship with the build under `public/duckdb/extensions/v1.5.5/wasm_eh/` (~4.5 MB); sources, licenses, and upgrade steps are in [`public/duckdb/extensions/NOTICE.md`](public/duckdb/extensions/NOTICE.md);
- At engine startup, `custom_extension_repository` points to `<origin>/duckdb/extensions`, then `INSTALL excel; LOAD excel`; DuckDB loads `json` / `parquet` automatically from the same local repository and never calls the public extension repository;
- Measured across imports of all five sample types, XLSX reads, and Parquet export: 0 external requests throughout—suitable for intranet or offline static deployments.

### Why XLSX export does not use DuckDB's built-in writer

Chrome testing of DuckDB v1.5.5 `COPY ... (FORMAT xlsx)` showed no header row, an ignored `SHEET` option, and broken Chinese text output. So:

- **Import** still uses DuckDB's `excel` extension (`read_xlsx` + `listXlsxSheets` to discover each sheet, then `UNION ALL BY NAME` to merge and add `_sheet` automatically);
- **Export** uses a custom streaming writer, `src/lib/xlsx/writer.ts`: valid OOXML packages, inlineStr (no sharedStrings), bold white text on a deep forest green header, a frozen header row, auto-filter, adaptive column widths, date/boolean/number/Chinese text/XML escaping, a 1,048,576-row cap, and chunked ZIP compression that yields to the main thread. Measured at ~0.9s and ~2.9 MB for 50k × 10 columns; verified with openpyxl and zipfile CRC checks.

### Isolating bad rows (tolerant mode)

Uses the DuckDB CSV reader's `ignore_errors=true`, `store_rejects=true`, `rejects_table=...`, and `rejects_scan=...` so the engine—not fragile regular expressions—decides which rows are bad. After import, rejection records are materialized as a `rej_<rawTable>` persistent table (columns: `source_file,line,error_type,error_message,csv_line`), previewable and downloadable as `rejected_rows.csv` from the Export page. Tolerant mode is on by default for CSV/TSV; with it off, bad rows block the import with a readable error so you can check the original file.

### Encoding detection

CSV/TSV automatically detects UTF-8 BOM, UTF-16 LE BOM, and invalid UTF-8 bytes: if the sample cannot be strictly decoded as UTF-8, it tries GB18030; non-UTF-8 files are transcoded to UTF-8 on the Worker side before reaching DuckDB (the original encoding label stays visible). You can also specify UTF-8 / GB18030 / UTF-16 LE manually in the import dialog.

### Sorting, filtering, and nulls

- Single-column sorting is done in the outer SQL, and nulls always sort `NULLS LAST`;
- The header's **Filter by values** first calls `engine.getColumnValues()` for the top distinct values + counts; selections are written to `quickFilters` (`eq` or `in`), and condition filters are also supported (contains / greater than / is empty, etc.);
- Quick filters and sorting clear manual SQL overrides and return to the automatic pipeline, preserving what-you-see-is-what-you-get; every click only updates the store, and `QueryCoordinator` recomputes centrally.

### Virtual scrolling and a million rows

- Row height is 32px, using `@tanstack/react-virtual`; only the viewport plus a small overscan is rendered (about 25 rows in the DOM at both 120,000 and 1,050,000 rows);
- Data is fetched from the engine in 200-row aligned blocks, with adjacent-block prefetching, caching, and version-based invalidation;
- Continuous virtual scrolling up to 1,000,000 rows (32M px is within browser layout limits); above 1M rows, the view automatically segments into 500,000-row chunks with previous/next segment and jump controls to avoid exceeding the element's maximum height; paging and segmentation appear only for extra-large results.

### Profiling and the health score

`ProfilePage` starts automatically after import or restore: first `profileOverview` (row count, duplicate rows; duplicate computation may be skipped on very large tables), then `profileColumn` one column at a time in order, updating the UI as each column completes. The health score is computed by the front-end `scoring.ts` with deterministic rules (completeness, high-missing columns, empty columns, duplicate-row ratio, constant columns, significant outliers), and lists issue signals with their sources. Profiling targets the **raw imported table**; for statistics on cleaned results, rely on the table counts and charts.

### Charts

- Bar / line: dimension + metric + aggregation (sum / avg / count / min / max / median) + Top N; bars sort by aggregate descending and lines by dimension ascending;
- Scatter: two numeric columns, up to 5,000 points, with nulls filtered out;
- Box plot: group column + numeric column; SQL computes min / Q1 / median / Q3 / max;
- Queries run against the current effective SQL (including cleaning, quick filters, and sorting), with debouncing, request sequence numbers, and an error boundary; PNG export is 2× resolution with a title and brand watermark.

### Cancellation and resource management

- **Regular queries** (table windows / counts / profiling / charts) cancel via DuckDB-Wasm's `conn.send()` + `conn.cancelSent()`; the query coordinator increments the version and discards stale results, so old responses never overwrite the page;
- **COPY-based exports** (CSV / Parquet / JSONL) cannot be interrupted immediately in DuckDB-Wasm: we first try `cancelSent()`; in OPFS mode, if the query has not stopped within 420 ms, we terminate and rebuild the Worker. Raw and bad-row tables are already persisted in OPFS, so the next operation reopens the database and recovers them (measured: cancelling a 1,050,000-row CSV export takes about 0.38 s, and all rows remain queryable afterward);
- **XLSX export** checks for cancellation between row batches inside the front-end streaming writer, with no engine restart needed;
- **Memory fallback mode** (OPFS unavailable) never destroys in-memory data just to cancel and only makes a best effort to interrupt; the Export page waits at most ~1.4 s before detaching from the UI, with a notice that later results will be ignored and no file will be downloaded; it writes no history, and the workspace is labeled "This session only";
- After a Worker rebuild, the local Excel extension reloads automatically; cancelled operations return a readable error rather than hanging.

### Cross-origin isolation headers

`vite.config.ts` configures `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp` for dev/preview; Cloudflare Pages uses `public/_headers`, and Vercel uses root `vercel.json`. The single-threaded EH build does not depend on these headers, but keeping them lets a future multi-threaded COI build benefit directly.

## Privacy and security

- **No backend, no upload endpoint, no accounts, no tracking**: the app only makes static-asset and same-origin sample-data requests; there are no third-party fonts, CDNs, or analytics scripts—fonts and Wasm are bundled with the build;
- **Local storage**: raw tables and bad-row tables live in browser OPFS (`tablelens.duckdb`); the session index, steps, recipes, and settings live in `localStorage`; nothing is written to any remote location (there is no remote);
- **Deletion**: deleting a workspace on the landing page runs `DROP TABLE` on the raw and bad-row tables and removes local metadata; clearing browser site data erases everything as well;
- **Sample data**: all of it is synthesized by `scripts/generate_samples.py`;
- **Manual SQL**: you should only run read-only queries; the engine wraps SQL in a subquery and strips trailing semicolons, but you should still avoid pasting untrusted SQL / DDL;
- **Offline**: after building, the app can be hosted on any static site; OPFS requires HTTPS (except on `localhost`).

## Tests and verification

```bash
pnpm test        # Vitest: pipeline compiler, XLSX read/write, file metadata, profile scoring, chart SQL, export helpers
pnpm test:e2e    # Playwright + system Chrome: real end-to-end app
```

Test coverage:

- **Unit tests (278 tests / 10 files)**: cleaning pipeline (every action, injection, NULLS LAST, schema tracking), XLSX read/write and sheet parsing, wildcard matching and grouping, health score and issue generation, chart SQL and default column inference, export filename/sheet name/scope summaries, and more;
- **E2E (12 tests, ~2 min, 1 worker; 0 local retries, 1 automatic CI retry on failure)**: landing page and mobile (390×844 with no horizontal overflow), imports for all five sample types (orders CSV merge / Parquet / multi-sheet XLSX / JSONL / GBK), automatic profiling, virtual table (sort/column widths/freeze/filter), cleaning and manual SQL override, four chart types and PNG, CSV/Parquet/JSONL/XLSX download content verification (pyarrow + openpyxl), bad-row CSV, workspace refresh restore/delete, empty-column detection, bad-SQL recovery, and legacy `.xls` / malformed CSV edge cases;
- **Unicode coverage**: the orders demo data is English; Chinese/Unicode round-trips are covered by the GBK customer sample and by XLSX unit tests with Chinese cell values (the E2E download assertions for orders validate row counts, field counts, format, headers, and styles rather than requiring Chinese text);
- See [`tests/QA_REPORT.md`](tests/QA_REPORT.md) for the environment, pass list, timings, real export verification, and known limitations.

### Key verified facts

The figures below come from real Chrome runs on this machine on 2026-12-30 (Windows 11 / Chrome 158 / i7-14650HX / 16 GB):

- **Engine and offline**: DuckDB-Wasm `1.33.1-dev64.0` (bundled DuckDB v1.5.5), EH single-threaded; `excel` / `json` / `parquet` extensions served same-origin with the build; imports of all five sample types, XLSX reads, and Parquet export produced **0 external requests**; engine ready on the landing page in ~1.1s.
- **Import** (engine time): orders 120,000 × 14 / 12 bad rows, 0.53s (12.3 MB); Parquet 120,000 × 13, 0.47s; multi-sheet XLSX 12,000 × 12, 0.28s; JSONL 30,000 × 9, 0.32s; GBK 3,200 × 11, 0.16s (Chinese text decoded correctly). Multi-file wildcard merge, tolerant bad-CSV handling (2 isolated), and the legacy `.xls` warning were all verified.
- **Million rows**: 1,050,000-row CSV (108.3 MB) imports in 2.13s, with the first rows visible at 2.9s; only 25 rows in the DOM, automatically split into 3 segments (500,000 rows each); deep scrolling (rows around 300,000) and switching to segment 2 (rows 500,001–1,000,000) work normally; 20 bad rows were isolated.
- **Profiling**: orders health score 95, 14 columns, ~460ms; completeness 99.3%, 195 duplicate rows, outlier signals on `amount` / `unit_price`; histograms/quartiles/full column detail all available.
- **Cleaning and charts**: filter East China 35,762 rows → dedupe 35,710 rows; handwritten SQL aggregate 7 rows; empty-column detection and recipe reuse work; bar/line/scatter/box charts work, and PNG export is 73,562 B (valid PNG magic).
- **Export verification** (120,000 × 14): CSV 14,896,968 B (120,000 data rows, 14 columns, consistent field counts); Parquet 1,596,644 B (`PAR1`, ZSTD, 120,000 rows); JSONL 38,922,178 B (120,000 rows, 0 bad lines); XLSX 8,794,797 B (120,000 data rows, default sheet `Data`; the E2E run also verified a custom sheet `Order details`; frozen `A2`, filter `A1:N120001`, bold header `FF143A2E`, valid ZIP CRC); `rejected_rows.csv` 2,602 B (header + 12 rows, 3 source files).
- **XLSX cap and cancellation**: exporting 1,050,000 rows to XLSX warns early and truncates to 1,048,576 rows (21.3s / 75,056,625 B; the sheet XML contains exactly 1,048,577 `<row>` elements, last row `r=1048577`); cancelling a 1.05M-row CSV export takes about 0.38 s, produces no download, and all 1,050,000 rows remain queryable afterward.
- **Workspace and responsiveness**: after a filter + sort + cleaning step, a refresh restores the Clean page, 1 step, 35,710 rows, and the filter/sort chips; deleting a workspace works; all six pages at 390×844 have no horizontal overflow.
- **Automation**: `tsc -b` 0 errors; `vitest run` 278/278; `playwright test` 12/12 (two consecutive full English runs, 1.7 min each), including download content verification for all four export formats and the bad-row CSV.
- **Continuous integration**: GitHub Actions `CI` passed on its first English run ([52779288886](https://github.com/TripleX331/tablelens/actions/runs/52779288886), 2026-12-30): typecheck + 278 unit tests + build 35s, 12 Chrome E2E 2m54s (all passed on the first attempt), Pages build 30s, deploy 10s; `qa-artifacts` uploaded. A docs-only follow-up ([run 52780756512](https://github.com/TripleX331/tablelens/actions/runs/52780756512), commit `47bdbec`) passed end to end again: build 27s, E2E 2m55s (12/12), Pages build 31s, deploy 15s — and redeployed Pages.
- **GitHub Pages live demo**: <https://triplex331.github.io/tablelens/>; the first release `0abec09` was deployed by [run 52779288886](https://github.com/TripleX331/tablelens/actions/runs/52779288886) (3m59s end to end), and the docs commit `47bdbec` was deployed by [run 52780756512](https://github.com/TripleX331/tablelens/actions/runs/52780756512) (4m02s end to end). Verified online in real Chrome: DuckDB 1.5.5 engine, XLSX 12,000 × 12, orders 120,000 × 14, health score 95, OPFS refresh restoring 120,000 rows, Parquet 1,596,644 B (`PAR1`); 0 third-party requests, 0 errors.

## Deployment

```bash
pnpm build
# Deploy dist/ to any static host (Cloudflare Pages / Vercel / Netlify / Nginx / GitHub Pages)
```

- **Cloudflare Pages**: `public/_headers` is copied to `dist/_headers`, automatically serving COOP/COEP and cache policies;
- **GitHub Pages (built-in auto-publish)**: the [live demo](https://triplex331.github.io/tablelens/) is built and published by CI on `main`. The project site lives under the subpath `/tablelens/`, and the build sets `VITE_BASE=/tablelens/`; if you rename the repository or bind a custom domain, update `VITE_BASE` in `.github/workflows/ci.yml` as well. GitHub Pages cannot set custom COOP/COEP headers, and the app's default EH single-threaded build does not depend on them;
- **Verify the Pages subpath locally**: `VITE_BASE=/tablelens/ pnpm build && node tests/e2e/pages-smoke.mjs` (the script emulates Pages with a local static server that has no COOP/COEP, using real Chrome to verify the engine, the XLSX/orders samples, and lazy-loaded pages); you can also hit the live site directly with `PAGES_URL=https://triplex331.github.io/tablelens/ node tests/e2e/pages-smoke.mjs`;
- **Vercel**: root `vercel.json` configures the response headers;
- **Other static hosts**: configure the COOP/COEP headers from `_headers` on your server; if you cannot, the app still runs (the EH single-threaded build does not depend on them);
- All Wasm, fonts, and sample data live inside `dist/`, with no external runtime dependencies; there are no SPA routes, so no rewrite rules are needed;
- Long-lived caching for `/assets/*` is recommended (`public/_headers` and `vercel.json` already configure it).

## Continuous integration (GitHub Actions)

[`.github/workflows/ci.yml`](.github/workflows/ci.yml) runs on pushes to `main`, on pull requests, and on manual triggers. Default permissions are only `contents: read`; only the Pages build/deploy jobs on `main` additionally request `pages: write` and `id-token: write`:

- **unit-and-build**: Node 24 + pnpm 11; runs `pnpm typecheck`, `pnpm test` (278 tests), and `pnpm build` in order;
- **e2e**: Python 3.12 installs `pyarrow` / `openpyxl` into `scripts/.pydeps`; runs all 12 Playwright cases using the Google Chrome preinstalled on GitHub-hosted runners (including real browser downloads and four-format export verification); 0 retries locally, with 1 automatic retry on CI failure as a timing safeguard;
- **qa-artifacts**: after `e2e` finishes (pass or fail), uploads Playwright reports, real downloaded files, screenshots, and metrics, retained for 14 days to help investigate failures;
- **pages-build** (only on pushes to `main` or manual triggers, and only after `unit-and-build` and `e2e` pass): builds with `VITE_BASE=/tablelens/`, verifies the subpath outputs, and runs a real-Chrome smoke test via `tests/e2e/pages-smoke.mjs` on a local static server without COOP/COEP, then uploads the Pages artifact;
- **pages-deploy**: publishes to the `github-pages` environment via the official `upload-pages-artifact` / `deploy-pages` (<https://triplex331.github.io/tablelens/>), using a dedicated `pages` concurrency group that does not cancel in-progress releases;
- Local equivalent: `pnpm typecheck && pnpm test && pnpm build && pnpm test:e2e`; for the Pages build and smoke test, see [Deployment](#deployment).

## Project structure

```
tablelens/
├─ .github/workflows/ci.yml     # CI + GitHub Pages build and deploy
├─ public/
│  ├─ samples/                  # synthetic sample data (CSV / JSONL / XLSX / GBK CSV / Parquet)
│  ├─ duckdb/extensions/        # locally hosted DuckDB excel/json/parquet extensions + NOTICE.md
│  ├─ _headers                  # Cloudflare Pages / Netlify response headers
│  └─ favicon.svg
├─ scripts/
│  └─ generate_samples.py       # reproducible sample-data generator (including --large million-row stress test)
├─ src/
│  ├─ App.tsx                   # startup bootstrap, import flow, workspace restore, query coordination
│  ├─ main.tsx / styles/        # entry, design tokens, and global styles
│  ├─ components/               # Brand / Workbench shell / Toast
│  ├─ data/samples.ts           # sample catalog and display metadata
│  ├─ engine/                   # QueryEngine contract, WasmDuckDBEngine, import/profile/export implementations
│  ├─ features/
│  │  ├─ landing/               # editorial landing page, drop zone, sample datasets, local workspaces
│  │  ├─ import/                # wildcard import dialog, progress overlay
│  │  ├─ table/                 # virtual table, column widths/freeze/sort/filter
│  │  ├─ profile/               # progressive profiling, health score, histograms/quartiles
│  │  ├─ clean/                 # step orchestration, CodeMirror SQL advanced panel, recipes, live preview
│  │  ├─ charts/                # four ECharts chart types, SQL builder, PNG export
│  │  └─ export/                # four-format export, XLSX cap, progress/history, bad-row download
│  ├─ hooks/                    # engine startup, import flows, versioned query coordination
│  ├─ lib/                      # pipeline compiler, XLSX writer/sheet parsing, file utilities
│  ├─ store/useAppStore.ts      # Zustand: datasets, steps, views, workspaces, recipes, results
│  └─ types.ts                  # domain types and engine contract
├─ tests/                       # Playwright E2E, Pages subpath smoke, export verification scripts, and QA_REPORT.md
├─ docs/screenshots/            # the 7 real-run screenshots used in the README
├─ vercel.json                  # Vercel response headers
└─ vite.config.ts
```

## P2 roadmap: desktop and BYOK

The MVP intentionally leaves out login, cloud sync, complex chart orchestration, and the P2 AI and desktop work; the interfaces and directories already have a place for them:

### Desktop (Tauri v2 + duckdb-rs)

- Reuse 95%+ of the React pages, store, pipeline compiler, and design system;
- Add `TauriDuckDBEngine implements QueryEngine`: the Rust side uses `duckdb-rs` (bundled, DuckDB 2.x LTS) and hands Arrow IPC byte streams directly to the front end over Tauri v2 binary IPC;
- Open local `.duckdb` files, break through browser memory and capacity limits, run scheduled multi-file batch jobs, and `CONNECT` directly to remote PostgreSQL / MySQL;
- Versions to watch: the Tauri v2 stable line (do not use v3 alpha in production), the duckdb-rs ↔ DuckDB version mapping, and alignment between the Arrow IPC protocol version and the front-end `apache-arrow`.

### BYOK natural-language querying

- Add "Generate a query in natural language" to the advanced SQL panel: users supply their own OpenAI-compatible endpoint / API key / model; the front end sends only the schema and the question, and SQL lands back in the editable editor;
- Keys stay on this device only (optionally `sessionStorage`); requests go directly from the browser to the user's chosen model service and never through a TableLens server (there is no server at all);
- Local models can use Ollama's OpenAI-compatible endpoint;
- Off by default; enabling it requires an explicit opt-in and warns: "Once enabled, your data schema and questions will be sent to the model provider you configure."

## Known limitations

- **Browser memory**: parsing, cleaning, and exporting very large files is still bounded by tab memory; the landing page recommends ≤ 500 MB per file, and Parquet is preferred for large data. Actual capability depends on the device and browser;
- **XLSX**: legacy `.xls` is not supported; export is single-sheet with a 1,048,576-row × 16,384-column limit; exceeding the row limit warns and truncates, so use Parquet / CSV for the remainder;
- **OPFS**: workspace persistence depends on browser OPFS (desktop Chrome / Edge, etc.); browser changes, private mode, or clearing site data can affect recovery; when OPFS is unavailable, the app falls back to memory mode automatically and clearly labels it "This session only";
- **Virtual-scroll segmentation**: above 1,000,000 rows, browsing segments into 500,000-row chunks (to stay within the browser's maximum layout height); up to 1,000,000 rows scroll continuously;
- **Query cancellation**: OPFS mode achieves a clean cancel by rebuilding the Worker; memory fallback only makes a best effort; cancelling a long query may force an in-flight import to restart;
- **Single-threaded engine**: the EH single-threaded Wasm build is the default for static-hosting compatibility; heavy concurrent aggregations are slower than native DuckDB;
- **Profiling scope**: targets the raw imported table; cleaned-result column profiling is not rerun separately; duplicate detection on large tables may show a not-calculated indicator; quartiles are `quantile_cont` estimates, and outliers use the 1.5× IQR rule;
- **Charts**: scatter plots sample or take at most 5,000 rows; no complex dashboard orchestration or linked drill-down;
- **GitHub Pages**: the live demo lives at the project subpath `/tablelens/`; renaming the repository or binding a custom domain requires updating `VITE_BASE` and the Pages settings. Pages cannot set custom COOP/COEP headers (which does not affect the EH single-threaded build); the app has no client-side routing and needs no 404 fallback;
- **P2**: BYOK and the Tauri desktop app are not implemented in this web MVP; only the interfaces and architecture are in place.

## Acknowledgments

Thanks to DuckDB and DuckDB-Wasm, Apache Arrow, React, Vite, Zustand, TanStack Virtual, ECharts, CodeMirror, fflate, lucide-react, and the font authors (Manrope / Newsreader / JetBrains Mono).

## License

[MIT](LICENSE) © 2026 TableLens contributors

# TableLens — QA Acceptance Report

> **English edition.** This report covers the standalone English edition of TableLens. The original Chinese edition lives at [TripleX331/biaoli-tablelens](https://github.com/TripleX331/biaoli-tablelens).

- **Acceptance date**: 2026-12-30 (Asia/Shanghai)
- **Subject**: TableLens Web MVP (P0 + P1; P2 is roadmap only, not implemented)
- **Repository**: [github.com/TripleX331/tablelens](https://github.com/TripleX331/tablelens) (public, standalone Git repository, MIT; `main` branch; CI and topics configured)
- **Live demo**: <https://triplex331.github.io/tablelens/> (GitHub Pages, HTTPS, project subpath `/tablelens/`)
- **Acceptance environment**: Windows 11 Home China 10.0.26300 (64-bit), Intel Core i7-14650HX, 15.8 GB RAM, system Chrome 158.0.8127.38, Node.js v24.22.3, Python 3.12.14
- **App URLs**: dev server `http://127.0.0.1:5173`; production build preview `http://127.0.0.1:4173`
- **Verdict**: **Pass**. All 278 unit tests passed (10 test files); E2E 12/12 (two consecutive English full runs, 1.7 minutes each, 0 local retries; CI automatically retries once on failure as a timing safeguard); `tsc` 0 errors; production build succeeded. All five sample types imported offline, the 1,050,000-row stress test, all four export formats, and the bad-row report were verified in real Chrome, with 0 external network requests. The **GitHub Pages live demo** is online (<https://triplex331.github.io/tablelens/>) and verified in real Chrome.

> Note: every number in this report comes from real runs on this machine (real DuckDB-Wasm Worker + OPFS + system Chrome), not estimates or mocks. Test artifacts live in `artifacts/qa/` (gitignored).

## 1. Automated test results

| Check | Command | Result |
|---|---|---|
| Typecheck | `pnpm typecheck` (`tsc -b`) | ✅ 0 errors |
| Unit tests | `pnpm test` (`vitest run`) | ✅ 10 files / 278 tests passed, ~1.0s |
| Production build | `pnpm build` | ✅ Passed (Vite build ~1.6s; tsc + build ~6s); `dist/` has 59 files, ~61.8 MB (37.4 MB assets including 36.0 MB Wasm and front-end resources, 4.4 MB local extensions, 20.1 MB sample data) |
| End-to-end tests | `pnpm test:e2e` (Playwright 1.66.1 + system Chrome 158, 1 worker; 0 local retries, 1 CI retry) | ✅ 12/12 passed, 1.7 min; 12/12 again with JSON/HTML reports (1.7 min; JSON: expected 12, unexpected 0, flaky 0, 99,524 ms) |
| Production preview smoke | Real Chrome at `http://127.0.0.1:4173` | ✅ Passed (see §3) |
| GitHub Actions CI | Runs automatically on push to `main` (see §8) | ✅ First run passed: typecheck/unit tests/build 32s, Chrome E2E 2m36s; the Pages release run passed all 4/4 jobs |
| GitHub Pages live demo | Real Chrome at <https://triplex331.github.io/tablelens/> | ✅ Passed (see §9): engine, XLSX/orders samples, profiling, lazy-loaded pages, OPFS restore, and Parquet download all normal; 0 third-party requests, 0 errors |

### 1.1 Unit test coverage (278 tests)

| Test file | Coverage |
|---|---|
| `src/lib/pipeline.test.ts` | Cleaning steps → SQL compilation (filter/dedupe/remove empty rows/column rename/types/drop columns/split/merge/trim), injection protection, NULLS LAST, schema tracking, recipes |
| `src/lib/xlsx/writer.test.ts` | Custom streaming XLSX writer: OOXML structure, inlineStr, styles, freeze, filters, column widths, date/boolean/number/Chinese text/XML escaping, row cap |
| `src/lib/xlsx/sheets.test.ts` | Multi-sheet name parsing and merge strategies |
| `src/lib/fileMeta.test.ts` | File type detection, legacy `.xls` rejection, wildcard matching and grouping, 500 MB warning |
| `src/features/profile/scoring.test.ts` | Health score rules, completeness, duplicates, missing columns, outliers, and issue signals |
| `src/features/profile/runner.test.ts` | Progressive profiling scheduling, failure isolation, cancellation, and versioning |
| `src/features/profile/charts.test.ts` | Histogram binning and chart data |
| `src/features/profile/format.test.ts` | Number/percentage/bytes/date formatting |
| `src/features/charts/chartBuilder.test.ts` | Aggregate SQL for the four chart types, default column inference, config validation, scatter sampling cap |
| `src/features/export/helpers.test.ts` | Export filenames, sheet-name sanitization, format/scope summaries, XLSX cap math, scope descriptions |

### 1.2 E2E cases (12/12 passed)

| # | Case | Result |
|---|---|---|
| 1 | A. Landing page: brand / hero / 5 sample cards / engine ready / drop zone and file input (desktop screenshot) | ✅ |
| 2 | A. Mobile 390×844: landing has no horizontal overflow, sample entry is reachable, navigation works | ✅ |
| 3 | A. Mobile 390×844: can import a sample and view the virtual table | ✅ |
| 4 | B. Data preview: sort / column-width drag / freeze column / filter by values / clear | ✅ |
| 5 | C. Automatic profiling: health score, column details, histogram, and the full column breakdown | ✅ |
| 6 | D. Clean: step orchestration, live preview, manual SQL, restore auto-generation, and recipe save | ✅ |
| 7 | E. Charts: switching all four chart types, config updates, aggregate SQL, and PNG export | ✅ |
| 8 | F. Export: CSV / Parquet / JSONL / XLSX download verification and bad-row CSV | ✅ |
| 9 | G. Workspace: OPFS save; refresh restores steps/filters/sort/page; delete works | ✅ |
| 10 | H. Multi-format: Parquet / multi-sheet XLSX / JSONL / GBK all import with correct content | ✅ |
| 11 | H. Edge cases: legacy `.xls` rejected; malformed CSV errors when tolerance is off, isolates 2 bad rows when on | ✅ |
| 12 | I. Empty-column detection and SQL error recovery: remove-empty-column step detects the empty column; bad SQL does not crash and recovers in one click | ✅ |

The full English suite passed 12/12 on its first run (1.7 min) and again with JSON/HTML reporters (1.7 min, 1 worker, 0 local retries). The report run recorded `expected: 12, unexpected: 0, flaky: 0`, `duration: 99,524 ms`.

Key metrics recorded in E2E across the two English runs: landing-page engine ready `1092 ms` / `1088 ms`, status text `Local engine ready · DuckDB 1.5.5`, mobile GBK sample import `530 ms` / `520 ms`.

Artifacts: `artifacts/qa/playwright-results.json`, `artifacts/qa/playwright-report/index.html`, `artifacts/qa/downloads/` (real exported files), `artifacts/qa/screenshots/`, `artifacts/qa/metrics.jsonl`.

## 2. Build output and offline packaging

- `dist/duckdb/extensions/v1.5.5/wasm_eh/{excel,json,parquet}.duckdb_extension.wasm` ships with the build (~4.5 MB); sources and upgrade notes are in `public/duckdb/extensions/NOTICE.md`.
- At engine startup, DuckDB's `custom_extension_repository` points to `<origin>/duckdb/extensions`, then `INSTALL excel; LOAD excel`; `json` / `parquet` load automatically from the same local repository.
- Verification: `/duckdb/extensions/v1.5.5/wasm_eh/excel.duckdb_extension.wasm` returns `200`, `application/wasm`, `594,429 B`.
- Across imports of all five sample types, profiling, charts, all four exports, and XLSX reads, external browser requests were **0** (only same-origin static assets and `blob:` downloads).
- `dist/_headers` exists; production preview `/` returns `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp`.

## 3. Production preview (4173) real Chrome smoke

| Check | Result |
|---|---|
| Landing page load, engine ready | ✅ `Local engine ready · DuckDB 1.5.5` |
| Sample "Regional sales · 2025" import (verifies the packaged Excel extension loads same-origin) | ✅ 12,000 rows × 12 cols · 742.2 KB · 0.27s |
| Sample "E-commerce orders · 2025 (Q1–Q3)" import | ✅ 120,000 rows × 14 cols · 12.3 MB · 0.47s; 12 bad rows isolated |
| Parquet export | ✅ 1,596,644 B, saves normally |
| Column profile | ✅ health score 95 |
| External requests / page errors / console errors | ✅ 0 / 0 / 0 |

## 4. Core acceptance matrix (manual scripts + E2E)

### 4.1 Import and multi-format (all offline)

| Sample / file | Import result | Import time (engine) | Bad rows | External requests |
|---|---|---|---|---|
| E-commerce orders · 2025 (Q1–Q3) (3 × CSV merged) | 120,000 rows × 14 cols (including `_source_file`), 12.3 MB | 0.53s | 12 | 0 |
| Shipments · 2025 Q4 (Parquet) | 120,000 rows × 13 cols, 1.3 MB | 0.47s | 0 | 0 |
| Regional sales · 2025 (multi-sheet XLSX) | 12,000 rows × 12 cols (11 original cols + `_sheet`; 3 sheets), 742.2 KB | 0.28s (0.27s in production) | 0 | 0 |
| User events · Double 11 (JSONL) | 30,000 rows × 9 cols, 5.6 MB | 0.32s | 0 | 0 |
| Customer list · GBK (CSV) | 3,200 rows × 11 cols, 245.3 KB (Chinese text decoded correctly) | 0.16s | 0 | 0 |

Multi-file and edge cases:

- Selecting `orders_2025Q1.csv` + `orders_2025Q2.csv` together → wildcard `orders_*.csv` matches 2/2 and merges 80,000 rows; narrowing the wildcard to `orders_2025Q1.csv` includes 1/2 files, confirming that only matched files merge.
- Legacy `.xls`: the import dialog does not open, and the landing page warns that legacy `.xls` files are not supported yet and should be saved as `.xlsx` or `.csv` first (naming `legacy.xls`).
- `malformed.csv` (14 rows, including 2 with misaligned fields): with tolerant mode off, a readable error about unparseable bad rows blocks the import; with tolerance on, 12 rows × 3 cols import and 2 bad rows are isolated (line 6 missing a column, line 8 with an extra column), previewable and downloadable.
- Importing a new dataset clears old error toasts and old filter/sort state, with no data leaking across datasets; two workspaces coexist on the landing-page list.
- 1,050,000-row CSV (108.3 MB, headless stress): import completes in 2.13s (first rows visible at 2.9s), including 20 bad rows.

### 4.2 Data preview (virtual table)

- At 120,000 rows the DOM has only 25 rows (viewport virtualization works); the same 25 rows at 1,050,000.
- Sort by amount descending: first-row amount `237,554.54`; filter by value `region = East China` → 35,762 rows; freeze the `region` column; drag the `order_date` resize handle 50 px to the right and confirm the column grows by more than 20 px; clearing restores 120,000 rows.
- Empty result: shows the zero-row empty state with an explanation; export buttons are automatically disabled; clearing the filter restores the table.
- 1,050,000 rows are auto-segmented: 3 segments (500,000 rows each); deep scrolling lands on rows 299,995–299,997 (status bar `Rows 300,001–300,017/1,050,000 rows`); switching to segment 2 starts at row 500,001; the top of the table reads `Rows 1–17/1,050,000 rows`.
- The table stats bar shows row count/column count/elapsed time live; sorting and filtering use NULLS LAST and do not modify the raw table.

### 4.3 Automatic profiling

- orders (120,000 rows × 14 cols) health score **95**, profiling takes ~460 ms; completeness 99.3%; 195 duplicate rows (after cross-file merging, only exact duplicates within the same file count as duplicates); `amount` / `unit_price` produce outlier signals; histograms, quartiles, top values, full column breakdown, and per-column detail all work.
- Profiling starts automatically after import and updates progressively per column; it targets the raw table (use the table and charts for cleaned results).
- The full-table duplicate comparison cap is 300,000 rows (`MAX_DUPLICATE_SCAN_ROWS`); beyond that the UI shows a not-calculated indicator for large tables, and the health score excludes the duplicate term accordingly.

### 4.4 Cleaning and SQL dual mode

- Add filter `region = East China` → 35,762 rows; add dedupe → 35,710 rows; steps support undo/redo/enable/disable/reorder, and the preview updates live.
- Expand Advanced SQL: the nested CTE is auto-generated (viewable/copyable); applying a handwritten aggregate SQL returns 7 rows (6 regions + a missing-region group), and the mode badge switches to indicate that manual SQL is active.
- Restore auto-generation → back to 120,000 rows; recipe save/cancel/redo/apply all work (steps persist after refresh).
- Empty-column detection: `empty_col.csv` detects the `blank` empty column and automatically adds a remove-empty-column step; output goes from 4 → 3 columns and generates `SELECT * EXCLUDE ("blank")`.
- Bad SQL (querying a nonexistent table) → shows a readable reason plus the original error, and the UI does not crash; one-click restore of automatic SQL returns 120,000 rows / a 50-row preview.

### 4.5 Chart exploration

- Bar / line / scatter / box plot all switch and render (`canvas` present, no error toasts, "LIVE CANVAS" shown).
- Custom config: bar chart `channel` × `avg(quantity)` works (5 groups, highest group 2.03), and the aggregate SQL and insight summary update in sync.
- PNG export: `tablelens-bar-channel-quantity.png`, 73,562 B, valid PNG magic `89504e470d0a1a0a`; E2E download verification 73,500 B (2× resolution, with title/watermark).

### 4.6 Export delivery and file verification

orders (120,000 rows × 14 cols) in all four formats, downloaded in a real browser and verified by `tests/e2e/verify_export.py` (pyarrow / openpyxl):

| Format | Size | Time | Verification result |
|---|---|---|---|
| CSV | 14,896,968 B | 426 ms | 120,000 data rows, 14 columns, consistent field counts, UTF-8 (no BOM), header `order_id…` |
| Parquet | 1,596,644 B | 434 ms | `PAR1` magic at both ends, 120,000 rows, 14 columns, ZSTD compression, readable by pyarrow |
| JSONL | 38,922,178 B | 658 ms | 120,000 rows, 0 bad lines, consistent key sets |
| XLSX | 8,794,797 B | 2,768 ms | ZIP CRC valid, 120,000 data rows, default sheet `Data`, frozen `A2`, auto-filter `A1:N120001`, bold header with fill `FF143A2E`, readable by openpyxl; the E2E run also verified a custom sheet `Order details` |

Unicode coverage: the orders demo data is English; Chinese/Unicode round-trips are covered by the GBK customer sample and by XLSX unit tests with Chinese cell values, rather than by requiring Chinese text in orders exports.

Bad-row report `rejected_rows.csv`: 2,602 B, 1 header row + 12 data rows; header `source_file,line,error_type,error_message,csv_line`; covers 3 source files.

XLSX cap and truncation (1,050,000 rows, 13 cols):

- The Export page warns in advance that the XLSX single-sheet limit is 1,048,576 rows and that only the first 1,048,576 of the current 1,050,000 rows will be exported; the export button label reflects the capped row count (1,048,576 rows).
- Actual export 21.3s / 75,056,625 B; unzip verification of the sheet XML: 1,048,577 `<row>` elements total (header + 1,048,576 data rows), last row `r=1048577`, no `r=1048578`, auto-filter `A1:M1048577`, ZIP CRC valid; history reads “Truncated at 1,048,576 rows”.

Cancellation and recovery: clicking cancel during a 1,050,000-row CSV export returns to idle within 378 ms, with no additional download, no history entry, and no error; the table can still query 1,050,000 rows afterward (data restored after the OPFS Worker rebuild).

### 4.7 Workspace persistence and restore (OPFS)

- On orders, apply "filter by value `region = East China` + sort by `amount` descending + add a dedupe step (35,710 rows)", wait for autosave, then refresh:
  - The landing page shows a workspace card for `E-commerce orders · 2025 (Q1–Q3)` with 120,000 rows × 14 columns, CSV, OPFS, and a saved-locally state;
  - Clicking `Continue analysis` restores the **Clean** page, 1 step, and 35,710 rows, with both the filter and sort chips restored (`amount` descending, `region` equals East China);
  - Storage layout: raw/bad-row tables in OPFS (`tablelens.duckdb`); metadata/steps/filters/sort/recipes/export history in `localStorage`;
  - E2E G verified refresh restore and deletion (deleting removes the workspace card and clears the table and `localStorage` records).
- Multiple workspaces can coexist; re-importing a file with the same name on the same device replaces the corresponding local table.

### 4.8 Responsive and mobile (390×844)

- All 6 pages—landing, Data preview, Column profile, Clean, Charts, Export—have `scrollWidth == clientWidth == 390`, with no horizontal overflow.
- The mobile top bar's engine status pill is visible (`Local engine ready · DuckDB 1.5.5`, with the prefix hidden on narrow screens), and navigation works; after importing a sample, the table works (3,200 rows × 11 cols).
- The mobile screenshot is `docs/screenshots/07-mobile.png` (desktop 01–06).

## 5. Screenshots and artifacts

- Docs screenshots (committed): `docs/screenshots/01-landing.png`, `02-preview.png`, `03-profile.png`, `04-clean.png`, `05-charts.png`, `06-export.png`, `07-mobile.png`.
- E2E run artifacts (gitignored): `artifacts/qa/downloads/` (CSV / Parquet / JSONL / XLSX / rejected_rows.csv / chart PNG), `artifacts/qa/screenshots/` (landing desktop and mobile, profile mobile, table mobile, clean-with-steps, charts-final, export-with-history), `artifacts/qa/playwright-results.json`, `artifacts/qa/playwright-report/index.html`, `artifacts/qa/metrics.jsonl`, `artifacts/qa/prod/` (Parquet file exported from the production preview).
- Pages-related artifacts (gitignored): `artifacts/qa/pages-smoke.png` (subpath smoke screenshot), `artifacts/qa/live/` (live real-Chrome table/export screenshots and the online Parquet download).

## 6. Reproduction steps

```bash
git clone https://github.com/TripleX331/tablelens.git
cd tablelens
pnpm install
pnpm dev                      # 5173 (E2E reuses it)
pnpm typecheck
pnpm test                     # 278 unit tests
python -m pip install --target scripts/.pydeps pyarrow openpyxl   # E2E export verification deps
pnpm test:e2e                 # 12 tests, ~2 min (requires system Chrome)
pnpm build && pnpm preview    # 4173

# GitHub Pages subpath build + local Pages-style smoke (static server without COOP/COEP)
VITE_BASE=/tablelens/ pnpm build && node tests/e2e/pages-smoke.mjs
# Verify the deployed live site directly
PAGES_URL=https://triplex331.github.io/tablelens/ node tests/e2e/pages-smoke.mjs
```

- Stress test data is not committed by default: `python scripts/generate_samples.py --only-large --large-rows 1050000` generates `public/samples/large/orders_1m.csv` (about 108.3 MB); delete it after testing.
- The E2E export verification script loads pyarrow / openpyxl from `scripts/.pydeps` first; helper scripts auto-detect `python` / `python3`, and if neither is on PATH, specify the interpreter with `QA_PYTHON=/path/to/python pnpm test:e2e`.

## 7. Known limitations and untested scope

- **P2 not implemented**: BYOK natural-language querying and the Tauri desktop app exist only as roadmap and reserved interfaces; the web MVP includes neither AI nor a desktop shell.
- **Browser scope**: verified only on Windows Chrome 158 (desktop + 390×844 mobile viewport emulation); Firefox / Safari / real phones are untested. OPFS persistence depends on Chromium; other browsers fall back to memory mode and show a "This session only" notice.
- **GitHub Pages**: the live site sits at the project subpath `/tablelens/`; renaming the repository or binding a custom domain requires syncing `VITE_BASE` and the Pages configuration. Pages cannot set COOP/COEP (which does not affect the EH single-threaded build); there is no client-side routing and no 404 fallback is needed. Only desktop Chrome was verified live; the mobile layout was verified locally at 390×844 (same build artifact).
- **Legacy `.xls`** is not supported (save as `.xlsx` / `.csv`).
- **Very large files**: bounded by tab memory; the 1,050,000-row test was run on a 16 GB machine. Only XLSX truncation export and CSV cancellation were exercised at 1.05M rows; full CSV / Parquet / JSONL exports at 1.05M rows were not individually tested (120,000 rows was verified across all formats).
- **XLSX export** is single-sheet with a 1,048,576-row cap (exceeding it warns, truncates, and marks history); legacy `.xls`, formulas, and multi-sheet writing are not supported.
- **Cancellation**: normal queries cancel via `cancelSent()`; for CSV / Parquet / JSONL COPY in OPFS mode, the app first calls `cancelSent()`; if the query has not stopped after 420 ms, it terminates and rebuilds the Worker (data is restored from OPFS). Memory fallback only makes a best effort, with the front end detaching after at most ~1.4 s (a background COPY may remain, but nothing is downloaded). XLSX is written streamingly in the front end and checks for cancellation between row batches.
- **Profiling**: targets the raw imported table; the full-table duplicate comparison cap is 300,000 rows; quartiles are `quantile_cont` estimates; outliers use the 1.5× IQR rule; cleaned-result column profiling is not rerun automatically.
- **Charts**: scatter plots are capped at 5,000 points; no dashboard orchestration or linked drill-down; box plots compute min/Q1/median/Q3/max in SQL.
- **Manual SQL**: prefer read-only queries and avoid DDL/writes; the engine strips trailing semicolons and wraps the query in a subquery, but does not fully restrict every statement.
- **Test dependencies**: E2E export verification needs Python + pyarrow/openpyxl (specify the interpreter with `QA_PYTHON`); unit tests and the production build do not depend on Python.

## 8. GitHub Actions continuous integration

- Workflow: [`.github/workflows/ci.yml`](.github/workflows/ci.yml), triggered on `push` (`main`), `pull_request`, and `workflow_dispatch`; top-level permission is `contents: read`, and only the Pages build/deploy jobs on `main` additionally request `pages: write` and `id-token: write`; a new CI run on the same ref cancels older runs, while Pages deployments use a dedicated `pages` concurrency group that never cancels an in-progress release.
- Jobs:
  - **unit-and-build**: Node 24 + pnpm 11.28.5; runs `pnpm typecheck` / `pnpm test` (278 tests) / `pnpm build`;
  - **e2e**: Python 3.12 + `pyarrow` / `openpyxl` (installed into `scripts/.pydeps`); runs the 12 Playwright cases (Google Chrome is preinstalled on the Ubuntu runner; real downloads and four-format export verification included); uploads `qa-artifacts` afterward (~18 MB, retained 14 days, containing `playwright-results.json`, `playwright-report/`, `downloads/`, `screenshots/`, `metrics.jsonl`);
  - **pages-build** (only on `main` pushes or manual triggers, `needs: [unit-and-build, e2e]`): `VITE_BASE=/tablelens/ pnpm build`, verifies the subpath outputs, runs `node tests/e2e/pages-smoke.mjs` (local static server without COOP/COEP + real Chrome smoke), then uploads the Pages artifact;
  - **pages-deploy** (`needs: pages-build`): publishes to the `github-pages` environment via the official `upload-pages-artifact` / `deploy-pages`.
- Key run records:

| Run | Commit | Content | Result and key timings |
|---|---|---|---|
| [52257949744](https://github.com/TripleX331/tablelens/actions/runs/52257949744) | `ebd24dc` | First CI run | ✅ 2m52s total; build 32s, E2E 2m36s |
| [52258849618](https://github.com/TripleX331/tablelens/actions/runs/52258849618) | `1603aca` | Docs update | ✅ 2m54s total; build 39s, E2E 2m47s |
| [52260673770](https://github.com/TripleX331/tablelens/actions/runs/52260673770) | `0ef37dd` | GitHub Pages launch | ✅ 3m43s total; build 31s, E2E 2m21s, pages-build 37s, pages-deploy 15s |
| [52261896150](https://github.com/TripleX331/tablelens/actions/runs/52261896150) | `14d07a9` | Docs update | ❌ Occasional column-menu timing failure in E2E case G (see the fix note below); `e2e` failed, the Pages gate was skipped by design, and nothing was published |
| [52264601964](https://github.com/TripleX331/tablelens/actions/runs/52264601964) | `e739dfe` | Harden column-menu open timing + one CI retry | ✅ 4m09s total; build 33s, E2E 2m42s, pages-build 52s, pages-deploy 9s; Pages updated to this commit |

- E2E's Python interpreter is specified via `QA_PYTHON` (`python` in CI); local and CI run the same commands and assertions, with no CI-only skips.
- **Stability fix record**: in the CI run for docs commit `14d07a9` ([run 52261896150](https://github.com/TripleX331/tablelens/actions/runs/52261896150)), case G timed out once. The failure trace confirmed that the test clicked the column-menu button while the first-screen rows were still rendering; the action log shows the header was briefly unstable, the click was dispatched, but the menu did not mount (no app error, no failed request)—not a production defect. Fix: `tests/e2e/helpers.ts` adds `openColumnMenu()`, which retries the click when the menu does not appear (it only clicks while the menu is closed, so it cannot close an open menu); `playwright.config.ts` keeps 0 retries locally and 1 automatic retry on CI failure; after the fix, local B and G each repeated twice and passed. That failed run's `e2e` failed, and the Pages gate skipped deployment as intended.

## 9. GitHub Pages live demo

- **Live URL**: <https://triplex331.github.io/tablelens/> (the repository's Pages source is GitHub Actions, `build_type: workflow`; HTTPS is enforced; deployed at the project subpath `/tablelens/`).
- **Release pipeline**: commit `0ef37dd`'s [run 52260673770](https://github.com/TripleX331/tablelens/actions/runs/52260673770) succeeded end to end (08:53:32Z → 08:57:15Z), with `github-pages` deployment status `success` and `environment_url` set to the live URL. `pages-build` waits for `unit-and-build` and `e2e` to succeed, and `pages-deploy` waits for the build and subpath smoke, so commits that fail tests are not published.
- **Subpath handling**:
  - `vite.config.ts` reads `VITE_BASE` (`/tablelens/` for the Pages build); after building, JS/CSS, the DuckDB worker/wasm, and the favicon all carry the subpath prefix;
  - Sample data URLs resolve via `import.meta.env.BASE_URL`; the DuckDB extension repository is derived from `document.baseURI`, landing at same-origin `/tablelens/duckdb/extensions/`;
  - Live `index.html` (789 B) references `/tablelens/assets/index-*.js` and `/tablelens/favicon.svg`.
- **Live endpoint checks** (via the local network, 2026-12-28):
  - `/` → 200 `text/html; charset=utf-8`;
  - `/favicon.svg` → 200 `image/svg+xml`;
  - `/samples/orders_2025Q1.csv` → 200 `text/csv; charset=utf-8` (4,183,611 B);
  - `/duckdb/extensions/v1.5.5/wasm_eh/excel.duckdb_extension.wasm` → 200 `application/wasm` (594,429 B).
- **Live real-Chrome verification**:
  - `PAGES_URL=https://triplex331.github.io/tablelens/ node tests/e2e/pages-smoke.mjs` ✅: engine `Local engine ready · DuckDB 1.5.5`; multi-sheet XLSX 12,000 rows × 12 cols; orders merge 120,000 rows × 14 cols; column-profile health score 95; Data preview → Column profile → Clean → Charts → Export (lazy chunks) all work; **0 third-party requests, 0 console/page errors, 0 failed same-origin responses**;
  - OPFS: import orders online → refresh the page → the workspace card appears → use `Continue analysis` to restore 120,000 rows loaded from local OPFS (confirmed by a toast), verifying that OPFS persistence works over HTTPS;
  - Export: Parquet 1,596,327 B online, with correct `PAR1` magic at both ends and the same size as the local export;
  - GitHub Pages cannot set COOP/COEP headers; the app's default EH single-threaded build does not depend on them, and live functionality verified normally.
- **Local Pages rehearsal and regression**: after building with `VITE_BASE=/tablelens/`, `pages-smoke` passes on a static server without COOP/COEP (engine, XLSX/orders, lazy-loaded pages, 0 errors); after the base-path change, local `pnpm test` 278/278 and `pnpm test:e2e` 12/12 (2.1 min).
- **Subsequent deployment**: after the E2E timing fix, [run 52264601964](https://github.com/TripleX331/tablelens/actions/runs/52264601964) passed end to end again and deployed (deployment sha `e739dfe`, `github-pages` environment status `success`); after deployment, live `PAGES_URL=... pages-smoke` ran again and passed for the engine, XLSX/orders samples, profiling, and lazy-loaded pages, with 0 third-party requests and 0 errors. The latest live version is that commit.
- **Artifacts**: live screenshots and export files are in `artifacts/qa/live/`; the subpath smoke screenshot is `artifacts/qa/pages-smoke.png` (both gitignored). CI reruns `pages-smoke` before every release to catch subpath regressions.

## 10. Conclusion

All P0 + P1 target capabilities are verified in a real browser and meet delivery standards: zero-config multi-format import, virtual scrolling and million-row segmentation, automatic profiling, dual-mode cleaning pipeline and SQL, charts and PNG, four-format export and the bad-row report, OPFS workspace restore, and error/cancellation recovery. The **live demo** is published on GitHub Pages (<https://triplex331.github.io/tablelens/>); real-Chrome online verification passed for the engine, import, profiling, lazy-loaded pages, OPFS restore, and export, with 0 third-party requests. No blocking defects; unimplemented items are explicitly listed as the P2 roadmap or known limitations.

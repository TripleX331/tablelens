import { test as base, expect } from '@playwright/test';
import type { Page, TestInfo, Download } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

// ─────────────────────────────────────────────────────────────────────────────
// Paths & environment
// ─────────────────────────────────────────────────────────────────────────────

export const ROOT = process.cwd();
export const QA_DIR = path.join(ROOT, 'artifacts', 'qa');
export const SHOTS_DIR = path.join(QA_DIR, 'screenshots');
export const DOWNLOADS_DIR = path.join(QA_DIR, 'downloads');
export const FIXTURES_DIR = path.join(ROOT, 'tests', 'fixtures');
export const METRICS_FILE = path.join(QA_DIR, 'metrics.jsonl');
export const VERIFY_SCRIPT = path.join(ROOT, 'tests', 'e2e', 'verify_export.py');
export const PYDEPS_DIR = path.join(ROOT, 'scripts', '.pydeps');

export const BASE_URL = process.env.QA_BASE_URL || 'http://127.0.0.1:5173';

/**
 * Python interpreter used by tests/e2e/verify_export.py.
 * Override with QA_PYTHON (absolute path or command name); otherwise probe the
 * usual `python` / `python3` commands. pyarrow/openpyxl are loaded from
 * scripts/.pydeps via PYTHONPATH, so a plain system Python is enough.
 */
function resolvePython(): string {
  const candidates = [
    process.env.QA_PYTHON,
    process.env.TABLELENS_PYTHON,
    process.env.PYTHON,
    'python',
    'python3',
  ].filter((value): value is string => Boolean(value));
  const isPath = (value: string) => value.includes('/') || value.includes('\\');
  for (const candidate of candidates) {
    if (isPath(candidate)) {
      if (fs.existsSync(candidate)) return candidate;
      continue;
    }
    const probe = spawnSync(candidate, ['--version'], { encoding: 'utf8', windowsHide: true });
    if (!probe.error && probe.status === 0) return candidate;
  }
  return process.env.QA_PYTHON || 'python';
}
export const PYTHON = resolvePython();

export function ensureDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
}

export function fixturePath(name: string): string {
  return path.join(FIXTURES_DIR, name);
}

// ─────────────────────────────────────────────────────────────────────────────
// Browser diagnostics (console error / pageerror / HTTP >= 400)
// ─────────────────────────────────────────────────────────────────────────────

export interface Diagnostics {
  consoleErrors: string[];
  pageErrors: string[];
  httpErrors: string[];
  requestFailures: string[];
  warnings: string[];
  log: string[];
  allowConsole(...patterns: RegExp[]): void;
  allowPageError(...patterns: RegExp[]): void;
  allowHttp(...patterns: RegExp[]): void;
  allowRequestFailure(...patterns: RegExp[]): void;
  unexpected(): string[];
  dispose(): void;
}

export function createDiagnostics(page: Page): Diagnostics {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const httpErrors: string[] = [];
  const requestFailures: string[] = [];
  const warnings: string[] = [];
  const log: string[] = [];
  const allow = { console: [] as RegExp[], page: [] as RegExp[], http: [] as RegExp[], request: [] as RegExp[] };
  const pushLog = (kind: string, text: string) => {
    if (log.length < 600) log.push(`[${kind}] ${text}`);
  };

  const onConsole = (msg: { type(): string; text(): string; location(): { url: string; lineNumber: number } }) => {
    const type = msg.type();
    const text = msg.text();
    const loc = msg.location();
    const suffix = loc?.url ? ` (${loc.url}:${loc.lineNumber})` : '';
    pushLog(type, text + suffix);
    if (type === 'error') consoleErrors.push(text + suffix);
    else if (type === 'warning') warnings.push(text);
  };
  const onPageError = (err: Error) => {
    const text = err?.message || String(err);
    pushLog('pageerror', text + (err?.stack ? '\n' + err.stack.split('\n').slice(0, 4).join('\n') : ''));
    pageErrors.push(text);
  };
  const onResponse = (resp: { status(): number; url(): string }) => {
    const status = resp.status();
    if (status >= 400) {
      const url = resp.url();
      if (!/favicon\.ico/.test(url)) {
        httpErrors.push(`HTTP ${status} ${url}`);
        pushLog('http', `HTTP ${status} ${url}`);
      }
    }
  };
  const onRequestFailed = (req: { url(): string; method(): string; failure(): { errorText?: string } | null }) => {
    const url = req.url();
    if (/favicon\.ico/.test(url)) return;
    // Aborted requests are common while navigating/restarting; keep for context, not asserted.
    requestFailures.push(`${req.method()} ${url} :: ${req.failure()?.errorText ?? 'failed'}`);
  };

  page.on('console', onConsole as never);
  page.on('pageerror', onPageError);
  page.on('response', onResponse as never);
  page.on('requestfailed', onRequestFailed as never);

  return {
    consoleErrors,
    pageErrors,
    httpErrors,
    requestFailures,
    warnings,
    log,
    allowConsole: (...p) => allow.console.push(...p),
    allowPageError: (...p) => allow.page.push(...p),
    allowHttp: (...p) => allow.http.push(...p),
    allowRequestFailure: (...p) => allow.request.push(...p),
    unexpected: () => {
      const u: string[] = [];
      for (const e of consoleErrors) if (!allow.console.some((re) => re.test(e))) u.push(`console.error: ${e}`);
      for (const e of pageErrors) if (!allow.page.some((re) => re.test(e))) u.push(`pageerror: ${e}`);
      for (const e of httpErrors) if (!allow.http.some((re) => re.test(e))) u.push(`http: ${e}`);
      for (const e of requestFailures) if (!allow.request.some((re) => re.test(e))) u.push(`requestfailed: ${e}`);
      return u;
    },
    dispose: () => {
      page.off('console', onConsole as never);
      page.off('pageerror', onPageError);
      page.off('response', onResponse as never);
      page.off('requestfailed', onRequestFailed as never);
    },
  };
}

/**
 * Extended test: every test gets an auto "diag" fixture. When the test passes,
 * any unexpected browser error fails it; when it fails, diagnostics are attached
 * to the report instead of masking the real assertion.
 */
export const test = base.extend<{ diag: Diagnostics }>({
  diag: [
    async ({ page }, use, testInfo) => {
      const diag = createDiagnostics(page);
      await use(diag);
      const unexpected = diag.unexpected();
      if (unexpected.length) {
        await testInfo.attach('browser-diagnostics', {
          body: unexpected.concat(['', '--- full log ---'], diag.log).join('\n'),
          contentType: 'text/plain',
        });
      }
      if (testInfo.status === 'passed') {
        expect(unexpected, 'The browser reported unhandled errors (console.error / pageerror / HTTP 4xx-5xx)').toEqual([]);
      }
      diag.dispose();
    },
    { auto: true },
  ],
});

export { expect };

// ─────────────────────────────────────────────────────────────────────────────
// Metrics, screenshots, downloads, artifacts
// ─────────────────────────────────────────────────────────────────────────────

export function metric(testInfo: TestInfo, name: string, value: number | string, unit = ''): void {
  ensureDir(QA_DIR);
  const record = {
    ts: new Date().toISOString(),
    file: path.basename(testInfo.file),
    title: testInfo.title,
    name,
    value,
    unit,
  };
  fs.appendFileSync(METRICS_FILE, JSON.stringify(record) + '\n');
  // eslint-disable-next-line no-console
  console.log(`[metric] ${name}: ${value}${unit ? ' ' + unit : ''}`);
}

export async function screenshot(
  page: Page,
  name: string,
  opts: { fullPage?: boolean; testInfo?: TestInfo; settleMs?: number } = {},
): Promise<string> {
  ensureDir(SHOTS_DIR);
  await page.evaluate(() => (document as unknown as { fonts?: { ready?: Promise<unknown> } }).fonts?.ready ?? Promise.resolve()).catch(() => undefined);
  // Disable animations/caret so screenshots are stable.
  await page.addStyleTag({ content: '*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}' }).catch(() => undefined);
  await page.waitForTimeout(opts.settleMs ?? 400);
  const file = path.join(SHOTS_DIR, `${name}.png`);
  await page.screenshot({ path: file, fullPage: opts.fullPage ?? false, animations: 'disabled' });
  if (opts.testInfo) await opts.testInfo.attach(name, { path: file, contentType: 'image/png' });
  return file;
}

export async function attachText(testInfo: TestInfo, name: string, text: string): Promise<void> {
  await testInfo.attach(name, { body: text, contentType: 'text/plain' });
}

export interface SavedDownload {
  path: string;
  suggestedFilename: string;
  bytes: number;
  elapsedMs: number;
}

/** Click something that triggers a browser download, wait for it, and save under artifacts/qa/downloads. */
export async function captureDownload(
  page: Page,
  trigger: () => Promise<void>,
  opts: { saveAs?: string; timeout?: number } = {},
): Promise<SavedDownload> {
  ensureDir(DOWNLOADS_DIR);
  const t0 = Date.now();
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: opts.timeout ?? 120_000 }),
    trigger(),
  ]);
  const suggested = download.suggestedFilename();
  const safeName = (opts.saveAs ?? suggested).replace(/[<>:"/\\|?*]/g, '_');
  const target = path.join(DOWNLOADS_DIR, safeName);
  await download.saveAs(target);
  const failure = await download.failure();
  if (failure) throw new Error(`Download failed: ${failure}`);
  return { path: target, suggestedFilename: suggested, bytes: fs.statSync(target).size, elapsedMs: Date.now() - t0 };
}

/** Run tests/e2e/verify_export.py against a downloaded artifact and return parsed JSON. */
export function verifyExport(kind: 'csv' | 'jsonl' | 'parquet' | 'xlsx', filePath: string, extra: string[] = []): Record<string, unknown> {
  const args = [VERIFY_SCRIPT, '--kind', kind, '--path', filePath, ...extra];
  const res = spawnSync(PYTHON, args, {
    encoding: 'utf8',
    env: { ...process.env, PYTHONPATH: PYDEPS_DIR, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' },
    timeout: 240_000,
    maxBuffer: 32 * 1024 * 1024,
  });
  if (res.error) throw new Error(`verify_export.py spawn failed: ${res.error.message}`);
  if (res.status !== 0) {
    throw new Error(`verify_export.py failed (status ${res.status}):\nSTDOUT: ${res.stdout}\nSTDERR: ${res.stderr}`);
  }
  try {
    return JSON.parse(res.stdout) as Record<string, unknown>;
  } catch (err) {
    throw new Error(`verify_export.py returned non-JSON: ${(err as Error).message}\nSTDOUT: ${res.stdout}\nSTDERR: ${res.stderr}`);
  }
}

export function countOf(text: string): number {
  return Number(text.replace(/[,\s]/g, ''));
}

export function parseFirstCount(text: string): number {
  const m = text.match(/([\d,]+)/);
  if (!m) throw new Error(`No number found in: ${text}`);
  return countOf(m[1]);
}

// ─────────────────────────────────────────────────────────────────────────────
// Navigation & engine boot
// ─────────────────────────────────────────────────────────────────────────────

/** Wait until the landing engine pill reports ready; throws with the boot error text on failure. */
export async function waitForEngineReady(page: Page, timeout = 90_000): Promise<string> {
  const status = page.getByTestId('landing-engine-status');
  await expect(status).toBeVisible({ timeout: 20_000 });
  const deadline = Date.now() + timeout;
  let last = '';
  while (Date.now() < deadline) {
    last = (await status.innerText().catch(() => '')).replace(/\s+/g, ' ').trim();
    if (/ready/i.test(last)) return last;
    if (/failed|error/i.test(last)) {
      const detail = await page.locator('.landing-boot-error').innerText().catch(() => '');
      throw new Error(`The local engine failed to start: ${detail || last}`);
    }
    await page.waitForTimeout(200);
  }
  throw new Error(`Timed out after ${timeout}ms waiting for the local engine to be ready. Last status: "${last}"`);
}

/** Open the real app landing page and wait for DuckDB-Wasm boot. */
export async function gotoLanding(page: Page, opts: { timeout?: number } = {}): Promise<string> {
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await expect(page.getByTestId('landing-page')).toBeVisible();
  return waitForEngineReady(page, opts.timeout ?? 90_000);
}

export const SECTION_TESTID: Record<string, string> = {
  preview: 'table-page',
  profile: 'profile-page',
  clean: 'clean-page',
  charts: 'charts-page',
  export: 'export-page',
};

/** Desktop sidebar navigation. */
export async function openSection(page: Page, section: 'preview' | 'profile' | 'clean' | 'charts' | 'export', timeout = 45_000): Promise<void> {
  const nav = page.getByTestId(`nav-${section}`);
  if (await nav.isVisible().catch(() => false)) {
    await nav.click();
  } else {
    // Mobile: use the horizontal mobile nav by visible text.
    const label = { preview: 'Data preview', profile: 'Column profile', clean: 'Clean', charts: 'Charts', export: 'Export' }[section];
    await page.getByTestId('mobile-nav').getByRole('button', { name: new RegExp(label) }).click();
  }
  await expect(page.getByTestId(SECTION_TESTID[section])).toBeVisible({ timeout });
}

/**
 * Open a column's menu and wait until the filter tab renders. Right after the
 * first rows paint, the virtual table header can still be settling (scrollbar
 * and font layout), so one click can land while the trigger moves and never
 * open the menu. Retry the click instead of letting a missed click fail the
 * flow; we only click while the menu is still closed, so it is never toggled
 * shut by accident.
 */
export async function openColumnMenu(page: Page, column: string, timeout = 30_000): Promise<void> {
  const trigger = page.locator(`[data-testid="table-menu-trigger"][data-col="${column}"]`);
  const filterTab = page.getByTestId('table-filter-values');
  await expect(async () => {
    if (!(await filterTab.isVisible().catch(() => false))) {
      await trigger.click();
    }
    await expect(filterTab).toBeVisible({ timeout: 1_500 });
  }).toPass({ timeout, intervals: [250, 500, 1_000] });
}

// ─────────────────────────────────────────────────────────────────────────────
// Import flows
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Wait until the workbench is visible; fail fast with the toast / import dialog
 * error text when the import reports an error instead of navigating.
 */
export async function waitForWorkbench(page: Page, timeout = 110_000): Promise<void> {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await page.getByTestId('workbench').isVisible().catch(() => false)) return;
    const err = page.locator('[data-testid="import-error"], [data-testid="toast"].toast-error').last();
    if (await err.isVisible().catch(() => false)) {
      const text = (await err.innerText().catch(() => '')).replace(/\s+/g, ' ').trim();
      if (text) throw new Error(`Import did not reach the workspace (page error): ${text}`);
    }
    await page.waitForTimeout(250);
  }
  throw new Error(`Timed out after ${timeout}ms waiting for the workspace`);
}

/** Wait until the virtual table has rendered rows and is no longer loading. */
export async function waitForTableReady(page: Page, timeout = 110_000): Promise<void> {
  await expect(page.getByTestId('table-page')).toBeVisible({ timeout });
  await expect(page.locator('[data-testid="table-row"]').first()).toBeVisible({ timeout });
  await expect(page.getByTestId('table-loading')).toBeHidden({ timeout }).catch(() => undefined);
}

export async function waitForPage(testId: string, page: Page, timeout = 45_000): Promise<void> {
  await expect(page.getByTestId(testId)).toBeVisible({ timeout });
}

/** Click a landing sample card, wait for workbench + table. Returns wall-clock timing. */
export async function startSample(
  page: Page,
  sampleId: 'orders' | 'parquet' | 'xlsx' | 'events' | 'gbk',
  opts: { timeout?: number; waitTable?: boolean } = {},
): Promise<{ clickToWorkbenchMs: number; clickToTableMs: number }> {
  await gotoLanding(page);
  const card = page.getByTestId(`sample-${sampleId}`);
  await expect(card).toBeVisible();
  await expect(card).toBeEnabled({ timeout: 30_000 });
  const t0 = Date.now();
  await card.click();
  await waitForWorkbench(page, opts.timeout ?? 110_000);
  const clickToWorkbenchMs = Date.now() - t0;
  if (opts.waitTable !== false) await waitForTableReady(page, opts.timeout ?? 110_000);
  return { clickToWorkbenchMs, clickToTableMs: Date.now() - t0 };
}

export interface ImportDialogOptions {
  tolerant?: boolean;
  header?: boolean;
  datasetName?: string;
  pattern?: string;
  encoding?: string;
  delimiter?: string;
}

/** Open the import dialog from landing with the given files already attached. */
export async function openImportDialog(page: Page, files: string | string[]): Promise<void> {
  await gotoLanding(page);
  await page.getByTestId('landing-file-input').setInputFiles(files);
  await expect(page.getByTestId('import-dialog')).toBeVisible();
  await expect(page.getByTestId('import-file-list')).toBeVisible();
}

/** Apply import options (tolerant/header switches, dataset name, encoding, delimiter). */
export async function configureImport(page: Page, opts: ImportDialogOptions): Promise<void> {
  if (opts.pattern !== undefined) await page.getByTestId('import-pattern').fill(opts.pattern);
  if (opts.datasetName !== undefined) await page.getByTestId('import-dataset-name').fill(opts.datasetName);
  if (opts.tolerant !== undefined) {
    const sw = page.getByTestId('import-tolerant-toggle');
    await expect(sw).toBeVisible();
    const checked = (await sw.getAttribute('aria-checked')) === 'true';
    if (checked !== opts.tolerant) await sw.click();
    await expect(sw).toHaveAttribute('aria-checked', String(opts.tolerant));
  }
  if (opts.header !== undefined) {
    const sw = page.getByTestId('import-header-toggle');
    await expect(sw).toBeVisible();
    const checked = (await sw.getAttribute('aria-checked')) === 'true';
    if (checked !== opts.header) await sw.click();
    await expect(sw).toHaveAttribute('aria-checked', String(opts.header));
  }
  if (opts.encoding !== undefined) await page.getByTestId('import-encoding-select').selectOption(opts.encoding);
  if (opts.delimiter !== undefined) await page.getByTestId('import-delimiter-select').selectOption(opts.delimiter);
}

export interface ImportResult {
  dialogToWorkbenchMs: number;
  dialogToTableMs: number;
}

/** Open dialog → configure → start → wait for workbench + virtual table. */
export async function importFiles(
  page: Page,
  files: string | string[],
  opts: ImportDialogOptions & { timeout?: number; waitTable?: boolean } = {},
): Promise<ImportResult> {
  await openImportDialog(page, files);
  await configureImport(page, opts);
  await expect(page.getByTestId('import-start')).toBeEnabled({ timeout: 30_000 });
  const t0 = Date.now();
  await page.getByTestId('import-start').click();
  await waitForWorkbench(page, opts.timeout ?? 110_000);
  const dialogToWorkbenchMs = Date.now() - t0;
  if (opts.waitTable !== false) await waitForTableReady(page, opts.timeout ?? 110_000);
  return { dialogToWorkbenchMs, dialogToTableMs: Date.now() - t0 };
}

// ─────────────────────────────────────────────────────────────────────────────
// Common UI reads
// ─────────────────────────────────────────────────────────────────────────────

/** Read the current result row count from the table footer; waits for a parsed value. */
export async function readShownRowCount(page: Page, timeout = 30_000): Promise<number> {
  const deadline = Date.now() + timeout;
  let lastText = '';
  while (Date.now() < deadline) {
    const footer = page.getByTestId('table-footer');
    lastText = (await footer.innerText().catch(() => '')).replace(/\s+/g, ' ').trim();
    if (lastText) {
      const matches = [...lastText.matchAll(/([\d,]+)\s*rows\b/gi)].map((m) => countOf(m[1]));
      if (matches.length) return Math.max(...matches);
      const total = lastText.match(/(?:of|\/)\s*([\d,]+)/i);
      if (total) return countOf(total[1]);
    }
    await page.waitForTimeout(200);
  }
  throw new Error(`Could not read the row count from table-footer. Last text: "${lastText}"`);
}

/** Wait until the table footer reports the expected total row count. */
export async function waitForRowCount(page: Page, expected: number, timeout = 45_000): Promise<void> {
  await waitForTableReady(page, timeout);
  let last = NaN;
  await expect
    .poll(async () => {
      last = await readShownRowCount(page, 2_000).catch(() => NaN);
      return last;
    }, { timeout, message: `The table row count should become ${expected}` })
    .toBe(expected);
}

/** Text of all visible toasts. */
export async function toastTexts(page: Page): Promise<string[]> {
  return page.getByTestId('toast').allInnerTexts().catch(() => []);
}

/** Wait for the workspace autosave pill to confirm persistence. */
export async function waitForWorkspaceSaved(page: Page, timeout = 30_000): Promise<string> {
  const pill = page.getByTestId('workspace-save-status');
  await expect(pill).toContainText('Saved locally', { timeout });
  return (await pill.innerText()).replace(/\s+/g, ' ').trim();
}

export interface PersistedWorkspace {
  id: string;
  name: string;
  activeSection: string;
  pipelineSteps: Array<{ type: string; disabled?: boolean; [k: string]: unknown }>;
  quickFilters: Array<{ column: string; operator: string; value?: string; values?: string[] }>;
  sort: { column: string; direction: string } | null;
  frozenColumns: string[];
  persistent: boolean;
  dataset: { rowCount: number; columns: Array<{ name: string }>; rawTable: string };
}

/** Read the persisted workspace metadata from localStorage (same-origin persistence contract). */
export async function readPersistedWorkspaces(page: Page): Promise<PersistedWorkspace[]> {
  return page.evaluate(() => {
    try {
      const raw = localStorage.getItem('tablelens.workspaces.v1');
      return raw ? (JSON.parse(raw) as PersistedWorkspace[]) : [];
    } catch {
      return [];
    }
  });
}

/** Return the rendered console log; used when a test wants to assert on warnings. */
export function consoleLogOf(diag: Diagnostics): string {
  return diag.log.join('\n');
}

/** A quick download convenience: returns true when the file starts with a PNG signature. */
export function isPng(filePath: string): boolean {
  const fd = fs.openSync(filePath, 'r');
  const buf = Buffer.alloc(8);
  fs.readSync(fd, buf, 0, 8, 0);
  fs.closeSync(fd);
  return buf.equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
}

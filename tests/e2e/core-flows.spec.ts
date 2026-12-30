import { test, expect } from './helpers';
import {
  captureDownload, configureImport, fixturePath, gotoLanding, isPng, openImportDialog, openSection,
  openColumnMenu,
  readPersistedWorkspaces, startSample, toastTexts, verifyExport, waitForEngineReady, waitForRowCount,
  waitForTableReady, waitForWorkbench, waitForWorkspaceSaved,
} from './helpers';

const rowsOf = async (page: import('@playwright/test').Page, testId = 'clean-output-rows') =>
  (await page.getByTestId(testId).innerText()).replace(/\s+/g, '');

async function waitCleanRows(page: import('@playwright/test').Page, expected: string, timeout = 20000) {
  await expect.poll(async () => rowsOf(page), { timeout }).toBe(expected);
}

test.describe('B. Data preview — virtual table and interactions', () => {
  test('orders: sorting / column resize / freeze / filter by values / clear', async ({ page }) => {
    const { clickToTableMs } = await startSample(page, 'orders');
    await waitForRowCount(page, 120000);
    const stats = (await page.getByTestId('table-stats').innerText()).replace(/\s+/g, ' ');
    expect(stats).toContain('120,000');
    expect(stats).toContain('14 cols');
    expect(clickToTableMs).toBeLessThan(30_000);
    // Virtualization: only a viewport worth of rows is mounted.
    expect(await page.locator('[data-testid="table-row"]').count()).toBeLessThan(90);

    // Sort asc then desc via header trigger.
    const amountFirst = async () => {
      const cell = page.locator('[data-testid="table-row"]').first().locator('[data-testid="table-cell"][data-col="amount"]');
      await expect(cell).toContainText(/\d/);
      return Number((await cell.innerText()).replace(/,/g, ''));
    };
    await page.locator('[data-testid="table-sort-trigger"][data-col="amount"]').click();
    await expect(page.getByTestId('sort-chip')).toContainText('Ascending');
    await page.waitForTimeout(900);
    const asc = await amountFirst();
    await page.locator('[data-testid="table-sort-trigger"][data-col="amount"]').click();
    await expect(page.getByTestId('sort-chip')).toContainText('Descending');
    await page.waitForTimeout(900);
    const desc = await amountFirst();
    expect(asc).toBeLessThan(desc);
    expect(desc).toBeGreaterThan(200000);
    await page.getByTestId('sort-chip-remove').click();
    await expect(page.getByTestId('sort-chip')).toHaveCount(0);
    // Wait for the debounced sort-clear query and the grid remount before dragging.
    await page.waitForTimeout(1000);
    await expect(page.getByTestId('table-loading')).toHaveCount(0);
    await waitForTableReady(page);
    await page.waitForTimeout(400);

    // Resize a visible column via pointer drag on the resize handle.
    const before = (await page.locator('th[data-col="order_date"]').boundingBox())!.width;
    const handle = (await page.locator('[data-testid="table-resize"][data-col="order_date"]').boundingBox())!;
    await page.mouse.move(handle.x + 3, handle.y + 12);
    await page.mouse.down();
    await page.mouse.move(handle.x + 53, handle.y + 12, { steps: 8 });
    await page.mouse.up();
    await expect.poll(async () => Math.round((await page.locator('th[data-col="order_date"]').boundingBox())!.width)).toBeGreaterThan(Math.round(before) + 20);

    // Open column menu, freeze region, verify frozen state.
    await openColumnMenu(page, 'region');
    await expect(page.getByTestId('table-menu')).toBeVisible();
    await page.getByTestId('table-freeze-toggle').click();
    await expect(page.getByTestId('frozen-chip')).toContainText('region');
    await page.keyboard.press('Escape');
    await expect(page.locator('th[data-col="region"]')).toHaveClass(/is-frozen/);

    // Value filter region = East China.
    await openColumnMenu(page, 'region');
    await expect(page.getByTestId('table-menu')).toBeVisible();
    await page.locator('[data-testid="table-filter-value"][data-value="East China"]').click();
    await expect(page.getByTestId('quick-filter-chip')).toContainText('East China');
    await waitForRowCount(page, 35762);
    await expect(page.locator('th[data-col="region"]')).toHaveClass(/is-frozen/);

    // Clear everything restores the full dataset.
    await page.getByTestId('quick-filter-clear').click();
    await waitForRowCount(page, 120000);
    await expect(page.getByTestId('quick-filter-chip')).toHaveCount(0);
  });
});

test.describe('C. Automatic profiling', () => {
  test('profiling starts after import; health score, column detail, histogram and all-column table are available', async ({ page }) => {
    await startSample(page, 'orders');
    // Do not open the profile tab yet — wait a moment, then open; the scan starts automatically on import.
    await page.waitForTimeout(1600);
    await openSection(page, 'profile');
    await expect(page.getByTestId('profile-score-value')).toContainText(/\d+/, { timeout: 30_000 });
    const score = Number((await page.getByTestId('profile-score-value').innerText()).replace(/[^0-9]/g, ''));
    expect(score).toBeGreaterThanOrEqual(70);
    await expect(page.getByTestId('profile-column-row')).toHaveCount(14);
    await expect(page.getByTestId('profile-all-column-row')).toHaveCount(14);
    await page.locator('[data-testid="profile-column-row"][data-column="amount"]').click();
    await expect(page.getByTestId('profile-detail')).toContainText('amount');
    await expect(page.getByTestId('profile-histogram')).toBeVisible();
    await expect(page.getByTestId('profile-quartiles')).toBeVisible();
    await expect(page.getByTestId('profile-stats-grid')).toBeVisible();
    await expect(page.getByTestId('profile-top-values')).toBeVisible();
    await expect(page.getByTestId('profile-issues')).toBeVisible();
  });
});

test.describe('D. Cleaning pipeline, dual SQL modes and recipes', () => {
  test('step builder, live preview, manual SQL, restore auto SQL and save recipes', async ({ page }) => {
    await startSample(page, 'orders');
    await openSection(page, 'clean');
    await waitCleanRows(page, '120,000');
    await expect(page.getByTestId('clean-preview-row')).toHaveCount(50);

    // Step 1: filter region = East China.
    await page.getByTestId('clean-add-filter').click();
    await expect(page.getByTestId('clean-step')).toHaveCount(1);
    await page.getByTestId('clean-step-filter-column').selectOption('region');
    await page.getByTestId('clean-step-filter-value').fill('East China');
    await waitCleanRows(page, '35,762');
    await expect(page.getByTestId('clean-step')).toContainText('Applied');

    // Step 2: deduplicate.
    await page.getByTestId('clean-add-dedupe').click();
    await expect(page.getByTestId('clean-step')).toHaveCount(2);
    await waitCleanRows(page, '35,710');

    // Generated SQL is live and reflects both steps.
    await page.getByTestId('clean-sql-toggle').click();
    await expect(page.getByTestId('clean-sql-editor')).toBeVisible();
    const generated = await page.getByTestId('clean-generated-sql').innerText();
    expect(generated).toContain('WITH');
    expect(generated).toContain('DISTINCT');
    expect(generated).toContain('East China');
    const raw = /"(raw_[A-Za-z0-9_]+)"/.exec(generated)?.[1];
    expect(raw).toBeTruthy();

    // Manual SQL override.
    const custom = `SELECT region, COUNT(*) AS orders, ROUND(SUM(amount), 2) AS total_amount FROM "${raw}" WHERE payment_status = 'Paid' GROUP BY region ORDER BY total_amount DESC`;
    const editor = page.getByTestId('clean-sql-input');
    await editor.click();
    await page.keyboard.press('Control+A');
    await page.keyboard.type(custom, { delay: 1 });
    await expect(page.locator('.clean-sql-dirty')).toContainText('Unapplied');
    await page.getByTestId('clean-sql-apply').click();
    await expect(page.getByTestId('clean-mode-badge')).toContainText('Manual SQL');
    await expect.poll(async () => (await page.locator('.clean-preview-table th').allInnerTexts()).join(' ')).toContain('orders');
    // 6 regions + the deliberately missing region bucket = 7 groups.
    await expect(page.locator('[data-testid="clean-preview-row"]')).toHaveCount(7);
    await expect(page.getByTestId('clean-mode-badge')).toContainText('Manual SQL');

    // Restore automatic SQL.
    await page.getByTestId('clean-sql-reset').click();
    await expect(page.getByTestId('clean-mode-badge')).toContainText('Auto-generated');
    await waitCleanRows(page, '35,710');
    await page.screenshot({ path: 'artifacts/qa/screenshots/clean-with-steps.png' });

    // Undo / redo.
    await page.getByTestId('clean-undo').click();
    await expect(page.getByTestId('clean-step')).toHaveCount(1);
    await page.getByTestId('clean-redo').click();
    await expect(page.getByTestId('clean-step')).toHaveCount(2);

    // Save recipe, list it, apply it.
    await page.getByTestId('clean-save-recipe').click();
    await expect(page.getByTestId('clean-save-modal')).toBeVisible();
    await page.getByTestId('clean-recipe-name-input').fill('East China paid orders');
    await page.getByTestId('clean-recipe-confirm').click();
    await expect(page.getByTestId('clean-save-modal')).toHaveCount(0);
    expect((await toastTexts(page)).join(' ')).toContain('Recipe saved');
    await page.getByTestId('clean-recipes').click();
    await expect(page.getByTestId('clean-recipes-modal')).toBeVisible();
    await expect(page.getByTestId('clean-recipe-item').first()).toContainText('East China paid orders');
    await page.getByTestId('clean-recipe-apply').first().click();
    await expect(page.getByTestId('clean-step')).toHaveCount(2);
    await waitCleanRows(page, '35,710');
  });
});

test.describe('E. Chart exploration', () => {
  test('four chart types, config updates, aggregate SQL and PNG export', async ({ page }) => {
    await startSample(page, 'orders');
    await openSection(page, 'charts');
    await expect(page.locator('[data-testid="chart-canvas"] canvas').first()).toBeVisible({ timeout: 30_000 });
    for (const type of ['line', 'scatter', 'box', 'bar']) {
      await page.getByTestId('chart-type-' + type).click();
      await expect(page.locator('[data-testid="chart-canvas"] canvas').first()).toBeVisible({ timeout: 20_000 });
      await expect(page.getByTestId('chart-error')).toHaveCount(0);
      await expect(page.getByTestId('chart-empty')).toHaveCount(0);
      await page.waitForTimeout(700);
    }
    await page.getByTestId('chart-x-select').selectOption('channel');
    await page.waitForTimeout(500);
    await page.getByTestId('chart-y-select').selectOption('quantity');
    await page.waitForTimeout(500);
    await page.getByTestId('chart-aggregate-select').selectOption('avg');
    await expect.poll(async () => (await page.getByTestId('chart-insight').innerText()).replace(/\s+/g, ' ')).toContain('Groups');
    await page.getByTestId('chart-sql-toggle').click();
    const sql = await page.getByTestId('chart-sql-preview').innerText();
    expect(sql).toContain('AVG');
    expect(sql).toContain('"channel"');
    const png = await captureDownload(page, () => page.getByTestId('chart-export-png').click(), { saveAs: 'chart-bar-channel.png' });
    expect(png.bytes).toBeGreaterThan(10_000);
    expect(isPng(png.path)).toBe(true);
    await page.screenshot({ path: 'artifacts/qa/screenshots/charts-final.png' });
  });
});

test.describe('F. Export delivery', () => {
  test('CSV / Parquet / JSONL / XLSX download validation and rejected rows CSV', async ({ page }) => {
    test.setTimeout(150_000);
    await startSample(page, 'orders');
    await openSection(page, 'export');
    await expect(page.getByTestId('export-scope-summary')).toContainText('120,000');
    await page.waitForTimeout(700);

    const csv = await captureDownload(page, async () => {
      await page.getByTestId('export-format-csv').click();
      await page.waitForTimeout(300);
      await page.getByTestId('export-button').click();
    }, { saveAs: 'orders-export.csv' });
    const csvInfo = verifyExport('csv', csv.path);
    expect(csvInfo.dataRows).toBe(120000);
    expect(csvInfo.fieldCountsConsistent).toBe(true);
    expect(csvInfo.hasChinese).toBe(false);
    expect(csvInfo.columns).toBe(14);

    const parquet = await captureDownload(page, async () => {
      await page.getByTestId('export-format-parquet').click();
      await expect(page.getByTestId('export-button')).toContainText('Parquet');
      await page.getByTestId('export-button').click();
    }, { saveAs: 'orders-export.parquet' });
    const pqInfo = verifyExport('parquet', parquet.path);
    expect(pqInfo.rows).toBe(120000);
    expect(pqInfo.columnCount).toBe(14);
    expect(pqInfo.magicOk).toBe(true);
    expect(pqInfo.compression).toContain('ZSTD');

    const jsonl = await captureDownload(page, async () => {
      await page.getByTestId('export-format-jsonl').click();
      await expect(page.getByTestId('export-button')).toContainText('JSONL');
      await page.getByTestId('export-button').click();
    }, { saveAs: 'orders-export.jsonl' });
    const jsonlInfo = verifyExport('jsonl', jsonl.path);
    expect(jsonlInfo.rows).toBe(120000);
    expect(jsonlInfo.badLineCount).toBe(0);
    expect(jsonlInfo.keysMatchFirst).toBe(true);

    const xlsx = await captureDownload(page, async () => {
      await page.getByTestId('export-format-xlsx').click();
      await page.getByTestId('export-sheet-name').fill('Order details');
      await expect(page.getByTestId('export-button')).toContainText('XLSX');
      await page.getByTestId('export-button').click();
    }, { saveAs: 'orders-export.xlsx', timeout: 90_000 });
    const xlsxInfo = verifyExport('xlsx', xlsx.path);
    expect(xlsxInfo.dataRows).toBe(120000);
    expect(xlsxInfo.max_row).toBe(120001);
    expect(xlsxInfo.max_column).toBe(14);
    expect(xlsxInfo.sheetnames).toContain('Order details');
    expect(xlsxInfo.freeze_panes).toBe('A2');
    expect(xlsxInfo.auto_filter_ref).toBe('A1:N120001');
    expect(xlsxInfo.zipOk).toBe(true);
    expect(xlsxInfo.hasChinese).toBe(false);
    const styles = xlsxInfo.headerStyles as Array<{ bold?: boolean; fillFgColor?: string }>;
    expect(styles.length).toBeGreaterThan(0);
    expect(styles[0].bold).toBe(true);
    expect(styles[0].fillFgColor).toBe('FF143A2E');

    // Rejected rows report.
    const rejected = await captureDownload(page, () => page.getByTestId('export-rejected-btn').click(), { saveAs: 'rejected_rows.csv' });
    const rejectedRows = verifyExport('csv', rejected.path);
    expect(rejectedRows.dataRows).toBe(12);
    expect(rejectedRows.header).toEqual(['source_file', 'line', 'error_type', 'error_message', 'csv_line']);
    expect(rejectedRows.fieldCountsConsistent).toBe(true);

    await expect(page.getByTestId('export-history-item')).toHaveCount(4);
    const history = (await page.locator('[data-testid="export-history-item"]').allInnerTexts()).join(' ');
    expect(history).toContain('export.xlsx');
    expect(history).toMatch(/XLSX|CSV|JSONL|Parquet/);
    await expect(page.getByTestId('export-rejected-card')).toContainText('12');
    await page.screenshot({ path: 'artifacts/qa/screenshots/export-with-history.png' });
  });
});

test.describe('G. Workspace persistence and restore', () => {
  test('OPFS autosave, restore steps / filters / sort / page after reload, and delete', async ({ page }) => {
    await startSample(page, 'orders');
    await openColumnMenu(page, 'region');
    await page.locator('[data-testid="table-filter-value"][data-value="East China"]').click();
    await waitForRowCount(page, 35762);
    await page.locator('[data-testid="table-sort-trigger"][data-col="amount"]').click();
    await expect(page.getByTestId('sort-chip')).toContainText('Ascending');
    await page.waitForTimeout(500);
    await page.locator('[data-testid="table-sort-trigger"][data-col="amount"]').click();
    await expect(page.getByTestId('sort-chip')).toContainText('Descending');
    await page.waitForTimeout(700);
    await openSection(page, 'clean');
    await page.getByTestId('clean-add-dedupe').click();
    await waitCleanRows(page, '35,710');
    await waitForWorkspaceSaved(page);
    await expect.poll(async () => {
      const ws = await readPersistedWorkspaces(page);
      const cur = ws[0];
      if (!cur) return '';
      const storedSteps = (cur as unknown as { steps?: unknown[] }).steps ?? cur.pipelineSteps ?? [];
      return [cur.activeSection, storedSteps.length, cur.quickFilters.length, cur.sort?.column, cur.sort?.direction].join('|');
    }, { timeout: 15_000 }).toBe('clean|1|1|amount|desc');

    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitForEngineReady(page);
    await expect(page.getByTestId('workspace-card').first()).toContainText('E-commerce orders');
    await page.getByTestId('workspace-continue').first().click();
    await waitForWorkbench(page);
    await expect(page.getByTestId('clean-page')).toBeVisible();
    await expect(page.getByTestId('clean-step')).toHaveCount(1);
    await waitCleanRows(page, '35,710');
    await page.getByTestId('nav-preview').click();
    await waitForRowCount(page, 35710);
    await expect(page.getByTestId('quick-filter-chip')).toContainText('East China');
    await expect(page.getByTestId('sort-chip')).toContainText('amount');

    await page.getByTestId('brand-home').click();
    await expect(page.getByTestId('landing-page')).toBeVisible();
    await expect(page.getByTestId('workspace-card')).toHaveCount(1);
    await page.getByTestId('workspace-delete').first().click();
    await expect(page.getByTestId('workspace-card')).toHaveCount(0);
    expect((await toastTexts(page)).join(' ')).toContain('Local workspace deleted');
  });
});

test.describe('H. Multi-format import and bad-row isolation', () => {
  test('Parquet / multi-sheet XLSX / JSONL / GBK all import with the right content', async ({ page }) => {
    test.setTimeout(150_000);
    // Parquet
    await startSample(page, 'parquet');
    await waitForRowCount(page, 120000);
    await expect(page.getByTestId('table-stats')).toContainText('13 cols');
    await expect(page.locator('[data-testid="table-row"]').first()).toContainText(/2025-\d{2}-\d{2}/);
    await expect(page.locator('[data-testid="table-row"]').first().locator('[data-testid="table-cell-bool"]').first()).toBeVisible();

    // XLSX with 3 sheets merged + _sheet provenance column
    await startSample(page, 'xlsx');
    await waitForRowCount(page, 12000);
    await expect(page.getByTestId('table-stats')).toContainText('12 cols');
    await expect(page.locator('[data-testid="table-header-cell"][data-col="_sheet"]')).toBeVisible();
    await expect(page.locator('[data-testid="table-row"]').first()).toContainText('East China');

    // JSONL
    await startSample(page, 'events');
    await waitForRowCount(page, 30000);
    await expect(page.getByTestId('table-stats')).toContainText('9 cols');
    await expect(page.locator('[data-testid="table-header-cell"][data-col="event_time"]')).toBeVisible();
    await expect(page.locator('[data-testid="table-row"]').first()).toContainText(/2025-11-\d{2}/);

    // GBK auto detection and transcoding
    await startSample(page, 'gbk');
    await waitForRowCount(page, 3200);
    await expect(page.getByTestId('table-stats')).toContainText('11 cols');
    const firstRow = await page.locator('[data-testid="table-row"]').first().innerText();
    expect(firstRow).toMatch(/[\u4e00-\u9fa5]{2,}/);
    expect(firstRow).not.toContain('\uFFFD');
  });

  test('legacy .xls is rejected; a malformed CSV errors when tolerance is off and isolates 2 bad rows when on', async ({ page }) => {
    await gotoLanding(page);
    await page.getByTestId('landing-file-input').setInputFiles(fixturePath('legacy.xls'));
    await expect(page.locator('.landing-local-error')).toContainText('.xls');
    await expect(page.getByTestId('import-dialog')).toHaveCount(0);

    await openImportDialog(page, fixturePath('malformed.csv'));
    await configureImport(page, { tolerant: false });
    await expect(page.getByTestId('import-tolerant-toggle')).toHaveAttribute('aria-checked', 'false');
    await page.getByTestId('import-start').click();
    await expect(page.getByTestId('import-error')).toContainText('could not be parsed', { timeout: 30_000 });

    await configureImport(page, { tolerant: true });
    await page.getByTestId('import-start').click();
    await waitForWorkbench(page);
    await waitForTableReady(page);
    await waitForRowCount(page, 12);
    expect((await toastTexts(page)).join(' ')).toContain('2 bad rows');
    await openSection(page, 'export');
    await expect(page.getByTestId('export-rejected-card')).toContainText('2 bad rows isolated');
    await expect(page.getByTestId('export-rejected-card')).toContainText('MISSING COLUMNS');
  });
});

test.describe('I. Empty-column probe and SQL error recovery', () => {
  test('the remove-empty-columns step can probe for empty columns; invalid SQL does not crash and resets in one click', async ({ page }) => {
    // empty_col is an edge fixture (not a landing sample): import it through the dialog.
    await importEmptyColFixture(page);
    await openSection(page, 'clean');
    await waitCleanRows(page, '4');
    await page.getByTestId('clean-add-removeEmptyColumns').click();
    await page.getByTestId('clean-step-probe-empty').click();
    await expect.poll(async () => (await page.locator('[data-testid="clean-colchip"]').allInnerTexts()).join(',')).toContain('blank');
    await expect.poll(async () => rowsOf(page, 'clean-output-cols')).toBe('3');
    await expect(page.locator('.clean-preview-table')).not.toContainText('blank');

    // Apply an invalid manual SQL, surface the error, then reset to automatic generation.
    await page.getByTestId('clean-sql-toggle').click();
    const editor = page.getByTestId('clean-sql-input');
    await editor.click();
    await page.keyboard.press('Control+A');
    await page.keyboard.type('SELECT * FROM no_such_table_xyz', { delay: 1 });
    await page.getByTestId('clean-sql-apply').click();
    await expect(page.getByTestId('clean-preview-error')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('clean-sql-error')).toContainText('no_such_table_xyz');
    await expect(page.getByTestId('clean-mode-badge')).toContainText('Manual SQL');
    await page.getByTestId('clean-sql-reset').click();
    await expect(page.getByTestId('clean-mode-badge')).toContainText('Auto-generated');
    await waitCleanRows(page, '4');
    await expect(page.locator('[data-testid="clean-preview-row"]').first()).toBeVisible();
  });
});

async function importEmptyColFixture(page: import('@playwright/test').Page) {
  await gotoLanding(page);
  await page.getByTestId('landing-file-input').setInputFiles(fixturePath('empty_col.csv'));
  await expect(page.getByTestId('import-dialog')).toBeVisible();
  await page.getByTestId('import-start').click();
  await waitForWorkbench(page);
  await waitForTableReady(page);
  await waitForRowCount(page, 4);
}

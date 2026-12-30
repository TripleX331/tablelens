import {
  test, expect, gotoLanding, screenshot, metric, startSample, readShownRowCount, waitForRowCount,
  waitForTableReady, openSection, isPng,
} from './helpers';

// A. Landing page and onboarding + J. mobile landing
test.describe('A. Landing page and onboarding', () => {
  test('landing brand / hero / 5 sample cards / engine ready / dropzone and file input (desktop screenshots)', async ({ page, diag }, testInfo) => {
    const t0 = Date.now();
    const statusText = await gotoLanding(page);
    const readyMs = Date.now() - t0;
    metric(testInfo, 'landing.engineReadyMs', readyMs, 'ms');

    await expect(page.getByTestId('landing-page')).toBeVisible();
    // Brand wordmark: Table + Lens
    await expect(page.locator('.brand-cn').first()).toHaveText('Table');
    await expect(page.locator('.brand-en').first()).toHaveText('Lens');
    // Hero heading
    const hero = page.getByTestId('landing-hero');
    await expect(hero).toBeVisible();
    await expect(hero.locator('.hero-h1')).toContainText('into your browser');
    await expect(hero.locator('.hero-h1')).toContainText('500 MB');
    await expect(hero.locator('.hero-lede')).toContainText('TableLens');

    // 5 sample cards: sample-orders / parquet / xlsx / events / gbk
    for (const id of ['orders', 'parquet', 'xlsx', 'events', 'gbk']) {
      const card = page.getByTestId(`sample-${id}`);
      await expect(card, `Sample card sample-${id} should be visible`).toBeVisible();
      await expect(card, `Sample card sample-${id} should be enabled once the engine is ready`).toBeEnabled({ timeout: 30_000 });
    }
    await expect(page.getByTestId('sample-orders')).toContainText('E-commerce orders');
    await expect(page.getByTestId('sample-parquet')).toContainText('Parquet');
    await expect(page.getByTestId('sample-xlsx')).toContainText('Multi-sheet');
    await expect(page.getByTestId('sample-events')).toContainText('JSONL');
    await expect(page.getByTestId('sample-gbk')).toContainText('GBK');

    // Engine-ready indicator
    await expect(page.getByTestId('landing-engine-status')).toContainText('ready');
    await expect(page.getByTestId('landing-engine-status')).toContainText('DuckDB');
    metric(testInfo, 'landing.engineStatusText', statusText);

    // Dropzone / file input
    await expect(page.getByTestId('landing-dropzone')).toBeVisible();
    await expect(page.getByTestId('landing-browse-btn')).toBeVisible();
    await expect(page.getByTestId('landing-file-input')).toHaveCount(1);
    const accept = await page.getByTestId('landing-file-input').getAttribute('accept');
    expect(accept, 'The file input should declare support for csv/parquet/jsonl/xlsx and similar extensions').toMatch(/\.csv/);
    expect(accept).toMatch(/\.parquet/);
    expect(accept).toMatch(/\.xlsx/);

    // Privacy band / sample section exist
    await expect(page.getByTestId('privacy-band')).toBeVisible();
    await expect(page.locator('#samples')).toBeVisible();

    // Desktop 1440×900
    await screenshot(page, 'landing-desktop-1440x900', { testInfo });
    await screenshot(page, 'landing-desktop-full', { fullPage: true, testInfo });

    // Record console warnings (not a failure)
    if (diag.warnings.length) {
      metric(testInfo, 'landing.consoleWarnings', diag.warnings.length);
      await testInfo.attach('console-warnings', { body: diag.warnings.join('\n'), contentType: 'text/plain' });
    }
  });

  test('mobile 390×844: landing has no horizontal overflow, sample entry is reachable and navigation works (mobile screenshots)', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await gotoLanding(page);
    await expect(page.getByTestId('landing-page')).toBeVisible();
    await expect(page.getByTestId('landing-hero')).toBeVisible();
    await page.waitForTimeout(400);

    const metrics = await page.evaluate(() => ({
      docScrollWidth: document.documentElement.scrollWidth,
      docClientWidth: document.documentElement.clientWidth,
      bodyScrollWidth: document.body.scrollWidth,
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
    }));
    await testInfo.attach('mobile-landing-metrics.json', { body: JSON.stringify(metrics, null, 2), contentType: 'application/json' });
    expect(metrics.docScrollWidth, 'Mobile landing should not overflow horizontally').toBeLessThanOrEqual(metrics.docClientWidth + 1);
    expect(metrics.bodyScrollWidth, 'Mobile landing body should not overflow horizontally').toBeLessThanOrEqual(metrics.docClientWidth + 1);

    // Key entry point: sample card (reachable by scrolling)
    await page.getByTestId('sample-orders').scrollIntoViewIfNeeded();
    await expect(page.getByTestId('sample-orders')).toBeVisible();
    await expect(page.getByTestId('sample-orders')).toBeEnabled();
    await screenshot(page, 'landing-mobile-390x844', { testInfo });
    await screenshot(page, 'landing-mobile-full', { fullPage: true, testInfo });

    // Nav CTA is still clickable (scroll back to top)
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(300);
    const importBtn = page.getByRole('button', { name: /Import files/ }).first();
    await expect(importBtn).toBeVisible();
    await importBtn.click();
    await expect(page.getByTestId('import-dialog')).toBeVisible();
    await expect(page.getByTestId('import-dropzone')).toBeVisible();
    await page.getByTestId('import-close').click();
    await expect(page.getByTestId('import-dialog')).toBeHidden();
  });

  test('mobile 390×844: a sample can be imported and viewed in the virtual table with no horizontal overflow', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const { clickToTableMs } = await startSample(page, 'gbk');
    metric(testInfo, 'mobile.gbk.importMs', clickToTableMs, 'ms');
    await expect(page.getByTestId('workbench')).toBeVisible();
    await expect(page.getByTestId('table-page')).toBeVisible();
    await expect(page.locator('[data-testid="table-row"]').first()).toBeVisible();
    await expect(page.getByTestId('mobile-nav')).toBeVisible();
    await expect(page.getByTestId('mobile-nav').getByRole('button', { name: /Column profile/ })).toBeVisible();

    const overflow = await page.evaluate(() => ({
      docScrollWidth: document.documentElement.scrollWidth,
      docClientWidth: document.documentElement.clientWidth,
      bodyScrollWidth: document.body.scrollWidth,
      innerWidth: window.innerWidth,
    }));
    await testInfo.attach('mobile-table-overflow.json', { body: JSON.stringify(overflow, null, 2), contentType: 'application/json' });
    expect(overflow.docScrollWidth, 'The mobile table page should not overflow horizontally').toBeLessThanOrEqual(overflow.docClientWidth + 1);
    expect(overflow.bodyScrollWidth, 'The mobile table page body should not overflow horizontally').toBeLessThanOrEqual(overflow.docClientWidth + 1);

    // Horizontal scrolling inside the table is allowed, but the container must not break the page
    const scrollInfo = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="table-scroll"]') as HTMLElement | null;
      if (!el) return null;
      return { clientWidth: el.clientWidth, scrollWidth: el.scrollWidth, scrollable: el.scrollWidth > el.clientWidth };
    });
    await testInfo.attach('mobile-table-scroll.json', { body: JSON.stringify(scrollInfo, null, 2), contentType: 'application/json' });

    await screenshot(page, 'table-mobile-390x844', { testInfo });

    // Switching to the profile page on mobile works
    await page.getByTestId('mobile-nav').getByRole('button', { name: /Column profile/ }).click();
    await expect(page.getByTestId('profile-page')).toBeVisible();
    await expect(page.getByTestId('profile-score-value')).toBeVisible();
    await page.waitForTimeout(300);
    await screenshot(page, 'profile-mobile-390x844', { testInfo });
  });
});

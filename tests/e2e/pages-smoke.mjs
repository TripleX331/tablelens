#!/usr/bin/env node
/**
 * Production-build smoke test for the GitHub Pages sub-path deployment.
 *
 * Local (serves ./dist under /tablelens/ without COOP/COEP, like Pages):
 *   VITE_BASE=/tablelens/ pnpm build
 *   node tests/e2e/pages-smoke.mjs
 *
 * Live deployment:
 *   PAGES_URL=https://triplex331.github.io/tablelens/ node tests/e2e/pages-smoke.mjs
 *
 * Verifies engine boot with the bundled wasm/worker, the same-origin DuckDB
 * excel extension (XLSX sample), CSV merge import, all lazy-loaded sections,
 * and that no third-party request, console error or failed same-origin
 * response occurs under the deployment sub-path.
 */
import { createReadStream } from 'node:fs';
import { mkdir, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { chromium } from '@playwright/test';

const DIST = path.resolve(process.env.PAGES_DIST || 'dist');
const BASE = (process.env.PAGES_BASE || '/tablelens/').replace(/\/?$/, '/');
const LIVE_URL = process.env.PAGES_URL;
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.csv': 'text/csv; charset=utf-8',
  '.jsonl': 'application/x-ndjson',
  '.parquet': 'application/vnd.apache.parquet',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.txt': 'text/plain; charset=utf-8',
};

let server;
let baseUrl;
if (LIVE_URL) {
  baseUrl = LIVE_URL.endsWith('/') ? LIVE_URL : LIVE_URL + '/';
} else {
  server = createServer(async (req, res) => {
    try {
      const pathname = decodeURIComponent(new URL(req.url || '/', 'http://127.0.0.1').pathname);
      if (!pathname.startsWith(BASE)) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Outside deployment base');
        return;
      }
      const relative = pathname.slice(BASE.length) || 'index.html';
      const filePath = path.resolve(DIST, relative);
      if (filePath !== DIST && !filePath.startsWith(DIST + path.sep)) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Forbidden');
        return;
      }
      let info;
      try {
        info = await stat(filePath);
      } catch {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not found');
        return;
      }
      if (!info.isFile()) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not found');
        return;
      }
      res.writeHead(200, {
        'Content-Type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
        'Content-Length': info.size,
        'Cache-Control': 'no-cache',
      });
      createReadStream(filePath).pipe(res);
    } catch (error) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(String(error));
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}${BASE}`;
}

const appOrigin = new URL(baseUrl).origin;
const errors = [];
const badResponses = [];
const externalRequests = [];
let browser;
let failed = false;

try {
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  page.on('pageerror', (error) => errors.push('pageerror: ' + error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push('console: ' + message.text().slice(0, 400));
  });
  page.on('request', (request) => {
    const url = request.url();
    if (!url.startsWith(appOrigin) && !url.startsWith('blob:') && !url.startsWith('data:')) externalRequests.push(url);
  });
  page.on('response', (response) => {
    if (response.status() >= 400 && response.url().startsWith(appOrigin)) badResponses.push(response.status() + ' ' + response.url());
  });

  await page.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: 60_000 });
  await page.waitForFunction(() => {
    const el = document.querySelector('[data-testid="landing-engine-status"]');
    return el && /\bready\b/i.test(el.textContent || '');
  }, null, { timeout: 120_000 });
  const engine = ((await page.getByTestId('landing-engine-status').innerText()) || '').replace(/\s+/g, ' ').trim();

  // 1) XLSX sample — proves the bundled excel extension loads from the same-origin repo under the sub-path.
  await page.getByTestId('sample-xlsx').click();
  await page.waitForSelector('[data-testid="table-row"] [data-testid="table-cell"]', { timeout: 120_000 });
  await page.waitForFunction(() => /12,000/.test(document.querySelector('[data-testid="table-stats"]')?.textContent || ''), null, { timeout: 30_000 });
  const xlsxStats = ((await page.getByTestId('table-stats').innerText()) || '').replace(/\s+/g, ' ').trim();

  // 2) Orders sample — three CSVs fetched from the same-origin samples directory under the base path.
  await page.getByTestId('brand-home').click();
  await page.waitForSelector('[data-testid="sample-orders"]', { timeout: 30_000 });
  await page.getByTestId('sample-orders').click();
  await page.waitForSelector('[data-testid="table-row"] [data-testid="table-cell"]', { timeout: 120_000 });
  await page.waitForFunction(() => /120,000/.test(document.querySelector('[data-testid="table-stats"]')?.textContent || ''), null, { timeout: 30_000 });
  const ordersStats = ((await page.getByTestId('table-stats').innerText()) || '').replace(/\s+/g, ' ').trim();

  // 3) Lazy-loaded sections — each page is a separate chunk that must resolve under the sub-path.
  await page.getByTestId('nav-profile').click();
  await page.waitForSelector('[data-testid="profile-score-value"]', { timeout: 45_000 });
  const score = ((await page.getByTestId('profile-score-value').innerText()) || '').trim();
  await page.getByTestId('nav-clean').click();
  await page.waitForSelector('[data-testid="clean-output-rows"]', { timeout: 45_000 });
  await page.getByTestId('nav-charts').click();
  await page.locator('[data-testid="chart-canvas"] canvas').first().waitFor({ state: 'visible', timeout: 60_000 });
  await page.getByTestId('nav-export').click();
  await page.waitForSelector('[data-testid="export-button"]', { timeout: 45_000 });
  await page.waitForTimeout(600);

  await mkdir('artifacts/qa', { recursive: true });
  await page.screenshot({ path: 'artifacts/qa/pages-smoke.png' });

  const summary = { url: baseUrl, engine, xlsxStats, ordersStats, score, externalRequests, errors, badResponses };
  console.log(JSON.stringify(summary, null, 2));

  const failures = [];
  if (!/DuckDB 1\.5\.5/.test(engine)) failures.push('engine status unexpected: ' + engine);
  if (!/12,000/.test(xlsxStats) || !/12 cols/.test(xlsxStats)) failures.push('XLSX sample stats unexpected: ' + xlsxStats);
  if (!/120,000/.test(ordersStats) || !/14 cols/.test(ordersStats)) failures.push('orders sample stats unexpected: ' + ordersStats);
  if (!/^\d+$/.test(score)) failures.push('profile score missing: ' + score);
  if (externalRequests.length) failures.push('third-party requests: ' + externalRequests.join(', '));
  if (badResponses.length) failures.push('failed same-origin responses: ' + badResponses.join('; '));
  if (errors.length) failures.push('console/page errors: ' + errors.join(' | '));
  if (failures.length) {
    failed = true;
    for (const failure of failures) console.error('Pages smoke FAILED: ' + failure);
  } else {
    console.log('Pages smoke OK (' + (LIVE_URL ? 'live deployment' : 'local sub-path server') + ')');
  }
} catch (error) {
  failed = true;
  console.error('Pages smoke FAILED: ' + (error?.stack || String(error)));
} finally {
  if (browser) await browser.close().catch(() => {});
  if (server) await new Promise((resolve) => server.close(resolve));
}
if (failed) process.exitCode = 1;

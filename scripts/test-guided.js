// Browser interaction test for guided clue-column selection.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('playwright-core');

const root = path.join(__dirname, '..');
const types = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.json': 'application/json',
};

(async () => {
  const server = http.createServer((req, res) => {
    const url = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    const file = path.join(root, url === '/' ? 'index.html' : url);
    fs.readFile(file, (err, data) => {
      if (err) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream' });
      res.end(data);
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  let browser;
  try {
    browser = await chromium.launch({ channel: 'msedge' }).catch(() => chromium.launch({ channel: 'chrome' }));
    const page = await browser.newPage({ viewport: { width: 900, height: 1400 } });
    const errors = [];
    page.on('pageerror', (err) => errors.push(err.message));
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    await page.evaluate(() => { document.getElementById('clues').hidden = false; });
    await page.locator('#cluesGallery').setInputFiles(path.join(root, 'sample', '20261025_101902.jpg'));
    await page.waitForFunction(() => document.getElementById('cluesCanvas').width > 300);
    await page.evaluate(() => {
      window.guidedCalls = [];
      window.autoDetectClueBoxes = async (photo, starts) => {
        window.guidedCalls.push(starts);
        const box = (x, direction) => ({
          direction, split: 0.05,
          corners: { tl: { x, y: 200 }, tr: { x: x + 200, y: 200 },
            br: { x: x + 200, y: 500 }, bl: { x, y: 500 } },
        });
        return { canvas: photo, boxes: [box(100, 'across'), box(500, 'down')] };
      };
    });
    const button = page.locator('#autoBoxesBtn');
    const status = page.locator('#cluesStatus');
    const canvas = page.locator('#cluesCanvas');
    const tap = async (x, y) => {
      await canvas.scrollIntoViewIfNeeded();
      const rect = await canvas.boundingBox();
      await page.mouse.click(rect.x + rect.width * x, rect.y + rect.height * y);
    };

    await button.click();
    assert.match(await status.textContent(), /first Across clue number/);
    await tap(0.1, 0.33);
    assert.match(await status.textContent(), /first Down clue number/);
    await tap(0.05, 0.33);
    assert.match(await status.textContent(), /right of Across/);
    assert.equal(await page.evaluate(() => window.guidedCalls.length), 0);
    await button.click();
    assert.match(await status.textContent(), /cancelled/);
    assert.equal(await page.locator('.clue-box-row').count(), 0);

    await button.click();
    await tap(0.1, 0.33);
    await tap(0.55, 0.33);
    await page.waitForFunction(() => window.guidedCalls.length === 1);
    await page.waitForFunction(() => document.querySelectorAll('.clue-box-row').length === 2);
    const calls = await page.evaluate(() => window.guidedCalls);
    assert.ok(calls[0].across.x < calls[0].down.x);
    assert.match(await status.textContent(), /Columns found/);
    assert.equal(await button.textContent(), 'Detect columns');
    assert.deepEqual(errors, []);
    console.log('PASS guided selection, cancellation, validation and box display');
  } finally {
    if (browser) await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }
})().catch((err) => { console.error(err); process.exitCode = 1; });

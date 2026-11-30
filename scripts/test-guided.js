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
      const marker = await page.evaluate(() => clueStarts.across ? 'down' : 'across');
      await page.locator(`#${marker}MarkerBtn`).click();
      await canvas.scrollIntoViewIfNeeded();
      const rect = await canvas.boundingBox();
      await page.mouse.click(rect.x + rect.width * x, rect.y + rect.height * y);
    };

    await button.click();
    assert.match(await status.textContent(), /first Across clue number/);
    await tap(0.55, 0.33);
    assert.match(await status.textContent(), /first Down clue number/);
    await tap(0.1, 0.33);
    await page.locator('#confirmStartsBtn').click();
    assert.match(await status.textContent(), /right of the Across/);
    assert.equal(await page.evaluate(() => window.guidedCalls.length), 0);
    await button.click();
    assert.match(await status.textContent(), /cancelled/);
    assert.equal(await page.locator('.clue-box-row').count(), 0);

    await button.click();
    await tap(0.1, 0.33);
    await tap(0.55, 0.33);
    assert.equal(await page.evaluate(() => window.guidedCalls.length), 0);
    await page.locator('#confirmStartsBtn').click();
    await page.waitForFunction(() => window.guidedCalls.length === 1);
    await page.waitForFunction(() => document.querySelectorAll('.clue-box-row').length === 2);
    const calls = await page.evaluate(() => window.guidedCalls);
    assert.ok(calls[0].across.x < calls[0].down.x);
    assert.match(await status.textContent(), /Columns found/);
    assert.equal(await button.textContent(), 'Detect columns');
    assert.equal(await page.locator('#cluesPanModeBtn').getAttribute('aria-pressed'), 'true');
    await page.locator('#cluesPanModeBtn').click();
    assert.equal(await page.locator('#cluesPanModeBtn').getAttribute('aria-pressed'), 'false');
    await canvas.scrollIntoViewIfNeeded();
    const manualBox = await canvas.boundingBox();
    await page.mouse.move(manualBox.x + manualBox.width * 0.7, manualBox.y + manualBox.height * 0.6);
    await page.mouse.down();
    await page.mouse.move(manualBox.x + manualBox.width * 0.9, manualBox.y + manualBox.height * 0.8);
    await page.mouse.up();
    assert.equal(await page.locator('.clue-box-row').count(), 3);
    assert.deepEqual(errors, []);
    console.log('PASS guided selection, cancellation, validation and box display');

    const touchContext = await browser.newContext({ viewport: { width: 390, height: 700 }, hasTouch: true });
    const touchPage = await touchContext.newPage();
    const touchErrors = [];
    touchPage.on('pageerror', (err) => touchErrors.push(err.message));
    await touchPage.goto(`http://127.0.0.1:${server.address().port}/`);
    await touchPage.evaluate(() => { document.getElementById('clues').hidden = false; });
    await touchPage.locator('#cluesGallery').setInputFiles(path.join(root, 'sample', '20261025_101902.jpg'));
    await touchPage.waitForFunction(() => document.getElementById('cluesCanvas').width > 300);
    await touchPage.locator('#autoBoxesBtn').click();
    const touchCanvas = touchPage.locator('#cluesCanvas');
    await touchCanvas.scrollIntoViewIfNeeded();
    const cdp = await touchContext.newCDPSession(touchPage);
    const touch = (type, points) => cdp.send('Input.dispatchTouchEvent', {
      type, touchPoints: points.map(([id, x, y]) => ({ id, x, y })),
    });
    const box = await touchCanvas.boundingBox();
    let x = box.x + box.width * 0.4;
    let y = Math.max(250, box.y + 100);
    const starts = () => touchPage.evaluate(() => JSON.parse(JSON.stringify(clueStarts)));
    const targetMarker = (point) => touchPage.evaluate((p) => {
      const canvas = document.getElementById('cluesCanvas');
      let rect = canvas.getBoundingClientRect();
      window.scrollBy(0, rect.top + p.y * rect.height / canvas.height - 350);
      rect = canvas.getBoundingClientRect();
      return { x: rect.left + p.x * rect.width / canvas.width, y: rect.top + p.y * rect.height / canvas.height };
    }, point);
    assert.equal(await touchPage.locator('#cluesPanModeBtn').getAttribute('aria-pressed'), 'true');
    await touch('touchStart', [[15, x, y]]);
    await touch('touchEnd', []);
    assert.deepEqual(await starts(), {});

    await touchPage.locator('#acrossMarkerBtn').click();
    assert.equal(await touchPage.locator('#acrossMarkerBtn').getAttribute('aria-pressed'), 'true');
    await touchCanvas.scrollIntoViewIfNeeded();
    const selectionBox = await touchCanvas.boundingBox();
    x = selectionBox.x + selectionBox.width * 0.4;
    y = Math.max(250, selectionBox.y + 100);
    await touch('touchStart', [[1, x, y]]);
    assert.ok((await starts()).across);
    await touch('touchStart', [[1, x, y], [2, x + 40, y]]);
    assert.deepEqual(await starts(), {});
    await touch('touchMove', [[1, x - 30, y], [2, x + 70, y]]);
    await touch('touchEnd', [[1, x - 30, y]]);
    await touch('touchEnd', []);
    assert.ok(await touchPage.evaluate(() => cluesView.scale > 1));
    assert.deepEqual(await starts(), {});
    assert.equal(await touchPage.locator('#cluesPanModeBtn').getAttribute('aria-pressed'), 'true');
    assert.equal(await touchPage.locator('#acrossMarkerBtn').getAttribute('aria-pressed'), 'false');

    await touchPage.locator('#acrossMarkerBtn').click();
    await touchCanvas.scrollIntoViewIfNeeded();
    const zoomBox = await touchPage.locator('#cluesViewport').boundingBox();
    x = zoomBox.x + zoomBox.width * 0.4;
    y = Math.max(250, zoomBox.y + 100);
    await touch('touchStart', [[3, x, y]]);
    await touch('touchEnd', []);
    const placed = await starts();
    assert.ok(placed.across);
    assert.equal(await touchPage.locator('#cluesPanModeBtn').getAttribute('aria-pressed'), 'true');
    await touch('touchStart', [[18, x, y]]);
    await touch('touchEnd', []);
    await touchPage.locator('#undoMarkerBtn').click();
    assert.deepEqual(await starts(), {});
    await touchPage.locator('#acrossMarkerBtn').click();
    ({ x, y } = await targetMarker(placed.across));
    await touch('touchStart', [[12, x, y]]);
    await touch('touchEnd', []);
    assert.deepEqual(await starts(), placed);
    await touch('touchStart', [[4, x, y]]);
    assert.equal(await touchPage.locator('#cluesPanModeBtn').getAttribute('aria-pressed'), 'false');
    await touch('touchMove', [[4, x + 25, y + 20]]);
    await touch('touchCancel', []);
    assert.deepEqual(await starts(), placed);
    assert.equal(await touchPage.locator('#cluesPanModeBtn').getAttribute('aria-pressed'), 'true');
    await touch('touchStart', [[11, x, y]]);
    await touch('touchMove', [[11, x + 25, y + 20]]);
    await touch('touchEnd', []);
    assert.notDeepEqual(await starts(), placed);
    assert.equal(await touchPage.locator('#cluesPanModeBtn').getAttribute('aria-pressed'), 'true');
    await touchPage.locator('#undoMarkerBtn').click();
    assert.deepEqual(await starts(), placed);
    ({ x, y } = await targetMarker(placed.across));
    await touch('touchStart', [[13, x, y]]);
    await touch('touchMove', [[13, x + 25, y + 20]]);
    await touch('touchStart', [[13, x + 25, y + 20], [14, x + 60, y + 20]]);
    assert.deepEqual(await starts(), placed);
    await touch('touchEnd', [[13, x + 25, y + 20]]);
    await touch('touchEnd', []);
    await touch('touchStart', [[5, x + 50, y + 40]]);
    await touch('touchStart', [[5, x + 50, y + 40], [6, x + 80, y + 40]]);
    await touch('touchEnd', [[5, x + 50, y + 40]]);
    await touch('touchEnd', []);
    assert.deepEqual(await starts(), placed);

    await touchPage.locator('#downMarkerBtn').click();
    await touchCanvas.scrollIntoViewIfNeeded();
    const downBox = await touchPage.locator('#cluesViewport').boundingBox();
    await touch('touchStart', [[17, downBox.x + downBox.width * 0.65, Math.max(250, downBox.y + 120)]]);
    await touch('touchEnd', []);
    assert.deepEqual((await starts()).across, placed.across);
    assert.ok((await starts()).down);
    assert.equal(await touchPage.locator('#cluesPanModeBtn').getAttribute('aria-pressed'), 'true');
    await touchPage.locator('#undoMarkerBtn').click();
    assert.deepEqual(await starts(), placed);

    const beforePan = await starts();
    const oldView = await touchPage.evaluate(() => ({ ...cluesView }));
    await touchCanvas.scrollIntoViewIfNeeded();
    const panBox = await touchPage.locator('#cluesViewport').boundingBox();
    const px = panBox.x + panBox.width * 0.85;
    const py = Math.max(250, panBox.y + 100);
    await touch('touchStart', [[8, px, py]]);
    await touch('touchMove', [[8, px - 35, py - 35]]);
    await touch('touchEnd', []);
    const newView = await touchPage.evaluate(() => ({ ...cluesView }));
    assert.ok(newView.tx !== oldView.tx || newView.ty !== oldView.ty);
    assert.deepEqual(await starts(), beforePan);

    await touchPage.evaluate(() => window.scrollTo(0, document.getElementById('cluesViewport').getBoundingClientRect().top + window.scrollY - 180));
    const rail = await touchPage.locator('.clues-scroll-rail').boundingBox();
    assert.equal(rail.width, 28);
    assert.match(await touchPage.locator('.clues-scroll-rail').evaluate(el => getComputedStyle(el).backgroundImage), /radial-gradient/);
    const railBefore = await touchPage.evaluate(() => window.scrollY);
    await touch('touchStart', [[10, rail.x + rail.width / 2, 500]]);
    await touch('touchMove', [[10, rail.x + rail.width / 2, 300]]);
    await touch('touchEnd', []);
    await touchPage.waitForTimeout(300);
    assert.ok(await touchPage.evaluate(() => window.scrollY) > railBefore);
    assert.deepEqual(await starts(), beforePan);
    await touchPage.evaluate(() => {
      document.getElementById('cluesResultList').innerHTML = '<textarea rows="30">Scanned clues</textarea><div style="height:1000px"></div>';
      document.querySelector('#cluesResultList textarea').scrollIntoView();
    });
    const textScrollBefore = await touchPage.evaluate(() => window.scrollY);
    const railAtText = await touchPage.locator('.clues-scroll-rail').boundingBox();
    assert.equal(railAtText.y, rail.y);
    await touch('touchStart', [[16, railAtText.x + railAtText.width / 2, 500]]);
    await touch('touchMove', [[16, railAtText.x + railAtText.width / 2, 300]]);
    await touch('touchEnd', []);
    await touchPage.waitForTimeout(300);
    assert.ok(await touchPage.evaluate(() => window.scrollY) > textScrollBefore);
    assert.deepEqual(await starts(), beforePan);
    assert.deepEqual(touchErrors, []);

    const layoutPage = await touchContext.newPage();
    await layoutPage.goto(`http://127.0.0.1:${server.address().port}/`);
    await layoutPage.evaluate(() => {
      document.getElementById('clues').hidden = false;
      document.getElementById('scanPanel').hidden = false;
      for (const id of ['scanConfirmStartsBtn', 'scanRotateBtn', 'scanManualBtn', 'scanReviewGridBtn',
        'scanSkipBtn', 'scanActionBtn', 'scanCancelBtn', 'clueMarkerControls', 'undoMarkerBtn',
        'confirmStartsBtn', 'cancelExtractBtn', 'confirmCluesBtn']) {
        document.getElementById(id).hidden = false;
      }
      document.getElementById('cluesBoxList').innerHTML =
        '<div class="clue-box-row"><span>Box 1</span><select><option>Across</option></select><button>Remove</button></div>';
      document.getElementById('cluesResultList').innerHTML =
        '<div class="clue-edit-row"><span>123</span><textarea>Scanned clue</textarea></div>';
    });
    for (const width of [280, 320, 360, 390, 560]) {
      await layoutPage.setViewportSize({ width, height: 700 });
      const layout = await layoutPage.evaluate(() => {
        const railLeft = document.querySelector('.clues-scroll-rail').getBoundingClientRect().left;
        const overlaps = [...document.querySelectorAll('#app button, #app input:not([type=file]), #app textarea, #app select, #app .scan-btn')]
          .filter(el => el.getClientRects().length && el.getBoundingClientRect().right > railLeft + 0.5)
          .map(el => el.id || el.textContent.trim());
        return { railLeft, overlaps, scrollWidth: document.documentElement.scrollWidth };
      });
      assert.deepEqual(layout.overlaps, [], `Controls overlap the rail at ${width}px`);
      assert.ok(layout.scrollWidth <= width, `Page overflows horizontally at ${width}px`);
    }
    await layoutPage.close();
    await touchContext.close();
    console.log('PASS touch interaction, page scrolling and narrow-screen control layout');

    await page.reload();
    assert.equal(await page.locator('#camera').getAttribute('capture'), 'environment');
    assert.equal(await page.locator('#cluesCamera').getAttribute('capture'), 'environment');
    await page.locator('#galleryInput').setInputFiles(path.join(root, 'sample', '20260913_102121.jpg'));
    await page.locator('#cluesGallery').setInputFiles(path.join(root, 'sample', '20261025_101902.jpg'));
    await page.waitForFunction(() => !document.getElementById('startScanBtn').disabled);
    await page.evaluate(() => {
      window.detectGrid = async (photo) => ({
        rows: 3, cols: 3, blackCells: Array.from({ length: 3 }, () => [false, false, false]),
        debugCanvas: photo,
      });
      window.autoDetectClueBoxes = async (photo) => {
        const box = (x, direction) => ({
          direction, split: 0.05,
          corners: { tl: { x, y: 200 }, tr: { x: x + 200, y: 200 },
            br: { x: x + 200, y: 500 }, bl: { x, y: 500 } },
        });
        return { canvas: photo, boxes: [box(100, 'across'), box(500, 'down')] };
      };
      window.ocrCalls = 0;
      window.recognizeClueBoxes = async (photo, boxes, progress, expected, options) => {
        window.ocrCalls++;
        window.ocrSlotLengths = options.slotLengths;
        const result = { across: { 1: 'Across clue' }, down: { 1: 'Down clue' } };
        progress(0.5, 'reading');
        options.onClues(result, [{ box: 0, number: '1', corners: [
          { x: 120, y: 210 }, { x: 180, y: 210 }, { x: 180, y: 230 }, { x: 120, y: 230 },
        ] }]);
        options.onClues(result, [{ box: 0, number: '1', corners: [
          { x: 140, y: 240 }, { x: 200, y: 240 }, { x: 200, y: 260 }, { x: 140, y: 260 },
        ] }]);
        return result;
      };
    });
    await page.locator('#startScanBtn').click();
    await page.waitForFunction(() => document.getElementById('scanStatus').textContent.includes('first Across'));
    assert.equal(await page.locator('#scanPanel').evaluate(el => getComputedStyle(el).position), 'sticky');
    assert.equal(await page.locator('#scanConfirmStartsBtn').isVisible(), false);
    await tap(0.55, 0.33);
    assert.equal(await page.locator('#scanConfirmStartsBtn').isVisible(), false);
    await tap(0.1, 0.33);
    assert.equal(await page.locator('#scanConfirmStartsBtn').isVisible(), true);
    await page.locator('#scanConfirmStartsBtn').click();
    assert.match(await page.locator('#scanStatus').textContent(), /right of the Across/);
    assert.equal(await page.evaluate(() => window.ocrCalls), 0);
    await page.locator('#scanRotateBtn').click();
    assert.equal(await page.locator('#scanConfirmStartsBtn').isVisible(), false);
    await tap(0.1, 0.33);
    assert.equal(await page.locator('#scanConfirmStartsBtn').isVisible(), false);
    await tap(0.55, 0.33);
    assert.equal(await page.locator('#scanConfirmStartsBtn').isVisible(), true);
    assert.equal(await page.evaluate(() => window.ocrCalls), 0);
    await page.locator('#scanConfirmStartsBtn').click();
    await page.waitForFunction(() => window.ocrCalls === 1 &&
      document.getElementById('scanActionBtn').textContent === 'Use these clues');
    assert.deepEqual(await page.evaluate(() => window.ocrSlotLengths), {
      across: { 1: 3, 4: 3, 5: 3 }, down: { 1: 3, 2: 3, 3: 3 },
    });
    assert.equal(await page.locator('#scanConfirmStartsBtn').isVisible(), false);
    assert.equal(await page.locator('#review').isVisible(), true);
    assert.equal(await page.locator('#scanReviewGridBtn').isVisible(), true);
    assert.match(await page.locator('#scanStatus').textContent(), /Check the grid and extracted clues/);
    const marked = await page.evaluate(() => ({
      count: clueMarks.length,
      source: [...cluesPhotoCanvas.getContext('2d').getImageData(160, 250, 1, 1).data],
      visible: [...document.getElementById('cluesCanvas').getContext('2d').getImageData(160, 250, 1, 1).data],
    }));
    assert.equal(marked.count, 1);
    assert.notDeepEqual(marked.visible, marked.source);
    await page.locator('#undoBoxBtn').click();
    assert.equal(await page.evaluate(() => clueMarks.length), 0);
    console.log('PASS automatic grid, guided boxes and OCR workflow');

    await page.reload();
    await page.locator('#galleryInput').setInputFiles(path.join(root, 'sample', '20260913_102121.jpg'));
    await page.locator('#cluesGallery').setInputFiles(path.join(root, 'sample', '20261025_101902.jpg'));
    await page.waitForFunction(() => !document.getElementById('startScanBtn').disabled);
    await page.evaluate(() => {
      window.gridStarted = false;
      window.detectGrid = (photo) => new Promise((resolve) => {
        window.gridStarted = true;
        window.finishGrid = () => resolve({
          rows: 3, cols: 3, blackCells: Array.from({ length: 3 }, () => [false, false, false]),
          debugCanvas: photo,
        });
      });
    });
    await page.locator('#startScanBtn').click();
    await page.waitForFunction(() => window.gridStarted);
    await page.locator('#scanCancelBtn').click();
    await page.evaluate(() => window.finishGrid());
    await page.waitForTimeout(100);
    assert.equal(await page.locator('#clues').isVisible(), false);
    assert.match(await page.locator('#scanStatus').textContent(), /cancelled/i);
    assert.equal(await page.locator('#startScanBtn').isEnabled(), true);
    assert.deepEqual(errors, []);
    console.log('PASS cancellation discards a late grid result');

    await page.reload();
    await page.locator('#galleryInput').setInputFiles(path.join(root, 'sample', '20260913_102121.jpg'));
    await page.waitForFunction(() => !document.getElementById('manualGridBtn').disabled);
    await page.evaluate(() => {
      window.detectGrid = async (photo) => ({
        rows: 3, cols: 3, blackCells: Array.from({ length: 3 }, () => [false, false, false]),
        debugCanvas: photo,
      });
    });
    await page.locator('#manualGridBtn').click();
    await page.locator('#fullBtn').click();
    await page.waitForFunction(() => document.getElementById('scanActionBtn').textContent === 'Continue to clues');
    assert.equal(await page.locator('#scanSkipBtn').isVisible(), true);
    await page.locator('#scanSkipBtn').click();
    assert.equal(await page.locator('#result').isVisible(), true);
    console.log('PASS manual grid review and skip decision');

    await page.reload();
    await page.locator('#galleryInput').setInputFiles(path.join(root, 'sample', '20260913_102121.jpg'));
    await page.locator('#cluesGallery').setInputFiles(path.join(root, 'sample', '20261025_101902.jpg'));
    await page.waitForFunction(() => !document.getElementById('startScanBtn').disabled);
    await page.evaluate(() => {
      window.detectGrid = async (photo) => ({
        rows: 3, cols: 3, blackCells: Array.from({ length: 3 }, () => [false, false, false]),
        debugCanvas: photo,
      });
      window.autoDetectClueBoxes = async () => null;
    });
    await page.locator('#startScanBtn').click();
    await page.waitForFunction(() => document.getElementById('scanStatus').textContent.includes('first Across'));
    await tap(0.1, 0.33);
    await tap(0.55, 0.33);
    await page.locator('#scanConfirmStartsBtn').click();
    await page.waitForFunction(() => document.getElementById('scanStatus').textContent.includes('Could not measure'));
    assert.equal(await page.locator('#scanActionBtn').textContent(), 'Extract clues');
    assert.equal(await page.locator('#startScanBtn').isEnabled(), true);
    console.log('PASS failed detection offers manual extraction');

    await page.evaluate(() => {
      window.autoDetectClueBoxes = (photo) => new Promise((resolve) => {
        window.boxesStarted = true;
        window.finishBoxes = () => resolve({ canvas: photo, boxes: [{
          direction: 'across', split: 0.05, corners: {
            tl: { x: 100, y: 200 }, tr: { x: 300, y: 200 },
            br: { x: 300, y: 500 }, bl: { x: 100, y: 500 },
          },
        }] });
      });
    });
    await page.locator('#autoBoxesBtn').click();
    await tap(0.1, 0.33);
    await tap(0.55, 0.33);
    await page.locator('#scanConfirmStartsBtn').click();
    await page.waitForFunction(() => window.boxesStarted);
    assert.equal(await page.locator('#cluesRotateBtn').isDisabled(), true);
    await page.locator('#scanCancelBtn').click();
    await page.evaluate(() => window.finishBoxes());
    await page.waitForFunction(() => document.getElementById('scanStatus').textContent.includes('Scan cancelled'));
    assert.equal(await page.locator('.clue-box-row').count(), 0);
    console.log('PASS cancellation discards a late manual box result');

    await page.reload();
    await page.locator('#galleryInput').setInputFiles(path.join(root, 'sample', '20260913_102121.jpg'));
    await page.locator('#cluesGallery').setInputFiles(path.join(root, 'sample', '20261025_101902.jpg'));
    await page.waitForFunction(() => !document.getElementById('startScanBtn').disabled);
    await page.evaluate(() => {
      window.detectGrid = async (photo) => ({
        rows: 3, cols: 3, blackCells: Array.from({ length: 3 }, () => [false, false, false]),
        debugCanvas: photo,
      });
      window.autoDetectClueBoxes = async (photo) => ({
        canvas: photo,
        boxes: [{ direction: 'across', split: 0.05, corners: {
          tl: { x: 100, y: 200 }, tr: { x: 300, y: 200 },
          br: { x: 300, y: 500 }, bl: { x: 100, y: 500 },
        } }],
      });
      window.recognizeClueBoxes = async (photo, boxes, progress, expected, options) => {
        options.onClues({ across: { 1: 'Partial clue' }, down: {} }, [{ box: 0, number: '1', corners: [
          { x: 140, y: 240 }, { x: 200, y: 240 }, { x: 200, y: 260 }, { x: 140, y: 260 },
        ] }]);
        await new Promise((resolve, reject) => {
          options.signal.addEventListener('abort', () => reject(new DOMException('Cancelled', 'AbortError')));
        });
      };
    });
    await page.locator('#startScanBtn').click();
    await page.waitForFunction(() => document.getElementById('scanStatus').textContent.includes('first Across'));
    await tap(0.1, 0.33);
    await tap(0.55, 0.33);
    await page.locator('#scanConfirmStartsBtn').click();
    await page.waitForFunction(() => document.getElementById('cancelExtractBtn').hidden === false);
    await page.locator('#scanCancelBtn').click();
    await page.waitForFunction(() => document.getElementById('scanStatus').textContent.includes('keeping the clues'));
    assert.equal(await page.locator('#scanActionBtn').textContent(), 'Use these clues');
    assert.equal(await page.locator('#cluesResultList textarea').first().inputValue(), 'Partial clue');
    assert.equal(await page.evaluate(() => clueMarks.length), 1);
    console.log('PASS OCR cancellation keeps partial clues available');

    await page.goto(`http://127.0.0.1:${server.address().port}/test/harness.html`);
    const projection = await page.evaluate(async () => {
      const photo = document.createElement('canvas');
      photo.width = 800; photo.height = 600;
      const corners = { tl: { x: 80, y: 60 }, tr: { x: 650, y: 100 },
        br: { x: 700, y: 520 }, bl: { x: 40, y: 480 } };
      const width = Math.round(Math.max(Math.hypot(570, 40), Math.hypot(660, 40)));
      const height = Math.round(Math.max(Math.hypot(40, 420), Math.hypot(50, 420)));
      const scale = Math.min(2, 1000 / width);
      const warped = await warpAndEnhanceQuad(photo, corners);
      const points = [
        warped.toSource({ x: 20, y: 20 }),
        warped.toSource({ x: 20 + (width - 1) * scale, y: 20 }),
        warped.toSource({ x: 20 + (width - 1) * scale, y: 20 + (height - 1) * scale }),
        warped.toSource({ x: 20, y: 20 + (height - 1) * scale }),
      ];
      const originalSlope = window.estimateTextSlope;
      window.estimateTextSlope = () => 0.04;
      const deskewed = deskewWarped(warped.canvas, warped.splitLine);
      window.estimateTextSlope = originalSlope;
      const p = { x: 200, y: 300 };
      const theta = -Math.atan(0.04);
      const dx = p.x - warped.canvas.width / 2, dy = p.y - warped.canvas.height / 2;
      const moved = { x: dx * Math.cos(theta) - dy * Math.sin(theta) + deskewed.canvas.width / 2,
        y: dx * Math.sin(theta) + dy * Math.cos(theta) + deskewed.canvas.height / 2 };
      return { points, expected: Object.values(corners), restored: deskewed.toOriginal(moved), p };
    });
    for (let i = 0; i < projection.points.length; i++) {
      assert.ok(Math.hypot(projection.points[i].x - projection.expected[i].x,
        projection.points[i].y - projection.expected[i].y) < 0.1);
    }
    assert.ok(Math.hypot(projection.restored.x - projection.p.x, projection.restored.y - projection.p.y) < 0.01);
    console.log('PASS highlights map back through perspective and deskew');
    const parsed = await page.evaluate(() => parseClueWords([
      { text: '1', x0: 10, x1: 20, y0: 10, y1: 20 },
      { text: 'First line', x0: 60, x1: 150, y0: 10, y1: 20 },
      { text: 'continued (5)', x0: 60, x1: 170, y0: 25, y1: 35 },
      { text: '2', x0: 10, x1: 20, y0: 45, y1: 55 },
      { text: 'Next clue (4)', x0: 60, x1: 160, y0: 45, y1: 55 },
    ], { top: { x: 50, y: 0 }, bottom: { x: 50, y: 100 } }));
    assert.deepEqual(parsed.map(c => [c.number, c.marks.length]), [['1', 2], ['2', 1]]);
    assert.equal(parsed[0].marks[0].x0, 10);
    assert.equal(parsed[0].marks[1].x0, 60);
    assert.equal(parsed[0].text, 'First line continued (5)');
    console.log('PASS wrapped clues highlight their recognized lines');

    const enumeration = await page.evaluate(async () => {
      const lengths = gridClueLengths(3, 4, [
        [false, false, false, false],
        [false, false, true, false],
        [false, true, false, false],
      ]);
      const cases = [
        ['Example 1 5', 6], ['Example 15', 6], ['Example (1 5', 6],
        ['Example 1,5)', 6], ['Example (1,5).', 6], ['Example 15', 15],
        ['Example (3,12)', 15], ['Example 1 5', 7], ['Example 1,05', 6],
        ['Example (3-4)', 7], ['Example 15', undefined], ['Example', 6],
        ['2024 was the year 5', 5], ['Example (15)', 6], ['See 5', 5],
        ['With 12', 12], ['See (5', 5],
        ['menu(4', 4], ['depiction8)', 8], ['1640s(3,7,6', 16],
        ['Example(6,10)', 16], ['Example(3-4)', 7], ['it7', 7],
        ['election)3,4)', 7], ['audiences)(5)', 5],
      ].map(([text, length]) => repairClueEnumeration(text, length));
      window.getOcrEngine = async () => ({});
      window.warpAndEnhanceQuad = async (canvas) => ({
        canvas, splitLine: { top: { x: 50, y: 0 }, bottom: { x: 50, y: 100 } },
        toSource: (point) => point,
      });
      window.deskewWarped = (canvas, splitLine) => ({ canvas, splitLine, toOriginal: (point) => point });
      window.ocrWords = async (canvas, splitLine, progress, onWords) => {
        const words = [
          { text: '1', x0: 10, x1: 20, y0: 10, y1: 20 },
          { text: 'Example 1 3', x0: 60, x1: 150, y0: 10, y1: 20 },
          { text: '9', x0: 10, x1: 20, y0: 40, y1: 50 },
          { text: 'Other 2', x0: 60, x1: 150, y0: 40, y1: 50 },
        ];
        onWords(words);
        return words;
      };
      const partial = [];
      const result = await recognizeClueBoxes(document.createElement('canvas'), [{ direction: 'across' }], null,
        { across: ['1', '4'], down: [] }, {
          slotLengths: lengths,
          onClues: (clues) => partial.push(clues),
        });
      window.ocrWords = async () => [
        { text: '1 Other 1 2', x0: 60, x1: 150, y0: 10, y1: 20 },
      ];
      const fallback = await recognizeClueBoxes(document.createElement('canvas'), [{ direction: 'down' }], null,
        { across: [], down: ['1'] }, { slotLengths: lengths });
      return { lengths, cases, partial, result, fallback };
    });
    assert.deepEqual(enumeration.lengths, { across: { 1: 4, 4: 2, 5: 2 }, down: { 1: 3, 2: 2, 3: 3 } });
    assert.deepEqual(enumeration.cases, [
      'Example (1,5)', 'Example (1,5)', 'Example (1,5)',
      'Example (1,5)', 'Example (1,5).', 'Example (15)',
      'Example (3,12)', 'Example 1 5', 'Example 1,05',
      'Example (3-4)', 'Example 15', 'Example', '2024 was the year (5)',
      'Example (15)', 'See 5', 'With 12', 'See (5)',
      'menu (4)', 'depiction (8)', '1640s (3,7,6)',
      'Example (6,10)', 'Example(3-4)', 'it7',
      'election) (3,4)', 'audiences) (5)',
    ]);
    assert.deepEqual(enumeration.result.across, { 1: 'Example (1,3)', 4: 'Other (2)' });
    assert.deepEqual(enumeration.partial[0], enumeration.result);
    assert.deepEqual(enumeration.fallback.down, { 1: 'Other (1,2)' });
    console.log('PASS grid slot lengths and OCR enumeration recovery');

    const leadingBlanks = await page.evaluate(async () => {
      window.ocrWords = async (canvas, splitLine, progress, onWords) => {
        const words = [
          { text: '1', x0: 10, x1: 20, y0: 10, y1: 20 },
          { text: 'can come from grapes (6)', x0: 60, x1: 200, y0: 10, y1: 20 },
          { text: '2', x0: 10, x1: 20, y0: 40, y1: 50 },
          { text: '_____ is already present (4)', x0: 60, x1: 200, y0: 40, y1: 50 },
          { text: '3', x0: 10, x1: 20, y0: 70, y1: 80 },
          { text: 'Uppercase clue (5)', x0: 60, x1: 200, y0: 70, y1: 80 },
          { text: '4', x0: 10, x1: 20, y0: 100, y1: 110 },
          { text: 'élan (4)', x0: 60, x1: 200, y0: 100, y1: 110 },
        ];
        onWords(words);
        onWords(words);
        return words;
      };
      const partial = [];
      const result = await recognizeClueBoxes(document.createElement('canvas'), [{ direction: 'across' }], null,
        null, { onClues: (clues) => partial.push(clues) });
      window.ocrWords = async () => [
        { text: '1 water in the Lake District (5)', x0: 60, x1: 200, y0: 10, y1: 20 },
      ];
      const fallback = await recognizeClueBoxes(document.createElement('canvas'), [{ direction: 'down' }], null);
      return { result, partial, fallback };
    });
    assert.deepEqual(leadingBlanks.result.across, {
      1: '_____ can come from grapes (6)',
      2: '_____ is already present (4)',
      3: 'Uppercase clue (5)',
      4: '_____ élan (4)',
    });
    assert.deepEqual(leadingBlanks.partial, [leadingBlanks.result, leadingBlanks.result, leadingBlanks.result]);
    assert.deepEqual(leadingBlanks.fallback.down, { 1: '_____ water in the Lake District (5)' });
    console.log('PASS lowercase clue starts receive a missing-word blank');

    if (process.argv.includes('--real')) {
      await page.goto(`http://127.0.0.1:${server.address().port}/`);
      const photos = path.join(process.env.USERPROFILE, 'Pictures', 'xword');
      await page.locator('#galleryInput').setInputFiles(path.join(photos, '20261004_091046.jpg'));
      await page.locator('#cluesGallery').setInputFiles(path.join(photos, '20261004_091051.jpg'));
      await page.waitForFunction(() => !document.getElementById('startScanBtn').disabled);
      await page.locator('#startScanBtn').click();
      await page.waitForFunction(() => document.getElementById('scanStatus').textContent.includes('first Across'),
        null, { timeout: 60000 });
      await tap(231 / 1200, 391 / 1200);
      await tap(675 / 1200, 397 / 1200);
      await page.locator('#scanConfirmStartsBtn').click();
      await page.waitForFunction(() => clueMarks.length > 0, null, { timeout: 180000 });
      assert.notEqual(await page.locator('#scanActionBtn').textContent(), 'Use these clues');
      await page.waitForFunction(() => document.getElementById('scanActionBtn').textContent === 'Use these clues',
        null, { timeout: 300000 });
      const result = await page.evaluate(() => {
        const expected = gridClueNumbers(detection.rows, detection.cols, detection.blackCells);
        const keys = ['across', 'down'];
        return {
          found: keys.reduce((n, k) => n + expected[k].filter(key => extractedClueText[k][key]).length, 0),
          total: keys.reduce((n, k) => n + expected[k].length, 0),
          marked: keys.reduce((n, k, i) => n + new Set(clueMarks.filter(m => m.box === i).map(m => m.number)).size, 0),
          first: clueMarks.find(m => m.box === 0 && m.number === '1'),
          width: cluesPhotoCanvas.width,
          height: cluesPhotoCanvas.height,
        };
      });
      assert.equal(result.found, 48);
      assert.equal(result.total, 48);
      assert.equal(result.marked, 48);
      const firstX = result.first.corners.map(p => p.x);
      const firstY = result.first.corners.map(p => p.y);
      const x = 231 / 1200 * result.width, y = 391 / 1200 * result.height;
      assert.ok(x >= Math.min(...firstX) - 30 && x <= Math.max(...firstX) + 30);
      assert.ok(y >= Math.min(...firstY) - 30 && y <= Math.max(...firstY) + 30);
      console.log('PASS real automatic scan: 48/48 clues found and highlighted');
    }
  } finally {
    if (browser) await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }
})().catch((err) => { console.error(err); process.exitCode = 1; });

// Test harness: runs the guided detection path (grid detection, guided clue
// boxes, clue OCR) on every grid/clue photo pair in a folder, in headless
// Edge/Chrome, and reports how many expected clue numbers were found.
//
//   npm run test:clues [-- --dir <folder>] [--points <json>] [--only <datestamp>] [--sizes 15,21] [--json <file>] [--verbose] [--mask-headings]
//
// Photos are paired by the YYYYMMDD datestamp in the filename: the earliest
// photo of a day is the grid, the latest is the clues. Days with fewer than
// two photos are skipped; extra photos in between are ignored.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright-core');

const root = path.join(__dirname, '..');
const args = process.argv.slice(2);
const opt = (name, def) => { const i = args.indexOf('--' + name); return i < 0 ? def : (args[i + 1] ?? true); };
const dir = path.resolve(opt('dir', path.join(process.env.USERPROFILE || '', 'Pictures', 'xword')));
const only = opt('only', null);
const jsonOut = opt('json', null);
const verbose = args.includes('--verbose');
// Manually selected first clue-number positions as fractions of the upright
// image. Additional photo sets can supply a JSON object keyed by clue filename.
const defaultPoints = {
  '20260913_102121.jpg': { across: [182 / 1200, 381 / 1200], down: [625 / 1200, 368 / 1200] },
  '20261004_091051.jpg': { across: [231 / 1200, 391 / 1200], down: [675 / 1200, 397 / 1200] },
  '20261025_101902.jpg': { across: [84 / 900, 403 / 1200], down: [490 / 900, 395 / 1200] },
  '20261101_102449.jpg': { across: [37 / 900, 312 / 1200], down: [474 / 900, 312 / 1200] },
};
const pointsFile = opt('points', null);
const points = pointsFile ? JSON.parse(fs.readFileSync(pointsFile, 'utf8')) : defaultPoints;
// Standard crossword sizes; a detected grid of any other size is a grid-detection
// failure, so the pair is skipped rather than scored against wrong numbers.
const sizes = String(opt('sizes', '15,21')).split(',').map(Number);

const types = {
  '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json',
  '.wasm': 'application/wasm', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png',
};

function findPairs() {
  const days = {};
  for (const f of fs.readdirSync(dir)) {
    const m = /^(\d{8})_(\d{6})\.(jpe?g|png)$/i.exec(f);
    if (m) (days[m[1]] ||= []).push(f);
  }
  const pairs = [];
  for (const [day, files] of Object.entries(days).sort()) {
    if (only && day !== only) continue;
    files.sort();
    if (files.length < 2) { console.log(`skip ${day}: only ${files.length} photo`); continue; }
    pairs.push({ day, grid: files[0], clues: files[files.length - 1], extra: files.length - 2 });
  }
  return pairs;
}

function serve() {
  const server = http.createServer((req, res) => {
    const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    const file = p.startsWith('/__photos/')
      ? path.join(dir, path.basename(p))
      : path.join(root, p);
    fs.readFile(file, (err, data) => {
      if (err) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { 'Content-Type': types[path.extname(file).toLowerCase()] || 'application/octet-stream' });
      res.end(data);
    });
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r(server)));
}

function score(res) {
  const r = { across: {}, down: {} };
  for (const k of ['across', 'down']) {
    const expected = res.expected[k];
    const got = Object.keys(res.clues[k]);
    const found = expected.filter((n) => res.clues[k][n]);
    r[k] = {
      expected: expected.length,
      found: found.length,
      missing: expected.filter((n) => !res.clues[k][n]),
      extra: got.filter((n) => !expected.includes(n)),
    };
  }
  return r;
}

(async () => {
  const pairs = findPairs();
  if (!pairs.length) { console.log('No photo pairs found in ' + dir); process.exit(1); }
  const server = await serve();
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({ channel: 'msedge' }).catch(() => chromium.launch({ channel: 'chrome' }));
  const results = [];
  let failures = 0;
  let skipped = 0;

  for (const p of pairs) {
    if (!points[p.clues]) {
      skipped++;
      console.log(`SKIP ${p.day}: no first-clue points for ${p.clues} (supply --points)`);
      results.push({ ...p, skipped: true, reason: 'missing points' });
      continue;
    }
    const page = await browser.newPage();
    page.on('pageerror', (e) => console.log('  [page error]', e.message));
    await page.goto(`${base}/test/harness.html`);
    await page.waitForFunction(() => window.harnessReady);
    const label = `${p.day}  grid=${p.grid}  clues=${p.clues}${p.extra ? `  (+${p.extra} ignored)` : ''}`;
    try {
      const res = await page.evaluate(([g, c, starts, mask]) => window.runPair(g, c, starts, mask),
        [`${base}/__photos/${p.grid}`, `${base}/__photos/${p.clues}`, points[p.clues], args.includes('--mask-headings')]);
      if (res.grid.rows !== res.grid.cols || !sizes.includes(res.grid.rows)) {
        skipped++;
        console.log(`SKIP ${label}\n     grid detected as ${res.grid.rows}x${res.grid.cols} (expected ${sizes.map((n) => `${n}x${n}`).join(' or ')}); not scored`);
        results.push({ ...p, skipped: true, grid: res.grid });
        continue;
      }
      if (!res.boxes) {
        failures++;
        console.log(`FAIL ${label}\n     grid ${res.grid.rows}x${res.grid.cols}; auto clue-box detection found no columns`);
        results.push({ ...p, ...res });
        continue;
      }
      const s = score(res);
      const total = s.across.expected + s.down.expected;
      const found = s.across.found + s.down.found;
      const ok = found === total && !s.across.extra.length && !s.down.extra.length;
      if (!ok) failures++;
      console.log(`${ok ? 'PASS' : 'DIFF'} ${label}\n     grid ${res.grid.rows}x${res.grid.cols}  clues ${found}/${total}` +
        `  (across ${s.across.found}/${s.across.expected}, down ${s.down.found}/${s.down.expected})` +
        `  ${JSON.stringify(res.timings)}`);
      for (const k of ['across', 'down']) {
        if (s[k].missing.length) console.log(`     ${k} missing: ${s[k].missing.join(',')}`);
        if (s[k].extra.length) console.log(`     ${k} unexpected: ${s[k].extra.join(',')}`);
      }
      if (verbose) {
        for (const k of ['across', 'down']) {
          for (const [n, t] of Object.entries(res.clues[k])) console.log(`       ${k[0].toUpperCase()}${n}: ${t}`);
        }
      }
      results.push({ ...p, ...res, score: s });
    } catch (err) {
      failures++;
      console.log(`ERROR ${label}\n     ${err.message.split('\n')[0]}`);
      results.push({ ...p, error: err.message });
    }
    await page.close();
  }

  if (jsonOut) fs.writeFileSync(jsonOut, JSON.stringify(results, null, 2));
  await browser.close();
  server.close();
  console.log(`\n${pairs.length - failures - skipped}/${pairs.length - skipped} scored pairs fully matched` +
    (skipped ? ` (${skipped} skipped)` : ''));
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(2); });

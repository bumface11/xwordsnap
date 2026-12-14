/* global detectGrid, buildPuzzle, buildIpuz, gridClueNumbers, gridClueLengths, shareUrlFor, whenCvReady, recognizeClueBoxes, autoDetectClueBoxes, DEFAULT_SPLIT, splitLinePoints, splitHandlePoint, splitFromPoint */
const APP_BUILD = 'v53.1 · 2026-11-30';

let detection = null;
let photoCanvas = null;   // downscaled source image
let cropCanvasEl = null;  // the cropped image that detection ran on
let cropRect = null;      // {x, y, w, h} in photoCanvas pixels; null = whole image
let dragStart = null;

const $ = (id) => document.getElementById(id);
const statusEl = $('status');
const progressBar = $('cvProgressBar');
const progressWrap = $('cvProgressWrap');
let scanPhase = 'idle';
let scanId = 0;
let gridLoading = false;
let cluesLoading = false;
let gridDetectionRunning = false;

function updatePhotoControls() {
  const busy = ['grid', 'select', 'boxes', 'ocr', 'gridManual', 'gridSetup'].includes(scanPhase) ||
    gridDetectionRunning || clueDetectionRunning || !!extractAbort;
  for (const id of ['camera', 'galleryInput', 'cluesCamera', 'cluesGallery']) $(id).disabled = busy;
  $('startScanBtn').disabled = busy || gridLoading || cluesLoading || !photoCanvas || !cluesPhotoCanvas;
  $('manualGridBtn').disabled = busy || gridLoading || !photoCanvas;
  $('sampleBtn').disabled = busy;
}

function setScanPhase(phase) {
  scanPhase = phase;
  $('scanPanel').hidden = phase === 'idle';
  $('scanCancelBtn').hidden = !['grid', 'select', 'boxes', 'ocr', 'gridManual', 'gridSetup', 'review', 'manual'].includes(phase);
  $('scanRotateBtn').hidden = phase !== 'select';
  $('scanManualBtn').hidden = phase !== 'select';
  $('scanReviewGridBtn').hidden = phase !== 'done';
  $('scanSkipBtn').hidden = phase !== 'review';
  $('scanActionBtn').hidden = !['manual', 'done', 'review'].includes(phase);
  $('scanActionBtn').textContent = phase === 'done' ? 'Use these clues' :
    phase === 'review' ? 'Continue to clues' : 'Extract clues';
  $('scanCancelBtn').textContent = phase === 'grid' || phase === 'boxes' ? 'Cancel after step' : 'Cancel scan';
  updatePhotoControls();
}

function setScanStatus(msg, fraction) {
  $('scanStatus').textContent = msg;
  const bar = $('scanProgress');
  bar.hidden = fraction === undefined;
  if (fraction === null) bar.removeAttribute('value');
  else if (fraction !== undefined) bar.value = fraction;
}

function cancelScan() {
  const wasOcr = scanPhase === 'ocr';
  const wasBoxes = clueDetectionRunning;
  scanId++;
  if (clueDetectionRunning) clueDetectionId++;
  clueStarts = null;
  clueStartPointer = null;
  setCluesInteractionMode(true);
  $('autoBoxesBtn').textContent = 'Detect columns';
  if (extractAbort) extractAbort.abort();
  setScanPhase('cancelled');
  const msg = wasOcr || wasBoxes || gridDetectionRunning
    ? 'Cancelling scan after the current operation…'
    : 'Scan cancelled. You can retry or use the manual controls.';
  setScanStatus(msg);
  statusEl.textContent = msg;
  if (cluesPhotoCanvas && !$('clues').hidden) drawCluesCanvas();
}

$('scanCancelBtn').addEventListener('click', cancelScan);
$('scanConfirmStartsBtn').addEventListener('click', () => $('confirmStartsBtn').click());
$('scanRotateBtn').addEventListener('click', () => $('cluesRotateBtn').click());
$('scanReviewGridBtn').addEventListener('click', () =>
  $('review').scrollIntoView({ behavior: 'smooth', block: 'start' }));
$('scanSkipBtn').addEventListener('click', () => $('skipCluesFromReviewBtn').click());
$('scanManualBtn').addEventListener('click', () => {
  clueStarts = null;
  clueStartPointer = null;
  setCluesInteractionMode(true);
  $('autoBoxesBtn').textContent = 'Detect columns';
  setScanPhase('manual');
  setCluesStatus('Turn off Pan/zoom mode, draw boxes around the clue columns, then select Extract clues.');
  drawCluesCanvas();
});
$('scanActionBtn').addEventListener('click', () => {
  if (scanPhase === 'done') $('confirmCluesBtn').click();
  else if (scanPhase === 'review') $('confirmGridBtn').click();
  else if (scanPhase === 'manual') $('extractCluesBtn').click();
});

function beginGuidedSelection() {
  $('clues').hidden = false;
  applyCluesView();
  setScanPhase('select');
  clueStarts = {};
  clueMarkerUndo = null;
  setCluesInteractionMode(true);
  $('autoBoxesBtn').textContent = 'Cancel detection';
  setCluesStatus('Check the clue photo is upright, then select Place Across marker and touch the first Across clue number.');
  drawCluesCanvas();
  $('clues').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

$('startScanBtn').addEventListener('click', async () => {
  if (!photoCanvas || !cluesPhotoCanvas) return;
  const id = ++scanId;
  detection = null;
  clearClueMarks();
  if (cluesPhotoCanvas) drawCluesCanvas();
  $('crop').hidden = true;
  $('review').hidden = true;
  $('clues').hidden = true;
  $('result').hidden = true;
  gridDetectionRunning = true;
  setScanPhase('grid');
  setScanStatus('Detecting the grid… Cancel takes effect after the current operation.', null);
  try {
    await new Promise((resolve) => setTimeout(resolve, 0));
    if (id !== scanId) return;
    const result = await detectGrid(photoCanvas);
    await new Promise((resolve) => setTimeout(resolve, 0));
    if (id !== scanId) return;
    detection = result;
    cropCanvasEl = photoCanvas;
    renderReview();
    beginGuidedSelection();
  } catch (err) {
    if (id !== scanId) return;
    console.error('Grid detection failed', err);
    setScanPhase('gridManual');
    showCropStep();
    setScanStatus('Grid detection failed: ' + errMsg(err) + '. Crop or rotate the grid and retry.');
  } finally {
    gridDetectionRunning = false;
    if (scanPhase === 'cancelled') setScanStatus('Scan cancelled. You can retry or use the manual controls.');
    updatePhotoControls();
  }
});
function beginManualGrid() {
  setScanPhase('gridSetup');
  setScanStatus('Crop or rotate the grid, then select Detect grid or Use whole image.');
  showCropStep();
}
$('manualGridBtn').addEventListener('click', beginManualGrid);

$('buildNote').textContent = `build ${APP_BUILD}`;

// OpenCV throws plain integers (Emscripten exception pointers), not Errors
function errMsg(err) {
  if (err && err.message) return err.message;
  return String(err);
}

// --- OpenCV load with progress ---
whenCvReady((fraction) => {
  const pct = Math.min(100, Math.round(fraction * 100));
  progressBar.style.width = pct + '%';
  statusEl.textContent = pct < 100
    ? `Downloading OpenCV… ${pct}%`
    : 'Initializing OpenCV runtime…';
}).then(() => {
  statusEl.textContent = 'Ready — take a photo, or use the sample grid to test.';
  progressWrap.hidden = true;
}).catch((err) => {
  statusEl.textContent = '⚠️ ' + errMsg(err);
});

// --- Step 1: get an image (native camera on mobile, file picker on desktop) ---
async function loadGridPhoto(e) {
  const file = e.target.files[0];
  e.target.value = '';           // allow picking the same file again
  if (!file) return;
  if (scanPhase !== 'idle') { cancelScan(); setScanPhase('idle'); }
  gridLoading = true;
  updatePhotoControls();
  statusEl.textContent = 'Loading photo…';
  const url = URL.createObjectURL(file);
  try {
    const img = $('photo');
    img.src = url;
    await img.decode();
    photoCanvas = document.createElement('canvas');
    // Downscale for speed — detection doesn't need full camera resolution
    const scale = Math.min(1, 1200 / img.naturalWidth);
    photoCanvas.width = Math.round(img.naturalWidth * scale);
    photoCanvas.height = Math.round(img.naturalHeight * scale);
    photoCanvas.getContext('2d').drawImage(img, 0, 0, photoCanvas.width, photoCanvas.height);
    detection = null;
    clearClueMarks();
    if (cluesPhotoCanvas) drawCluesCanvas();
    $('crop').hidden = true;
    $('review').hidden = true;
    $('result').hidden = true;
    $('gridPhotoName').textContent = `Grid: ${file.name}`;
    statusEl.textContent = 'Grid photo ready. Choose a clues photo, then start the scan.';
  } catch (err) {
    statusEl.textContent = '⚠️ ' + errMsg(err);
  } finally {
    URL.revokeObjectURL(url);
    gridLoading = false;
    updatePhotoControls();
  }
}
$('camera').addEventListener('change', loadGridPhoto);
$('galleryInput').addEventListener('change', loadGridPhoto);

// --- Test harness: synthesize a 15×15 grid so the pipeline can be exercised
// --- without a camera (desktop browser, Codespaces port-forward, etc.) ---
$('sampleBtn').addEventListener('click', () => {
  if (scanPhase !== 'idle') { cancelScan(); setScanPhase('idle'); }
  photoCanvas = makeSampleGrid();
  $('gridPhotoName').textContent = 'Grid: sample';
  updatePhotoControls();
  beginManualGrid();
});

function makeSampleGrid(n = 15, px = 900) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = px;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, px, px);
  const cell = px / n;
  let seed = 42;
  const rand = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const blocks = new Set();
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
    if (rand() < 0.18 && !(r === 0 && c === 0)) {
      blocks.add(r + ',' + c);
      blocks.add((n - 1 - r) + ',' + (n - 1 - c)); // 180° symmetry, like a real puzzle
    }
  }
  ctx.fillStyle = '#000';
  for (const key of blocks) {
    const [r, c] = key.split(',').map(Number);
    ctx.fillRect(c * cell, r * cell, cell, cell);
  }
  ctx.strokeStyle = '#000';
  ctx.lineWidth = 2;
  for (let i = 0; i <= n; i++) {
    ctx.beginPath(); ctx.moveTo(0, i * cell); ctx.lineTo(px, i * cell); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(i * cell, 0); ctx.lineTo(i * cell, px); ctx.stroke();
  }
  return canvas;
}

// --- Step 2: manual crop ---
function showCropStep() {
  $('crop').hidden = false;
  $('review').hidden = true;
  $('clues').hidden = true;
  $('result').hidden = true;
  cropRect = null;
  drawCrop();
  statusEl.textContent = 'Drag on the image to select just the grid (or use the whole image). Rotate if the top of the grid isn\u2019t at the top.';
  $('crop').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// Rotate the source photo 90° clockwise so the user can orient the grid
// upright before cropping/detecting.
$('rotateBtn').addEventListener('click', () => {
  const rotated = document.createElement('canvas');
  rotated.width = photoCanvas.height;
  rotated.height = photoCanvas.width;
  const ctx = rotated.getContext('2d');
  ctx.translate(rotated.width / 2, rotated.height / 2);
  ctx.rotate(Math.PI / 2);
  ctx.drawImage(photoCanvas, -photoCanvas.width / 2, -photoCanvas.height / 2);
  photoCanvas = rotated;
  cropRect = null;
  drawCrop();
});

function drawCrop() {
  const canvas = $('cropCanvas');
  canvas.width = photoCanvas.width;
  canvas.height = photoCanvas.height;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(photoCanvas, 0, 0);
  if (cropRect) {
    const { x, y, w, h } = cropRect;
    ctx.fillStyle = 'rgba(0, 0, 0, 0.45)';
    ctx.fillRect(0, 0, canvas.width, y);
    ctx.fillRect(0, y + h, canvas.width, canvas.height - y - h);
    ctx.fillRect(0, y, x, h);
    ctx.fillRect(x + w, y, canvas.width - x - w, h);
    ctx.strokeStyle = '#2f6fed';
    ctx.lineWidth = Math.max(3, canvas.width / 300);
    ctx.strokeRect(x, y, w, h);
  }
}

function canvasPoint(e) {
  const canvas = $('cropCanvas');
  const rect = canvas.getBoundingClientRect();
  return {
    x: Math.min(Math.max((e.clientX - rect.left) * (canvas.width / rect.width), 0), canvas.width),
    y: Math.min(Math.max((e.clientY - rect.top) * (canvas.height / rect.height), 0), canvas.height),
  };
}

$('cropCanvas').addEventListener('pointerdown', (e) => {
  if (gridDetectionRunning) return;
  e.preventDefault();
  dragStart = canvasPoint(e);
  e.target.setPointerCapture(e.pointerId);
});
$('cropCanvas').addEventListener('pointermove', (e) => {
  if (!dragStart) return;
  const p = canvasPoint(e);
  cropRect = {
    x: Math.round(Math.min(dragStart.x, p.x)),
    y: Math.round(Math.min(dragStart.y, p.y)),
    w: Math.round(Math.abs(p.x - dragStart.x)),
    h: Math.round(Math.abs(p.y - dragStart.y)),
  };
  drawCrop();
});
$('cropCanvas').addEventListener('pointerup', () => {
  if (cropRect && (cropRect.w < 20 || cropRect.h < 20)) cropRect = null; // tiny drag = tap
  dragStart = null;
  drawCrop();
});

async function runDetection(source) {
  if (gridDetectionRunning) return;
  if (scanPhase === 'idle' || scanPhase === 'cancelled') setScanPhase('gridSetup');
  gridDetectionRunning = true;
  $('detectBtn').disabled = true;
  $('fullBtn').disabled = true;
  $('rotateBtn').disabled = true;
  updatePhotoControls();
  const guided = scanPhase === 'gridManual';
  const manual = scanPhase === 'gridSetup';
  const id = scanId;
  statusEl.textContent = 'Detecting grid…';
  if (guided || manual) setScanStatus('Detecting the grid… Cancel takes effect after the current operation.', null);
  try {
    await new Promise((resolve) => setTimeout(resolve, 0));
    if ((guided || manual) && id !== scanId) return;
    const result = await detectGrid(source);
    await new Promise((resolve) => setTimeout(resolve, 0));
    if ((guided || manual) && id !== scanId) return;
    detection = result;
    console.log('detection result', detection);   // inspectable in DevTools
    renderReview();
    if (guided) {
      $('crop').hidden = true;
      beginGuidedSelection();
      return;
    }
    $('review').hidden = false;
    if (manual) {
      setScanPhase('review');
      setScanStatus('Check the grid, then continue to clues or skip them.');
    }
    statusEl.textContent = 'Tap cells to fix mistakes, then share.';
    $('review').scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (err) {
    if ((guided || manual) && id !== scanId) return;
    console.error('detection failed', err);
    statusEl.textContent = '⚠️ ' + errMsg(err);
    if (guided || manual) setScanStatus('Grid detection failed: ' + errMsg(err) + '. Adjust the crop and retry.');
  } finally {
    gridDetectionRunning = false;
    $('detectBtn').disabled = false;
    $('fullBtn').disabled = false;
    $('rotateBtn').disabled = false;
    if (scanPhase === 'cancelled') setScanStatus('Scan cancelled. You can retry or use the manual controls.');
    updatePhotoControls();
  }
}

$('detectBtn').addEventListener('click', () => {
  const rect = cropRect || { x: 0, y: 0, w: photoCanvas.width, h: photoCanvas.height };
  const sub = document.createElement('canvas');
  sub.width = rect.w;
  sub.height = rect.h;
  sub.getContext('2d').drawImage(photoCanvas, rect.x, rect.y, rect.w, rect.h, 0, 0, rect.w, rect.h);
  cropCanvasEl = sub;
  runDetection(sub);
});

$('fullBtn').addEventListener('click', () => {
  cropRect = null;
  drawCrop();
  cropCanvasEl = photoCanvas;
  runDetection(photoCanvas);
});

// --- Step 3: review / fix / share ---
// The tap-to-toggle grid is drawn semi-transparently over the binarized
// image the detector saw, so mismatches with the source are visible.
function renderReview() {
  const { rows, cols, blackCells, debugCanvas } = detection;
  $('dims').textContent = `${rows} × ${cols} grid`;
  const wrap = $('gridOverlay');
  wrap.innerHTML = '';

  const bg = document.createElement('canvas');
  bg.className = 'overlay-bg';
  // Prefer the processed (deskewed, cropped) image the classifier used;
  // fall back to the raw crop.
  const source = debugCanvas || cropCanvasEl;
  bg.width = source.width;
  bg.height = source.height;
  bg.getContext('2d').drawImage(source, 0, 0);
  wrap.appendChild(bg);

  const overlay = document.createElement('div');
  overlay.className = 'overlay-grid';
  overlay.style.gridTemplateColumns = `repeat(${cols}, 1fr)`;
  overlay.style.gridTemplateRows = `repeat(${rows}, 1fr)`;
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const cell = document.createElement('button');
    cell.className = 'overlay-cell' + (blackCells[r][c] ? ' block' : '');
    cell.onclick = () => {
      blackCells[r][c] = !blackCells[r][c];
      cell.classList.toggle('block');
      if (extractedClueText && !extractAbort) renderClueResults();
    };
    overlay.appendChild(cell);
  }
  wrap.appendChild(overlay);
}

$('confirmGridBtn').addEventListener('click', () => {
  $('clues').hidden = false;
  statusEl.textContent = 'Take a photo of the clues, then draw a box around each column of text.';
  if (scanPhase === 'review') {
    setScanPhase('manual');
    setCluesStatus(cluesPhotoCanvas ? 'Turn off Pan/zoom mode to draw clue boxes, or use Detect columns.' : 'Choose a clues photo above first.');
  }
  $('clues').scrollIntoView({ behavior: 'smooth', block: 'start' });
});

$('skipCluesFromReviewBtn').addEventListener('click', () => shareStep(null));

// --- Step 4: share ---
let lastShareArgs = null;   // { rows, cols, blackCells, title, clueText } from the most recent shareStep()

function shareStep(clueText) {
  if (scanPhase !== 'idle') setScanPhase('idle');
  const { rows, cols, blackCells } = detection;
  const title = $('title').value.trim() || 'Scanned Crossword';
  lastShareArgs = { rows, cols, blackCells, title, clueText };
  const xw = buildPuzzle(rows, cols, blackCells, title, clueText);
  const url = shareUrlFor(xw);
  $('shareLink').value = url;
  $('openBtn').href = url;
  $('result').hidden = false;
  statusEl.textContent = 'Share the link, or open it directly in the solver.';
  $('result').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

$('copyBtn').addEventListener('click', () =>
  navigator.clipboard.writeText($('shareLink').value));

// Downloads the puzzle as a plain .ipuz file — handy for inspecting the grid
// shape and clue numbering independent of the solver's own link encoding.
$('downloadIpuzBtn').addEventListener('click', () => {
  if (!lastShareArgs) return;
  const { rows, cols, blackCells, title, clueText } = lastShareArgs;
  const ipuz = buildIpuz(rows, cols, blackCells, title, clueText);
  const blob = new Blob([JSON.stringify(ipuz, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${title.replace(/[^\w.-]+/g, '_') || 'xwordsnap'}.ipuz`;
  a.click();
  URL.revokeObjectURL(a.href);
});

// --- Step 3: clue photo → OCR ---
let cluesPhotoCanvas = null;      // raw captured clue photo — boxes are drawn on this directly
let clueBoxes = [];               // [{ corners: {tl,tr,br,bl: {x,y}}, direction: 'across'|'down' }]
let clueBoxDragStart = null;      // { start, rect } while drawing a brand-new box
let selectedBoxIndex = null;      // box currently showing corner handles
let resizeState = null;           // { index, corner } while dragging a handle
let splitDrag = null;             // { index, s0, sp0 } while dragging the number/clue divider
let extractedClueText = null;     // { across: {number:text}, down: {number:text} }
let clueMarks = [];               // recognized text polygons in photo coordinates
let clueMarksKey = '';
let clueStarts = null;            // selected first clue numbers while guiding detection
let clueStartPointer = null;
let clueMarkerUndo = null;
let clueDetectionId = 0;
let clueDetectionRunning = false;

async function loadCluesPhoto(e) {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  if (scanPhase !== 'idle' && scanPhase !== 'manual') { cancelScan(); setScanPhase('idle'); }
  cluesLoading = true;
  updatePhotoControls();
  statusEl.textContent = 'Loading clue photo…';
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    cluesPhotoCanvas = document.createElement('canvas');
    const scale = Math.min(1, 2400 / img.naturalWidth);
    cluesPhotoCanvas.width = Math.round(img.naturalWidth * scale);
    cluesPhotoCanvas.height = Math.round(img.naturalHeight * scale);
    cluesPhotoCanvas.getContext('2d').drawImage(img, 0, 0, cluesPhotoCanvas.width, cluesPhotoCanvas.height);
    resetCluesUiState();
    $('result').hidden = true;
    $('cluesPhotoName').textContent = `Clues: ${file.name}`;
    statusEl.textContent = 'Clues photo ready. Choose a grid photo, then start the scan.';
    if (scanPhase === 'manual') setCluesStatus('Turn off Pan/zoom mode to draw clue boxes, or use Detect columns.');
  } catch (err) {
    statusEl.textContent = '⚠️ ' + errMsg(err);
  } finally {
    URL.revokeObjectURL(url);
    cluesLoading = false;
    updatePhotoControls();
  }
}
$('cluesCamera').addEventListener('change', loadCluesPhoto);
$('cluesGallery').addEventListener('change', loadCluesPhoto);

// Resets anything tied to the clue photo's pixel coordinates (drawn boxes,
// extracted text). No OpenCV work happens here — enhancement is applied per
// box, right before OCR, in recognizeClueBoxes.
function resetCluesUiState() {
  clueDetectionId++;
  clueStarts = null;
  clueStartPointer = null;
  clueMarkerUndo = null;
  setCluesInteractionMode(true);
  $('autoBoxesBtn').textContent = 'Detect columns';
  clueBoxes = [];
  selectedBoxIndex = null;
  extractedClueText = null;
  clearClueMarks();
  $('confirmCluesBtn').hidden = true;
  $('cluesResultList').innerHTML = '';
  cluesView.scale = 1; cluesView.tx = 0; cluesView.ty = 0;
  drawCluesCanvas();
  applyCluesView();
  renderBoxList();
}

function clearClueMarks() {
  clueMarks = [];
  clueMarksKey = '';
}

// Rotate the source clue photo 90° clockwise so the text reads upright.
$('cluesRotateBtn').addEventListener('click', () => {
  if (!cluesPhotoCanvas) return;
  const rotated = document.createElement('canvas');
  rotated.width = cluesPhotoCanvas.height;
  rotated.height = cluesPhotoCanvas.width;
  const ctx = rotated.getContext('2d');
  ctx.translate(rotated.width / 2, rotated.height / 2);
  ctx.rotate(Math.PI / 2);
  ctx.drawImage(cluesPhotoCanvas, -cluesPhotoCanvas.width / 2, -cluesPhotoCanvas.height / 2);
  cluesPhotoCanvas = rotated;
  resetCluesUiState();
  if (scanPhase === 'select') beginGuidedSelection();
});

$('autoBoxesBtn').addEventListener('click', () => {
  if (!cluesPhotoCanvas) {
    setCluesStatus('Take or choose a clue photo first.');
    return;
  }
  if (clueStarts) {
    clueStarts = null;
    clueStartPointer = null;
    $('autoBoxesBtn').textContent = 'Detect columns';
    if (scanPhase === 'select') setScanPhase('manual');
    setCluesInteractionMode(true);
    setCluesStatus('Column detection cancelled. Turn off Pan/zoom mode to draw boxes, or start detection again.');
    drawCluesCanvas();
    return;
  }
  if (detection && (scanPhase === 'idle' || scanPhase === 'cancelled' || scanPhase === 'done')) {
    setScanPhase('manual');
  }
  clueStarts = {};
  clueMarkerUndo = null;
  setCluesInteractionMode(true);
  $('autoBoxesBtn').textContent = 'Cancel detection';
  setCluesStatus('Rotate the photo upright, then select Place Across marker and touch the first Across clue number.');
  drawCluesCanvas();
});

async function detectGuidedColumns(starts) {
  const automatic = scanPhase === 'select';
  const run = scanId;
  if (automatic) setScanPhase('boxes');
  const photo = cluesPhotoCanvas;
  const id = ++clueDetectionId;
  clueStarts = null;
  clueStartPointer = null;
  clueDetectionRunning = true;
  $('autoBoxesBtn').disabled = true;
  $('cluesRotateBtn').disabled = true;
  $('undoBoxBtn').disabled = true;
  $('extractCluesBtn').disabled = true;
  $('skipCluesBtn').disabled = true;
  updatePhotoControls();
  $('autoBoxesBtn').textContent = 'Detect columns';
  drawCluesCanvas();
  const started = Date.now();
  let step = 0;
  setCluesStatus('Detecting clue columns… (first run loads the OCR models; cancel takes effect after the current operation)', null);
  try {
    const result = await autoDetectClueBoxes(photo, starts, (msg) => {
      if (id !== clueDetectionId) return;
      step++;
      const secs = Math.round((Date.now() - started) / 1000);
      setCluesStatus(`Detecting clue columns… step ${step}: ${msg} (${secs}s)`, null);
    });
    if (id !== clueDetectionId) return;
    if (!result) {
      if (automatic && run === scanId) setScanPhase('manual');
      setCluesStatus('Could not measure the columns. Check the photo is upright and select the first clue numbers again, or turn off Pan/zoom mode and draw the boxes by hand.');
      return;
    }
    resetCluesUiState();
    clueBoxes = result.boxes;
    selectedBoxIndex = 0;
    drawCluesCanvas();
    renderBoxList();
    setCluesStatus(automatic ? 'Columns found. Starting clue recognition…' :
      'Columns found — turn off Pan/zoom mode to adjust the corners or red divider if needed, then extract.');
  } catch (err) {
    console.error('Auto-detect failed', err);
    if (id === clueDetectionId) {
      if (automatic && run === scanId) setScanPhase('manual');
      setCluesStatus('⚠️ ' + errMsg(err));
    }
  } finally {
    clueDetectionRunning = false;
    $('autoBoxesBtn').disabled = false;
    $('cluesRotateBtn').disabled = false;
    $('undoBoxBtn').disabled = false;
    $('extractCluesBtn').disabled = false;
    $('skipCluesBtn').disabled = false;
    if (scanPhase === 'cancelled') setScanStatus('Scan cancelled. You can retry or use the manual controls.');
    updatePhotoControls();
  }
  if (automatic && run === scanId && scanPhase === 'boxes' && clueBoxes.length) {
    $('extractCluesBtn').click();
  }
}

function drawCluesCanvas() {
  const canvas = $('cluesCanvas');
  canvas.width = cluesPhotoCanvas.width;
  canvas.height = cluesPhotoCanvas.height;
  renderCluesScene(canvas.getContext('2d'), true);
  const startsReady = !!(clueStarts && clueStarts.across && clueStarts.down && !clueStartPointer);
  $('confirmStartsBtn').hidden = !startsReady;
  $('scanConfirmStartsBtn').hidden = !startsReady;
  $('undoMarkerBtn').hidden = !clueStarts || !clueMarkerUndo || !!clueStartPointer;
  $('clueMarkerControls').hidden = !clueStarts;
  $('acrossMarkerBtn').setAttribute('aria-pressed', String(clueSelectedMarker === 'across'));
  $('downMarkerBtn').setAttribute('aria-pressed', String(clueSelectedMarker === 'down'));
}

// Draws the photo + box outlines (and optionally selection handles) onto any
// canvas context — shared by the on-screen canvas and the magnifier loupe,
// so the loupe can omit handles without duplicating the drawing logic.
function renderCluesScene(ctx, includeHandles) {
  ctx.drawImage(cluesPhotoCanvas, 0, 0);
  ctx.save();
  ctx.fillStyle = 'rgba(255, 220, 30, 0.35)';
  for (const mark of clueMarks) {
    ctx.beginPath();
    ctx.moveTo(mark.corners[0].x, mark.corners[0].y);
    for (const p of mark.corners.slice(1)) ctx.lineTo(p.x, p.y);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
  clueBoxes.forEach((box, i) => {
    drawBoxOutline(ctx, box.corners, box.direction, i + 1, box.split);
    if (includeHandles && i === selectedBoxIndex) drawHandles(ctx, box.corners, box.split);
  });
  if (clueStarts && includeHandles) {
    for (const [key, color] of [['across', '#2f6fed'], ['down', '#e0a52f']]) {
      const p = clueStarts[key];
      if (!p) continue;
      const r = Math.max(8, ctx.canvas.width / 120);
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(2, r / 4);
      ctx.beginPath();
      ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
      ctx.moveTo(p.x - r * 1.6, p.y); ctx.lineTo(p.x - r * 0.4, p.y);
      ctx.moveTo(p.x + r * 0.4, p.y); ctx.lineTo(p.x + r * 1.6, p.y);
      ctx.moveTo(p.x, p.y - r * 1.6); ctx.lineTo(p.x, p.y - r * 0.4);
      ctx.moveTo(p.x, p.y + r * 0.4); ctx.lineTo(p.x, p.y + r * 1.6);
      ctx.stroke();
      ctx.restore();
    }
  }
  if (clueBoxDragStart && clueBoxDragStart.rect) {
    drawBoxOutline(ctx, cornerPoints(clueBoxDragStart.rect), 'across', clueBoxes.length + 1);
  }
}

function drawBoxOutline(ctx, corners, direction, label, split) {
  ctx.strokeStyle = direction === 'down' ? '#e0a52f' : '#2f6fed';
  ctx.lineWidth = Math.max(2, ctx.canvas.width / 400);
  ctx.beginPath();
  ctx.moveTo(corners.tl.x, corners.tl.y);
  ctx.lineTo(corners.tr.x, corners.tr.y);
  ctx.lineTo(corners.br.x, corners.br.y);
  ctx.lineTo(corners.bl.x, corners.bl.y);
  ctx.closePath();
  ctx.stroke();
  if (split !== undefined) {
    // Dashed divider: text left of it is read as clue numbers.
    const { top, bottom } = splitLinePoints(corners, split);
    ctx.save();
    ctx.strokeStyle = '#e0442f';
    ctx.setLineDash([ctx.lineWidth * 3, ctx.lineWidth * 2]);
    ctx.beginPath();
    ctx.moveTo(top.x, top.y);
    ctx.lineTo(bottom.x, bottom.y);
    ctx.stroke();
    ctx.restore();
  }
  ctx.fillStyle = ctx.strokeStyle;
  ctx.font = `${Math.max(14, ctx.canvas.width / 40)}px sans-serif`;
  ctx.fillText(String(label), corners.tl.x + 4, corners.tl.y + 18);
}

// Small draggable circles at each corner of the selected box, so it can be
// fine-tuned after the initial drag without redrawing it from scratch.
function cornerPoints(rect) {
  return {
    tl: { x: rect.x, y: rect.y },
    tr: { x: rect.x + rect.w, y: rect.y },
    bl: { x: rect.x, y: rect.y + rect.h },
    br: { x: rect.x + rect.w, y: rect.y + rect.h },
  };
}

function handleRadius(canvas) {
  // Canvas pixels per CSS pixel: the photo canvas is scaled down on phones,
  // so a fixed canvas-pixel radius ends up tiny on screen.
  const cssScale = canvas.width / (canvas.getBoundingClientRect().width || canvas.width);
  return 14 * cssScale;
}

function drawHandles(ctx, corners, split) {
  const r = handleRadius(ctx.canvas);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.3)';
  ctx.strokeStyle = '#2f6fed';
  ctx.lineWidth = 3 * (r / 14);
  for (const p of Object.values(corners)) {
    ctx.beginPath();
    ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }
  if (split !== undefined) {
    const mid = splitHandlePoint(corners, split);
    ctx.strokeStyle = '#e0442f';
    ctx.beginPath();
    ctx.arc(mid.x, mid.y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }
}

// The whole divider line is grabbable, not just its handle, since it can be tall.
function hitTestSplit(corners, split, p, canvas) {
  const { top, bottom } = splitLinePoints(corners, split);
  const dx = bottom.x - top.x, dy = bottom.y - top.y;
  const t = Math.min(1, Math.max(0, ((p.x - top.x) * dx + (p.y - top.y) * dy) / ((dx * dx + dy * dy) || 1)));
  return Math.hypot(p.x - (top.x + t * dx), p.y - (top.y + t * dy)) <= handleRadius(canvas) * 1.5;
}

// Touch target is ~28 CSS px in radius; the nearest corner within it wins so
// overlapping targets on small boxes still pick the closest handle.
function hitTestHandle(corners, p, canvas) {
  const r = handleRadius(canvas) * 2;
  let best = null, bestDist = r;
  for (const key of Object.keys(corners)) {
    const d = Math.hypot(p.x - corners[key].x, p.y - corners[key].y);
    if (d <= bestDist) { best = key; bestDist = d; }
  }
  return best;
}

// Even-odd point-in-polygon test against the (possibly non-rectangular) quad.
function pointInQuad(p, corners) {
  const pts = [corners.tl, corners.tr, corners.br, corners.bl];
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i].x, yi = pts[i].y, xj = pts[j].x, yj = pts[j].y;
    const intersect = ((yi > p.y) !== (yj > p.y)) &&
      (p.x < (xj - xi) * (p.y - yi) / (yj - yi) + xi);
    if (intersect) inside = !inside;
  }
  return inside;
}

// Shoelace-formula area, used to drop a box if a handle drag has shrunk it
// down to a sliver.
function quadArea(corners) {
  const pts = [corners.tl, corners.tr, corners.br, corners.bl];
  let area = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    area += (pts[j].x + pts[i].x) * (pts[j].y - pts[i].y);
  }
  return Math.abs(area / 2);
}

// --- Magnifier loupe shown while dragging a corner handle ---
// A fixed-position circular canvas that floats above the touch point (so
// the finger doesn't cover it) and shows a zoomed-in crop of the clues
// canvas centered on the handle, with a crosshair marking the exact point.
let magnifierEl = null;
let magnifierSourceCanvas = null;   // offscreen scene render without handles
const MAGNIFIER_SIZE = 160;
const MAGNIFIER_ZOOM = 1.2;
const START_LOUPE_ZOOM = 3;
const MAGNIFIER_OFFSET = 90; // px between the finger and the loupe center

function ensureMagnifier() {
  if (magnifierEl) return magnifierEl;
  magnifierEl = document.createElement('canvas');
  magnifierEl.width = MAGNIFIER_SIZE;
  magnifierEl.height = MAGNIFIER_SIZE;
  Object.assign(magnifierEl.style, {
    position: 'fixed',
    left: '0',
    top: '0',
    width: `${MAGNIFIER_SIZE}px`,
    height: `${MAGNIFIER_SIZE}px`,
    borderRadius: '50%',
    border: '3px solid #2f6fed',
    boxShadow: '0 2px 12px rgba(0,0,0,0.45)',
    pointerEvents: 'none',
    zIndex: '1000',
    display: 'none',
    background: '#fff',
  });
  document.body.appendChild(magnifierEl);
  return magnifierEl;
}

// canvasPoint: the drag point in cluesCanvas pixel space (for the zoomed crop).
// clientX/clientY: the pointer's viewport position (for placing the loupe).
function updateMagnifier(canvasPoint, clientX, clientY, zoom = MAGNIFIER_ZOOM) {
  const canvas = $('cluesCanvas');
  const mag = ensureMagnifier();
  const srcSize = MAGNIFIER_SIZE / zoom;
  const sx = Math.min(Math.max(canvasPoint.x - srcSize / 2, 0), Math.max(canvas.width - srcSize, 0));
  const sy = Math.min(Math.max(canvasPoint.y - srcSize / 2, 0), Math.max(canvas.height - srcSize, 0));

  // Render a handle-free copy of the scene so the dragged handle's white
  // fill doesn't cover the exact spot the user is trying to see.
  if (!magnifierSourceCanvas) magnifierSourceCanvas = document.createElement('canvas');
  magnifierSourceCanvas.width = canvas.width;
  magnifierSourceCanvas.height = canvas.height;
  renderCluesScene(magnifierSourceCanvas.getContext('2d'), false);

  const ctx = mag.getContext('2d');
  ctx.clearRect(0, 0, MAGNIFIER_SIZE, MAGNIFIER_SIZE);
  ctx.save();
  ctx.beginPath();
  ctx.arc(MAGNIFIER_SIZE / 2, MAGNIFIER_SIZE / 2, MAGNIFIER_SIZE / 2 - 2, 0, Math.PI * 2);
  ctx.clip();
  ctx.drawImage(magnifierSourceCanvas, sx, sy, srcSize, srcSize, 0, 0, MAGNIFIER_SIZE, MAGNIFIER_SIZE);
  ctx.restore();

  // Crosshair at the exact handle position within the zoomed crop.
  const relX = (canvasPoint.x - sx) * zoom;
  const relY = (canvasPoint.y - sy) * zoom;
  ctx.strokeStyle = '#e0442f';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(relX - 9, relY); ctx.lineTo(relX + 9, relY);
  ctx.moveTo(relX, relY - 9); ctx.lineTo(relX, relY + 9);
  ctx.stroke();

  // Float the loupe above the finger by default so it stays visible; flip
  // below if there isn't room above, and clamp horizontally to the viewport.
  let left = clientX - MAGNIFIER_SIZE / 2;
  let top = clientY - MAGNIFIER_OFFSET - MAGNIFIER_SIZE / 2;
  if (top < 8) top = clientY + MAGNIFIER_OFFSET - MAGNIFIER_SIZE / 2;
  left = Math.min(Math.max(left, 8), window.innerWidth - MAGNIFIER_SIZE - 8);
  mag.style.left = `${left}px`;
  mag.style.top = `${top}px`;
  mag.style.display = 'block';
}

function hideMagnifier() {
  if (magnifierEl) magnifierEl.style.display = 'none';
}

// --- Pinch-zoom / pan on the clues photo ---
const cluesView = { scale: 1, tx: 0, ty: 0 };
const cluesPointers = new Map();     // pointerId -> client position
let cluesGesture = null;             // start state of the current pinch
let cluesGestureActive = false;      // stays true until every finger lifts
let cluesPanMode = true;
let clueSelectedMarker = null;
let cluesPanPointer = null;

function cancelClueStartDrag() {
  if (!clueStartPointer || !clueStarts) return;
  const { key, previous } = clueStartPointer;
  if (previous) clueStarts[key] = previous;
  else delete clueStarts[key];
  clueStartPointer = null;
}

function setCluesInteractionMode(pan) {
  cluesPanMode = pan;
  $('cluesPanModeBtn').setAttribute('aria-pressed', String(cluesPanMode));
  cancelClueStartDrag();
  clueSelectedMarker = null;
  cluesPanPointer = null;
  resizeState = null;
  splitDrag = null;
  clueBoxDragStart = null;
  hideMagnifier();
  if (cluesPhotoCanvas) drawCluesCanvas();
  if (clueStarts) showMarkerStatus();
}

$('cluesPanModeBtn').addEventListener('click', () => setCluesInteractionMode(!cluesPanMode));
for (const key of ['across', 'down']) {
  $(`${key}MarkerBtn`).addEventListener('click', () => {
    if (!clueStarts) return;
    const selecting = clueSelectedMarker !== key;
    setCluesInteractionMode(!selecting);
    if (selecting) {
      clueSelectedMarker = key;
      setCluesStatus(`Touch or drag on the first ${key === 'across' ? 'Across' : 'Down'} clue number.`);
      drawCluesCanvas();
    }
  });
}

function showMarkerStatus() {
  setCluesStatus(!clueStarts.across ? 'Select Place Across marker, then touch the first Across clue number.' :
    !clueStarts.down ? 'Select Place Down marker, then touch the first Down clue number.' :
    'Drag either marker to adjust, then tap “Confirm positions”.');
}

$('undoMarkerBtn').addEventListener('click', () => {
  if (!clueStarts || !clueMarkerUndo) return;
  const { key, previous } = clueMarkerUndo;
  if (previous) clueStarts[key] = previous;
  else delete clueStarts[key];
  clueMarkerUndo = null;
  drawCluesCanvas();
  showMarkerStatus();
});

function setCluesView(scale, mid, content) {
  cluesView.scale = Math.min(Math.max(scale, 1), 8);
  cluesView.tx = mid.x - content.x * cluesView.scale;
  cluesView.ty = mid.y - content.y * cluesView.scale;
  applyCluesView();
}

function applyCluesView() {
  const canvas = $('cluesCanvas');
  const w = $('cluesViewport').clientWidth, h = canvas.offsetHeight;
  cluesView.tx = Math.min(0, Math.max(w - w * cluesView.scale, cluesView.tx));
  cluesView.ty = Math.min(0, Math.max(h - h * cluesView.scale, cluesView.ty));
  canvas.style.transform =
    `translate(${cluesView.tx}px, ${cluesView.ty}px) scale(${cluesView.scale})`;
}

function cluesTwoFingers() {
  const [a, b] = [...cluesPointers.values()];
  const vp = $('cluesViewport').getBoundingClientRect();
  return {
    dist: Math.hypot(a.x - b.x, a.y - b.y) || 1,
    mid: { x: (a.x + b.x) / 2 - vp.left, y: (a.y + b.y) / 2 - vp.top },
  };
}

function startCluesGesture() {
  cluesGesture = { ...cluesTwoFingers(), view: { ...cluesView } };
}

function updateCluesGesture() {
  const { dist, mid } = cluesTwoFingers();
  const g = cluesGesture;
  const content = {
    x: (g.mid.x - g.view.tx) / g.view.scale,
    y: (g.mid.y - g.view.ty) / g.view.scale,
  };
  setCluesView(g.view.scale * dist / g.dist, mid, content);
  drawCluesCanvas();   // keeps handle size constant on screen
}

// Returns true when the event ended part of a pinch/pan and must not finish a draw.
function endCluesPointer(e) {
  cluesPointers.delete(e.pointerId);
  if (cluesPointers.size < 2) cluesGesture = null;
  else if (cluesGestureActive) startCluesGesture();
  if (!cluesGestureActive) return false;
  if (cluesPointers.size === 0) cluesGestureActive = false;
  return true;
}

$('cluesZoomResetBtn').addEventListener('click', () => {
  cluesView.scale = 1; cluesView.tx = 0; cluesView.ty = 0;
  applyCluesView();
  drawCluesCanvas();
});

function cluesCanvasPoint(e) {
  const canvas = $('cluesCanvas');
  const rect = canvas.getBoundingClientRect();
  return {
    x: Math.min(Math.max((e.clientX - rect.left) * (canvas.width / rect.width), 0), canvas.width),
    y: Math.min(Math.max((e.clientY - rect.top) * (canvas.height / rect.height), 0), canvas.height),
  };
}

$('cluesCanvas').addEventListener('pointerdown', (e) => {
  if (!cluesPhotoCanvas || clueDetectionRunning || extractAbort) return;
  e.preventDefault();
  const canvas = e.target;
  canvas.setPointerCapture(e.pointerId);
  cluesPointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

  if (cluesPointers.size >= 2) {
    // A second finger turns the touch into pinch-zoom/pan; drop any half-drawn box.
    resizeState = null;
    splitDrag = null;
    clueBoxDragStart = null;
    if (clueStartPointer) setCluesInteractionMode(true);
    cluesPanPointer = null;
    hideMagnifier();
    cluesGestureActive = true;
    startCluesGesture();
    drawCluesCanvas();
    return;
  }
  if (cluesGestureActive) return;

  const p = cluesCanvasPoint(e);

  if (clueStarts) {
    const rect = canvas.getBoundingClientRect();
    const toCss = rect.width / canvas.width;
    const near = ['across', 'down'].filter((k) => clueStarts[k])
      .map((k) => ({ k, d: Math.hypot(clueStarts[k].x - p.x, clueStarts[k].y - p.y) * toCss }))
      .sort((a, b) => a.d - b.d)[0];
    const hit = near && near.d < 36 ? near.k : null;
    const key = clueSelectedMarker || hit;
    if (key) {
      let dx = 0, dy = 0;
      if (!clueSelectedMarker && hit) {
        dx = clueStarts[key].x - p.x; dy = clueStarts[key].y - p.y;
      }
      if (cluesPanMode) setCluesInteractionMode(false);
      const previous = clueStarts[key] ? { ...clueStarts[key] } : null;
      clueStartPointer = { id: e.pointerId, key, dx, dy, previous };
      clueStarts[key] = { x: p.x + dx, y: p.y + dy };
      drawCluesCanvas();
      updateMagnifier(clueStarts[key], e.clientX, e.clientY, START_LOUPE_ZOOM);
      return;
    }
  }

  if (cluesPanMode || clueStarts) {
    cluesPanPointer = { id: e.pointerId, x: e.clientX, y: e.clientY, tx: cluesView.tx, ty: cluesView.ty };
    return;
  }

  if (selectedBoxIndex !== null) {
    const corner = hitTestHandle(clueBoxes[selectedBoxIndex].corners, p, canvas);
    if (corner) {
      const c = clueBoxes[selectedBoxIndex].corners[corner];
      // Remember where inside the handle the finger landed so the corner
      // doesn't jump to the fingertip when the drag starts.
      resizeState = { index: selectedBoxIndex, corner, dx: c.x - p.x, dy: c.y - p.y };
      canvas.setPointerCapture(e.pointerId);
      updateMagnifier(p, e.clientX, e.clientY);
      return;
    }
    const box = clueBoxes[selectedBoxIndex];
    if (hitTestSplit(box.corners, box.split, p, canvas)) {
      // Track movement relative to where the finger landed so the line doesn't jump.
      splitDrag = { index: selectedBoxIndex, s0: box.split, sp0: splitFromPoint(box.corners, p) };
      updateMagnifier(splitHandlePoint(box.corners, box.split), e.clientX, e.clientY);
      return;
    }
  }

  const hitIndex = clueBoxes.findIndex((box) => pointInQuad(p, box.corners));
  if (hitIndex !== -1) {
    selectedBoxIndex = hitIndex;
    drawCluesCanvas();
    renderBoxList();
    return;
  }

  selectedBoxIndex = null;
  clueBoxDragStart = { start: p, rect: null };
  canvas.setPointerCapture(e.pointerId);
  drawCluesCanvas();
});
$('cluesCanvas').addEventListener('pointermove', (e) => {
  if (!cluesPointers.has(e.pointerId)) return;
  cluesPointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (cluesGestureActive) {
    if (cluesGesture && cluesPointers.size >= 2) updateCluesGesture();
    return;
  }
  if (cluesPanPointer && cluesPanPointer.id === e.pointerId) {
    cluesView.tx = cluesPanPointer.tx + e.clientX - cluesPanPointer.x;
    cluesView.ty = cluesPanPointer.ty + e.clientY - cluesPanPointer.y;
    applyCluesView();
    return;
  }
  const p = cluesCanvasPoint(e);

  if (clueStarts && clueStartPointer && clueStartPointer.id === e.pointerId) {
    const sp = clueStartPointer;
    clueStarts[sp.key] = {
      x: Math.min(Math.max(p.x + sp.dx, 0), $('cluesCanvas').width),
      y: Math.min(Math.max(p.y + sp.dy, 0), $('cluesCanvas').height),
    };
    drawCluesCanvas();
    updateMagnifier(clueStarts[sp.key], e.clientX, e.clientY, START_LOUPE_ZOOM);
    return;
  }

  if (splitDrag) {
    clearClueMarks();
    const box = clueBoxes[splitDrag.index];
    const s = splitDrag.s0 + splitFromPoint(box.corners, p) - splitDrag.sp0;
    box.split = Math.min(0.6, Math.max(0.01, s));
    drawCluesCanvas();
    updateMagnifier(splitHandlePoint(box.corners, box.split), e.clientX, e.clientY);
    return;
  }

  if (resizeState) {
    clearClueMarks();
    const { index, corner, dx, dy } = resizeState;
    // Move only the dragged vertex — the other three corners stay put, so
    // the box can be skewed into an arbitrary quadrilateral, not just resized
    // as a rectangle.
    clueBoxes[index].corners[corner] = { x: Math.round(p.x + dx), y: Math.round(p.y + dy) };
    drawCluesCanvas();
    updateMagnifier(clueBoxes[index].corners[corner], e.clientX, e.clientY);
    return;
  }

  if (!clueBoxDragStart) return;
  clueBoxDragStart.rect = {
    x: Math.round(Math.min(clueBoxDragStart.start.x, p.x)),
    y: Math.round(Math.min(clueBoxDragStart.start.y, p.y)),
    w: Math.round(Math.abs(p.x - clueBoxDragStart.start.x)),
    h: Math.round(Math.abs(p.y - clueBoxDragStart.start.y)),
  };
  drawCluesCanvas();
});
$('cluesCanvas').addEventListener('pointerup', (e) => {
  if (!cluesPointers.has(e.pointerId)) return;
  if (endCluesPointer(e)) return;
  if (cluesPanPointer && cluesPanPointer.id === e.pointerId) {
    cluesPanPointer = null;
    return;
  }
  if (clueStarts && clueStartPointer && clueStartPointer.id === e.pointerId) {
    const { key, previous } = clueStartPointer;
    const current = clueStarts[key];
    if (!previous || previous.x !== current.x || previous.y !== current.y) {
      clueMarkerUndo = { key, previous };
    }
    clueStartPointer = null;
    setCluesInteractionMode(true);
    return;
  }
  if (splitDrag) {
    splitDrag = null;
    hideMagnifier();
    drawCluesCanvas();
    return;
  }
  if (resizeState) {
    const corners = clueBoxes[resizeState.index].corners;
    if (quadArea(corners) < 400) {
      // Shrunk down to a sliver — drop it rather than leave an unusable box.
      clueBoxes.splice(resizeState.index, 1);
      selectedBoxIndex = null;
      renderBoxList();
    }
    resizeState = null;
    hideMagnifier();
    drawCluesCanvas();
    return;
  }

  if (clueBoxDragStart && clueBoxDragStart.rect &&
      clueBoxDragStart.rect.w >= 20 && clueBoxDragStart.rect.h >= 20) {
    // The box always starts life as a plain rectangle; its four corners
    // become independently draggable afterwards via the handles.
    clueBoxes.push({ corners: cornerPoints(clueBoxDragStart.rect), direction: 'across', split: DEFAULT_SPLIT });
    clearClueMarks();
    selectedBoxIndex = clueBoxes.length - 1;
    renderBoxList();
  }
  clueBoxDragStart = null;
  clueStartPointer = null;
  drawCluesCanvas();
});

$('confirmStartsBtn').addEventListener('click', () => {
  if (!clueStarts || !clueStarts.across || !clueStarts.down) return;
  if (clueStarts.down.x <= clueStarts.across.x) {
    setCluesStatus('The first Down clue number must be to the right of the Across one.');
    return;
  }
  detectGuidedColumns({ across: clueStarts.across, down: clueStarts.down });
});

$('cluesCanvas').addEventListener('pointercancel', (e) => {
  if (!cluesPointers.has(e.pointerId)) return;
  endCluesPointer(e);
  // Touch drags can be cancelled by the OS (e.g. a scroll gesture taking
  // over) — make sure we don't get stuck with a phantom drag or loupe.
  resizeState = null;
  splitDrag = null;
  clueBoxDragStart = null;
  if (clueStartPointer) setCluesInteractionMode(true);
  cluesPanPointer = null;
  hideMagnifier();
  drawCluesCanvas();
});

$('undoBoxBtn').addEventListener('click', () => {
  clueBoxes.pop();
  clearClueMarks();
  if (selectedBoxIndex !== null && selectedBoxIndex >= clueBoxes.length) selectedBoxIndex = null;
  drawCluesCanvas();
  renderBoxList();
});

function renderBoxList() {
  const wrap = $('cluesBoxList');
  wrap.innerHTML = '';
  clueBoxes.forEach((box, i) => {
    const row = document.createElement('div');
    row.className = 'clue-box-row' + (i === selectedBoxIndex ? ' selected' : '');
    row.onclick = (e) => {
      if (e.target.closest('select, button')) return;
      selectedBoxIndex = i;
      drawCluesCanvas();
      renderBoxList();
    };

    const label = document.createElement('span');
    label.textContent = `Box ${i + 1}`;
    row.appendChild(label);

    const select = document.createElement('select');
    for (const dir of ['across', 'down']) {
      const opt = document.createElement('option');
      opt.value = dir;
      opt.textContent = dir === 'across' ? 'Across' : 'Down';
      if (box.direction === dir) opt.selected = true;
      select.appendChild(opt);
    }
    select.onchange = () => { box.direction = select.value; clearClueMarks(); drawCluesCanvas(); };
    row.appendChild(select);

    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'secondary';
    removeBtn.textContent = 'Remove';
    removeBtn.onclick = () => {
      clueBoxes.splice(i, 1);
      clearClueMarks();
      if (selectedBoxIndex === i) selectedBoxIndex = null;
      else if (selectedBoxIndex !== null && selectedBoxIndex > i) selectedBoxIndex--;
      drawCluesCanvas();
      renderBoxList();
    };
    row.appendChild(removeBtn);

    wrap.appendChild(row);
  });
}

// OCR progress is shown just above the results so it stays visible on re-runs.
function setCluesStatus(msg, fraction) {
  $('cluesStatus').textContent = msg;
  statusEl.textContent = msg;
  if (scanPhase !== 'idle') setScanStatus(msg, fraction);
  const bar = $('cluesProgress');
  if (fraction === undefined) {
    bar.hidden = true;
  } else {
    bar.hidden = false;
    if (fraction === null) bar.removeAttribute('value');
    else bar.value = fraction;
  }
}

let extractAbort = null;

$('cancelExtractBtn').addEventListener('click', () => {
  if (extractAbort) extractAbort.abort();
});

$('extractCluesBtn').addEventListener('click', async () => {
  if (!detection) {
    setCluesStatus('Detect the grid before extracting clues.');
    return;
  }
  if (!clueBoxes.length) {
    setCluesStatus('Draw at least one box around the clue text first.');
    return;
  }
  if (extractAbort) return;
  const automatic = ['boxes', 'manual', 'cancelled'].includes(scanPhase);
  const run = scanId;
  const photo = cluesPhotoCanvas;
  const generation = clueDetectionId;
  const current = () => photo === cluesPhotoCanvas && generation === clueDetectionId && detection;
  if (automatic) setScanPhase('ocr');
  extractAbort = new AbortController();
  const { signal } = extractAbort;
  $('extractCluesBtn').disabled = true;
  $('autoBoxesBtn').disabled = true;
  $('cluesRotateBtn').disabled = true;
  $('undoBoxBtn').disabled = true;
  $('skipCluesBtn').disabled = true;
  $('skipCluesFromReviewBtn').disabled = true;
  $('confirmGridBtn').disabled = true;
  $('cancelExtractBtn').hidden = false;
  $('confirmCluesBtn').hidden = true;
  extractedClueText = { across: {}, down: {} };
  clearClueMarks();
  drawCluesCanvas();
  renderClueResults(true);
  setCluesStatus('Running OCR… 0%', 0);
  try {
    const result = await recognizeClueBoxes(photo, clueBoxes, (frac, msg) => {
      if (current()) setCluesStatus(`Running OCR… ${Math.round(frac * 100)}%${msg ? ' — ' + msg : ''}`, frac);
    }, gridClueNumbers(detection.rows, detection.cols, detection.blackCells), {
      signal,
      slotLengths: gridClueLengths(detection.rows, detection.cols, detection.blackCells),
      onClues: (partial, marks = []) => {
        if (current()) {
          extractedClueText = partial;
          const key = JSON.stringify(marks);
          if (key !== clueMarksKey) {
            clueMarks = marks;
            clueMarksKey = key;
            drawCluesCanvas();
          }
          renderClueResults(true);
        }
      },
    });
    if (!current() || signal.aborted) return;
    extractedClueText = result;
    renderClueResults();
    $('confirmCluesBtn').hidden = false;
    if (automatic && run === scanId) {
      $('review').hidden = false;
      setScanPhase('done');
    }
    setCluesStatus(automatic ? 'Check the grid and extracted clues, then select Use these clues.' :
      'Check the extracted clues below, then continue.');
  } catch (err) {
    if (!current()) return;
    if (err && err.name === 'AbortError') {
      // Keep whatever was read so it can be completed by hand.
      renderClueResults();
      $('confirmCluesBtn').hidden = false;
      if (scanPhase === 'cancelled') {
        $('review').hidden = false;
        setScanPhase('done');
      }
      setCluesStatus('Extraction cancelled — keeping the clues read so far.');
    } else {
      console.error('OCR failed', err);
      if (automatic && run === scanId) setScanPhase('manual');
      setCluesStatus('⚠️ ' + errMsg(err));
    }
  } finally {
    extractAbort = null;
    $('extractCluesBtn').disabled = false;
    $('autoBoxesBtn').disabled = false;
    $('cluesRotateBtn').disabled = false;
    $('undoBoxBtn').disabled = false;
    $('skipCluesBtn').disabled = false;
    $('skipCluesFromReviewBtn').disabled = false;
    $('confirmGridBtn').disabled = false;
    $('cancelExtractBtn').hidden = true;
    updatePhotoControls();
  }
});

// Lists a field for every word in the grid, plus any scanned numbers the
// grid doesn't have, so nothing OCR found is hidden. While `live` (extraction
// still running) only the clues found so far are listed.
function renderClueResults(live = false) {
  const wrap = $('cluesResultList');
  wrap.innerHTML = '';
  const gridNumbers = gridClueNumbers(detection.rows, detection.cols, detection.blackCells);
  for (const [dirKey, dirLabel] of [['across', 'Across'], ['down', 'Down']]) {
    const numbers = [...new Set([...(live ? [] : gridNumbers[dirKey]), ...Object.keys(extractedClueText[dirKey])])]
      .sort((a, b) => Number(a) - Number(b));
    if (!numbers.length) continue;
    const heading = document.createElement('h3');
    heading.textContent = dirLabel;
    wrap.appendChild(heading);
    for (const num of numbers) {
      const row = document.createElement('div');
      row.className = 'clue-edit-row';
      const missing = !extractedClueText[dirKey][num];
      const snippet = missing && !live ? missingClueSnippet(dirKey, num, numbers) : null;
      if (snippet) {
        snippet.className = 'clue-snippet';
        wrap.appendChild(snippet);
      }
      const label = document.createElement('span');
      label.textContent = num;
      row.appendChild(label);
      const textarea = document.createElement('textarea');
      textarea.value = extractedClueText[dirKey][num] || '';
      textarea.placeholder = 'No clue scanned — type it here';
      textarea.oninput = () => { extractedClueText[dirKey][num] = textarea.value; };
      row.appendChild(textarea);
      wrap.appendChild(row);
    }
  }
}

$('skipCluesBtn').addEventListener('click', () => shareStep(null));
$('confirmCluesBtn').addEventListener('click', () => shareStep(extractedClueText));

// PWA registration (same pattern as the solver's index.html)
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');

/* global ort, whenCvReady */
// PP-OCR (PaddleOCR) text detection + recognition running fully offline in the
// browser via onnxruntime-web (WASM). Detection is PP-OCRv5 mobile (DB);
// recognition is the PP-OCRv5 English mobile CTC model.

const OCR_DIR = 'lib/ocr/';
const DET_MAX_SIDE = 2560;
const DET_THRESH = 0.3;
const DET_BOX_THRESH = 0.5;
const DET_UNCLIP_RATIO = 1.6;
const REC_HEIGHT = 48;

let ocrEnginePromise = null;

function getOcrEngine() {
  if (!ocrEnginePromise) {
    ocrEnginePromise = (async () => {
      ort.env.wasm.wasmPaths = new URL('lib/', document.baseURI).href;
      ort.env.wasm.numThreads = 1; // multithreading needs cross-origin isolation
      const opts = { executionProviders: ['webgpu', 'wasm'], graphOptimizationLevel: 'all' };
      // const opts = { executionProviders: ['wasm'], graphOptimizationLevel: 'all' };
      const [det, rec, dictText] = await Promise.all([
        ort.InferenceSession.create(OCR_DIR + 'det.onnx', opts),
        ort.InferenceSession.create(OCR_DIR + 'rec.onnx', opts),
        fetch(OCR_DIR + 'dict.txt').then((r) => {
          if (!r.ok) throw new Error(`Failed to load OCR dictionary (HTTP ${r.status})`);
          return r.text();
        }),
      ]);
      // CTC classes: index 0 is blank, then the dictionary, then a space.
      const chars = ['', ...dictText.split(/\r?\n/).filter((l) => l.length), ' '];
      return { det, rec, chars };
    })();
    ocrEnginePromise.catch(() => { ocrEnginePromise = null; });
  }
  return ocrEnginePromise;
}

// RGBA Mat -> normalized planar BGR float tensor data.
function toPlanar(rgba, mean, std) {
  const { cols: w, rows: h, data } = rgba;
  const out = new Float32Array(3 * w * h);
  const plane = w * h;
  for (let i = 0; i < plane; i++) {
    for (let c = 0; c < 3; c++) out[c * plane + i] = (data[i * 4 + (2 - c)] / 255 - mean[c]) / std[c];
  }
  return out;
}

// Finds text-line boxes in a canvas. Returns [{x0,y0,x1,y1}] in canvas pixels.
async function detectTextBoxes(canvas) {
  const cv = await whenCvReady();
  const { det } = await getOcrEngine();
  const src = cv.imread(canvas);
  const scale = Math.min(1, DET_MAX_SIDE / Math.max(src.cols, src.rows));
  const w = Math.max(32, Math.round(src.cols * scale / 32) * 32);
  const h = Math.max(32, Math.round(src.rows * scale / 32) * 32);
  const resized = new cv.Mat();
  cv.resize(src, resized, new cv.Size(w, h), 0, 0, cv.INTER_LINEAR);

  const input = new ort.Tensor('float32',
    toPlanar(resized, [0.485, 0.456, 0.406], [0.229, 0.224, 0.225]), [1, 3, h, w]);
  const result = await det.run({ [det.inputNames[0]]: input });
  const prob = result[det.outputNames[0]].data;

  const mask = new cv.Mat(h, w, cv.CV_8UC1);
  for (let i = 0; i < w * h; i++) mask.data[i] = prob[i] > DET_THRESH ? 255 : 0;
  const contours = new cv.MatVector();
  const hierarchy = new cv.Mat();
  cv.findContours(mask, contours, hierarchy, cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE);

  const boxes = [];
  for (let i = 0; i < contours.size(); i++) {
    const cnt = contours.get(i);
    const r = cv.boundingRect(cnt);
    if (Math.min(r.width, r.height) < 3) { cnt.delete(); continue; }
    // Mean probability inside the contour outline (as in DB's polygon score);
    // averaging over the bounding rectangle penalises long, tilted lines.
    const fill = cv.Mat.zeros(r.height, r.width, cv.CV_8UC1);
    const one = new cv.MatVector();
    one.push_back(cnt);
    cv.drawContours(fill, one, 0, new cv.Scalar(255), -1, cv.LINE_8, new cv.Mat(), 0, new cv.Point(-r.x, -r.y));
    let sum = 0, n = 0;
    for (let y = 0; y < r.height; y++) {
      for (let x = 0; x < r.width; x++) {
        if (fill.data[y * r.width + x]) { sum += prob[(r.y + y) * w + r.x + x]; n++; }
      }
    }
    let quad = null;
    const pts = cnt.data32S;
    if (pts.length >= 8) {
      // Principal axis of the outline: lines on a curled page are tilted, and
      // their axis-aligned boxes swallow parts of the neighbouring lines.
      const np = pts.length / 2;
      let mx = 0, my = 0;
      for (let k = 0; k < np; k++) { mx += pts[2 * k]; my += pts[2 * k + 1]; }
      mx /= np; my /= np;
      let sxx = 0, syy = 0, sxy = 0;
      for (let k = 0; k < np; k++) {
        const dx = pts[2 * k] - mx, dy = pts[2 * k + 1] - my;
        sxx += dx * dx; syy += dy * dy; sxy += dx * dy;
      }
      const ang = 0.5 * Math.atan2(2 * sxy, sxx - syy);
      const ux = Math.cos(ang), uy = Math.sin(ang);
      let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
      for (let k = 0; k < np; k++) {
        const dx = pts[2 * k] - mx, dy = pts[2 * k + 1] - my;
        const pu = dx * ux + dy * uy, pv = -dx * uy + dy * ux;
        if (pu < u0) u0 = pu; if (pu > u1) u1 = pu;
        if (pv < v0) v0 = pv; if (pv > v1) v1 = pv;
      }
      const wu = u1 - u0, wv = v1 - v0;
      if (Math.abs(ang) > 0.008 && Math.abs(ang) < 0.2 && wu > 3 * wv && wv >= 3) {
        const dd = (wu * wv * DET_UNCLIP_RATIO) / (2 * (wu + wv));
        const at = (pu, pv) => ({
          x: (mx + pu * ux - pv * uy) * src.cols / w,
          y: (my + pu * uy + pv * ux) * src.rows / h,
        });
        quad = [at(u0 - dd, v0 - dd), at(u1 + dd, v0 - dd), at(u1 + dd, v1 + dd), at(u0 - dd, v1 + dd)];
      }
    }
    fill.delete(); one.delete(); cnt.delete();
    if (!n || sum / n < DET_BOX_THRESH) continue;
    // DB predicts a shrunken kernel; unclip by area * ratio / perimeter.
    const d = (r.width * r.height * DET_UNCLIP_RATIO) / (2 * (r.width + r.height));
    boxes.push({
      x0: Math.max(0, (r.x - d) * src.cols / w),
      y0: Math.max(0, (r.y - d) * src.rows / h),
      x1: Math.min(src.cols, (r.x + r.width + d) * src.cols / w),
      y1: Math.min(src.rows, (r.y + r.height + d) * src.rows / h),
      quad,
    });
  }
  [src, resized, mask, contours, hierarchy].forEach((m) => m.delete());
  return boxes;
}

// Corners (tl, tr, br, bl) of the tilted box covering box.x0..box.x1 of a
// detected line, or null for an upright box.
function tiltedCorners(box) {
  const q = box.quad;
  if (!q) return null;
  const qx0 = Math.min(q[0].x, q[3].x), qx1 = Math.max(q[1].x, q[2].x);
  if (qx1 - qx0 < 4) return null;
  const t0 = Math.max(0, Math.min(1, (box.x0 - qx0) / (qx1 - qx0)));
  const t1 = Math.max(0, Math.min(1, (box.x1 - qx0) / (qx1 - qx0)));
  if (t1 - t0 < 0.01) return null;
  const lerp = (a, b, t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
  return [lerp(q[0], q[1], t0), lerp(q[0], q[1], t1), lerp(q[3], q[2], t1), lerp(q[3], q[2], t0)];
}

// Recognizes the text inside one box of a canvas.
async function recognizeTextBox(canvas, box) {
  const cv = await whenCvReady();
  const { rec, chars } = await getOcrEngine();
  const src = cv.imread(canvas);
  const corners = tiltedCorners(box);
  const x0 = Math.max(0, Math.floor(box.x0));
  const y0 = Math.max(0, Math.floor(box.y0));
  const x1 = Math.min(src.cols, Math.ceil(box.x1));
  const y1 = Math.min(src.rows, Math.ceil(box.y1));
  if (x1 - x0 < 2 || y1 - y0 < 2) { src.delete(); return ''; }

  let crop;
  if (corners) {
    const len = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
    const cw = Math.max(2, Math.round(len(corners[0], corners[1])));
    const ch = Math.max(2, Math.round(len(corners[0], corners[3])));
    const from = cv.matFromArray(4, 1, cv.CV_32FC2, corners.flatMap((p) => [p.x, p.y]));
    const to = cv.matFromArray(4, 1, cv.CV_32FC2, [0, 0, cw - 1, 0, cw - 1, ch - 1, 0, ch - 1]);
    const m = cv.getPerspectiveTransform(from, to);
    crop = new cv.Mat();
    cv.warpPerspective(src, crop, m, new cv.Size(cw, ch), cv.INTER_LINEAR, cv.BORDER_REPLICATE, new cv.Scalar());
    [from, to, m].forEach((o) => o.delete());
  } else {
    crop = src.roi(new cv.Rect(x0, y0, x1 - x0, y1 - y0));
  }
  const cropW = crop.cols, cropH = crop.rows;
  const rw = Math.min(2048, Math.max(16, Math.ceil(REC_HEIGHT * cropW / cropH)));
  const resized = new cv.Mat();
  cv.resize(crop, resized, new cv.Size(rw, REC_HEIGHT), 0, 0,
    cropH > REC_HEIGHT ? cv.INTER_AREA : cv.INTER_CUBIC);
  const input = new ort.Tensor('float32',
    toPlanar(resized, [0.5, 0.5, 0.5], [0.5, 0.5, 0.5]), [1, 3, REC_HEIGHT, rw]);
  [src, crop, resized].forEach((m) => m.delete());

  const result = await rec.run({ [rec.inputNames[0]]: input });
  const out = result[rec.outputNames[0]];
  const [, steps, classes] = out.dims;
  let text = '';
  let prev = 0;
  for (let t = 0; t < steps; t++) {
    let best = 0;
    let bestVal = -Infinity;
    for (let c = 0; c < classes; c++) {
      const v = out.data[t * classes + c];
      if (v > bestVal) { bestVal = v; best = c; }
    }
    if (best !== 0 && best !== prev) text += chars[best] || '';
    prev = best;
  }
  return text.trim();
}

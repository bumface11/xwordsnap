# xwordsnap
Mobile PWA: photograph an empty crossword grid, detect cells (no AI/OCR), and open it in html5-crossword-solver via a serialized URL

Choose or photograph both the grid and clues, then select **Start scan**. The
grid is detected automatically. Rotate the clue photo upright if necessary,
then touch and hold the first Across and Down clue numbers (a zoomed loupe helps position each marker; drag to reposition) and confirm; the app detects the boxes and
starts OCR. A pinned panel shows progress, cancellation and relevant choices.
Pinch to zoom and drag with two fingers to pan. Turn on **Pan/zoom mode** to
pan with one finger without editing markers or boxes; turn it off to edit.
Swipe the strip beside the clue photo to scroll the page without editing.
Turn on **Scroll page mode** to scroll the page by swiping over the image;
pinching in this mode zooms the page rather than the image. Turn it off to edit.
**Undo marker** reverses the most recent marker placement or adjustment.
Recognized clue text is highlighted approximately on the photo as scanning
proceeds; the highlight does not guarantee that the text was read correctly.
Cancellation takes effect between processing operations; partially recognized
clues are retained. Review the grid and clues before sharing.
Clues beginning with a lowercase letter are prefixed with `_____` to represent
an assumed missing word.
Trailing answer lengths are formatted using the corresponding detected grid
slot when the scanned numbers add up to its length, including bracketed lengths
OCR joined to the preceding word; other text is left as read.

If detection fails, crop or rotate the grid, or draw and adjust clue boxes
manually. Detection uses the clue-column layout, not printed headings. The
manual grid setup and clue extraction controls also remain available.

## Develop

```sh
npm install   # installs pinned deps (package-lock.json) and vendors libs into lib/
npm start     # serve on http://localhost:8080
```

`npm run test:clues` measures clue-number recovery on paired photos. For other
photo sets, pass `-- --dir <folder> --points <json>`; the JSON maps each clue
photo filename to `{"across":[x,y],"down":[x,y]}`, with coordinates expressed
as fractions of the upright image width and height. Add `--mask-headings` to
test the supplied photos with the heading areas covered. `npm run test:guided`
checks the selection workflow in a browser.

Libraries are pinned in `package.json` / `package-lock.json` and copied into
`lib/` by `scripts/vendor.js` (runs on `postinstall`):

- `@techstark/opencv-js` â€” grid detection pipeline (port of xwordscan steps 1â€“5)
- `onnxruntime-web` + PP-OCR (PaddleOCR) ONNX models — offline clue OCR (`lib/ocr/`, fetched by `npm run vendor`)
- `html5-crossword-solver` (git, pinned commit) â€” `JSCrossword` serialization for share URLs

## Layout

- `index.html` â€” camera capture, review, and share flow
- `js/detect.js` â€” OpenCV.js grid detection (preprocess â†’ bbox â†’ size â†’ cell classify)
- `js/puzzle.js` â€” build `JSCrossword` + generate solver share URL
- `js/app.js` â€” UI wiring + service worker registration
- `sw.js` / `manifest.json` â€” PWA shell (cache-first; bump `CACHE_NAME` on deploy)
- `scripts/` â€” vendoring, icon generation, and the dev server

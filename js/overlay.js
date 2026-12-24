// Pure helpers for the Lens-style overlay result view.
//
// Coordinate choice (documented once, here): the app displays a colour
// copy of the source image transformed the same way the OCR pipeline
// transformed it (quarter/half turn for sideways or upside-down photos,
// plus the small deskew angle), NOT the grayscale/thresholded pixels
// Tesseract actually read. Word boxes come back in "prepared" image
// coordinates, which differ from that display image only by the white
// quiet-zone border preprocessing added around the edges. So mapping a
// box onto the display image is just: subtract the border, divide by the
// (rotated) source size, express as percentages. Percentage positioning
// keeps words glued to the right spot at any display size or zoom level,
// with no resize math in the DOM layer.

/**
 * Convert Tesseract words (with pixel bboxes in prepared-image space)
 * into overlay boxes positioned by percentage of the display image.
 *
 * geometry: { width, height } = source size AFTER any quarter turn but
 * before the border; `border` = quiet-zone padding preprocessing added
 * on each side (prepared size = width + 2*border, likewise height).
 * Words without a usable bbox are dropped, as are near-zero-confidence
 * garbage words (they stay in the text view and review list, but Lens
 * would not draw them and they only cover real words). Boxes are
 * clamped inside the image so a slightly-off box can never overflow.
 */
export function toOverlayBoxes(words, geometry, lowThreshold = 75) {
  const { width, height, border = 0 } = geometry ?? {};
  if (!width || !height) return [];
  const boxes = [];
  for (const w of words ?? []) {
    const text = (w.text ?? '').trim();
    const b = w.bbox;
    if (!text || !b) continue;
    const x0 = b.x0 - border, x1 = b.x1 - border;
    const y0 = b.y0 - border, y1 = b.y1 - border;
    if (![x0, x1, y0, y1].every(Number.isFinite) || !(x1 > x0) || !(y1 > y0)) continue;
    const left = clampPct((x0 / width) * 100);
    const top = clampPct((y0 / height) * 100);
    const boxWidth = Math.min(100 - left, ((x1 - x0) / width) * 100);
    const boxHeight = Math.min(100 - top, ((y1 - y0) / height) * 100);
    if (boxWidth <= 0 || boxHeight <= 0) continue;
    const confidence = typeof w.confidence === 'number' ? w.confidence : 100;
    if (confidence < 25) continue; // garbage word: text/review only, no chip
    boxes.push({
      text,
      confidence: Math.round(confidence),
      low: confidence < lowThreshold,
      left, top, width: boxWidth, height: boxHeight,
      // Structure identity from wordsFromBlocks: reading order drives
      // drag selection, line/paragraph ids drive copy line breaks.
      // Older word lists without it fall back to array order.
      blockId: w.blockId ?? 0,
      paraId: w.paraId ?? 0,
      lineId: w.lineId ?? 0,
      order: typeof w.order === 'number' ? w.order : boxes.length,
    });
  }
  return boxes;
}

function clampPct(v) {
  return Math.max(0, Math.min(100, v));
}

/**
 * Font size (px) for an overlay word whose box is `boxHeightPx` tall on
 * screen: fill most of the box like Lens, but stay readable when the
 * image is small and never explode when zoomed in.
 */
export function overlayFontSize(boxHeightPx) {
  if (!boxHeightPx || boxHeightPx <= 0) return 12;
  return Math.round(Math.max(9, Math.min(30, boxHeightPx * 0.82)) * 10) / 10;
}

/* ------------------------------------------------------------------ */
/* Free drag selection                                                 */
/* ------------------------------------------------------------------ */

function byReadingOrder(boxes) {
  return [...(boxes ?? [])].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
}

/**
 * Every box between `from` and `to` in reading order, inclusive, in
 * whichever direction the user dragged. Reading order is the order
 * Tesseract emitted the words (`order`), never x-position, so an
 * Arabic drag still copies right-to-left as read. This is the whole
 * selection model: no word/line/paragraph modes, just a range.
 */
export function rangeBoxes(boxes, from, to) {
  const all = byReadingOrder(boxes);
  if (!from || !to || !all.length) return [];
  let i = all.indexOf(from);
  let j = all.indexOf(to);
  // Fall back to matching by order if the caller passes a copy.
  if (i < 0) i = all.findIndex((b) => (b.order ?? 0) === (from.order ?? 0));
  if (j < 0) j = all.findIndex((b) => (b.order ?? 0) === (to.order ?? 0));
  if (i < 0 || j < 0) return [];
  return all.slice(Math.min(i, j), Math.max(i, j) + 1);
}

/**
 * The box nearest a point given in stage percentages, or null when the
 * stage has no boxes. Dragging often starts/ends on empty image area
 * between words; snapping to the nearest word (distance to the box
 * rectangle, so a point inside a word is distance 0) keeps the drag
 * forgiving instead of requiring pixel-perfect aim on a chip.
 */
export function nearestBox(boxes, xPct, yPct) {
  if (!Number.isFinite(xPct) || !Number.isFinite(yPct)) return null;
  let best = null;
  let bestDist = Infinity;
  for (const b of boxes ?? []) {
    const dx = Math.max(b.left - xPct, 0, xPct - (b.left + b.width));
    const dy = Math.max(b.top - yPct, 0, yPct - (b.top + b.height));
    const dist = dx * dx + dy * dy;
    if (dist < bestDist) { bestDist = dist; best = b; }
  }
  return best;
}

const TERMINAL_END = /[।.!?…؟۔]["'”’)]?$/;

/** Join one line's words with spaces, punctuation hugging its word. */
function joinWords(boxes) {
  return boxes.map((b) => b.text).join(' ')
    .replace(/ +([।.,!?;:%،؟؛])/g, '$1')
    .replace(/([(\[{“‘]) +/g, '$1')
    .replace(/ +([)\]}”’])/g, '$1')
    .replace(/।(?=[\u0980-\u09FFA-Za-z])/g, '। ')
    .trim();
}

/**
 * Copyable text for an arbitrary selected range (boxes from
 * rangeBoxes). Lines in reading order: a line that wraps mid-sentence
 * joins the next with a space so the sentence stays whole (as in the
 * formatted text view), a line ending a sentence keeps a line break,
 * and crossing into a new paragraph keeps a blank line.
 */
export function selectionText(boxes) {
  const sorted = byReadingOrder(boxes);
  if (!sorted.length) return '';
  const lines = [];
  for (const b of sorted) {
    const lineId = b.lineId ?? 0;
    const paraId = b.paraId ?? 0;
    const last = lines[lines.length - 1];
    if (!last || last.lineId !== lineId || last.paraId !== paraId) {
      lines.push({ lineId, paraId, boxes: [] });
    }
    lines[lines.length - 1].boxes.push(b);
  }
  let out = '';
  let prevPara = null;
  for (const line of lines) {
    const text = joinWords(line.boxes);
    if (!text) continue;
    if (!out) out = text;
    else if (line.paraId !== prevPara) out += '\n\n' + text;
    else out += (TERMINAL_END.test(out) ? '\n' : ' ') + text;
    prevPara = line.paraId;
  }
  return out;
}

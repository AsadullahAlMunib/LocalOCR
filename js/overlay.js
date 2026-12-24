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
    if (!(x1 > x0) || !(y1 > y0)) continue;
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
      // Structure identity from wordsFromBlocks, for line/paragraph
      // selection. Older word lists without it fall back to one
      // implicit line/paragraph in array order.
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
/* Selection: word / line / paragraph                                  */
/* ------------------------------------------------------------------ */

/**
 * The boxes that form one selectable unit around `tapped`, in reading
 * order. mode: 'word' | 'line' | 'paragraph'. Reading order is the
 * order Tesseract emitted the words (`order`), never x-position, so
 * Arabic lines copy right-to-left as read.
 */
export function selectionBoxes(boxes, tapped, mode) {
  const all = [...(boxes ?? [])].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  if (!tapped || mode === 'word') return tapped ? [tapped] : [];
  if (mode === 'line') {
    return all.filter((b) => (b.lineId ?? 0) === (tapped.lineId ?? 0));
  }
  if (mode === 'paragraph') {
    return all.filter((b) => (b.paraId ?? 0) === (tapped.paraId ?? 0));
  }
  return [tapped];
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
 * Copyable text for a selection (boxes from selectionBoxes).
 * Word/line: words joined with spaces. Paragraph: lines in reading
 * order; a line that wraps mid-sentence joins the next with a space
 * so the sentence stays whole (as in the formatted text view), while
 * a line ending a sentence keeps a line break before the next one.
 */
export function selectionText(boxes, mode) {
  const sorted = [...(boxes ?? [])].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  if (!sorted.length) return '';
  if (mode !== 'paragraph') return joinWords(sorted);
  const lines = [];
  for (const b of sorted) {
    const id = b.lineId ?? 0;
    if (!lines.length || lines[lines.length - 1].id !== id) lines.push({ id, boxes: [] });
    lines[lines.length - 1].boxes.push(b);
  }
  let out = '';
  for (const line of lines) {
    const text = joinWords(line.boxes);
    if (!text) continue;
    if (!out) out = text;
    else out += (TERMINAL_END.test(out) ? '\n' : ' ') + text;
  }
  return out;
}

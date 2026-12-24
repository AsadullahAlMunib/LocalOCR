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

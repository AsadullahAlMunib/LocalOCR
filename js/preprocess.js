// Pure image-preprocessing helpers for Local OCR.
//
// No DOM, no network: everything operates on grayscale pixel buffers
// (Uint8ClampedArray, one byte per pixel, row-major) so the exact same code
// runs in the browser (app.js feeds it canvas ImageData) and in the Node
// accuracy harness (tests/ocr-bench.mjs). Unit-tested with `node --test`.
//
// Pipeline ideas, each measured in tests/ocr-bench.mjs against hard,
// photo-like samples (rotation, shadows, blur, JPEG artefacts, dark mode):
//   invert dark-mode screenshots, normalise uneven lighting by dividing out
//   a large-scale background estimate, stretch contrast, deskew small
//   angles by projection profile, add a white quiet-zone border, and score
//   OCR results so a weak first pass can retry with another variant.

/** RGBA bytes -> grayscale, alpha composited onto white. */
export function rgbaToGray(rgba, width, height) {
  const gray = new Uint8ClampedArray(width * height);
  for (let i = 0, p = 0; p < gray.length; i += 4, p++) {
    const a = rgba[i + 3] / 255;
    const r = rgba[i] * a + 255 * (1 - a);
    const g = rgba[i + 1] * a + 255 * (1 - a);
    const b = rgba[i + 2] * a + 255 * (1 - a);
    gray[p] = (0.299 * r + 0.587 * g + 0.114 * b) | 0;
  }
  return gray;
}

/** Grayscale -> RGBA bytes (alpha 255), for canvas putImageData. */
export function grayToRgba(gray, rgba) {
  const out = rgba ?? new Uint8ClampedArray(gray.length * 4);
  for (let i = 0, p = 0; p < gray.length; i += 4, p++) {
    out[i] = out[i + 1] = out[i + 2] = gray[p];
    out[i + 3] = 255;
  }
  return out;
}

export function histogram(gray) {
  const hist = new Uint32Array(256);
  for (let p = 0; p < gray.length; p++) hist[gray[p]]++;
  return hist;
}

/** Value below which `pct` (0..1) of pixels fall. */
export function percentile(hist, total, pct) {
  const target = total * pct;
  let acc = 0;
  for (let i = 0; i < 256; i++) {
    acc += hist[i];
    if (acc >= target) return i;
  }
  return 255;
}

/** Otsu's threshold value for a histogram. */
export function otsuValue(hist, total) {
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sumB = 0, wB = 0, maxVar = -1, cut = 127;
  for (let i = 0; i < 256; i++) {
    wB += hist[i];
    if (!wB) continue;
    const wF = total - wB;
    if (!wF) break;
    sumB += i * hist[i];
    const mB = sumB / wB, mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > maxVar) { maxVar = between; cut = i; }
  }
  return cut;
}

/** In-place global threshold: <= cut becomes black, above becomes white. */
export function applyThreshold(gray, cut) {
  for (let p = 0; p < gray.length; p++) gray[p] = gray[p] > cut ? 255 : 0;
  return gray;
}

/**
 * Contrast stretch between two percentiles (in place). Faint print on
 * yellowed paper gets pulled to full black-on-white range.
 */
export function contrastStretch(gray, loPct = 0.005, hiPct = 0.995) {
  const hist = histogram(gray);
  const lo = percentile(hist, gray.length, loPct);
  const hi = percentile(hist, gray.length, hiPct);
  if (hi <= lo + 8) return gray;
  const lut = new Uint8ClampedArray(256);
  const factor = 255 / (hi - lo);
  for (let i = 0; i < 256; i++) lut[i] = Math.max(0, Math.min(255, (i - lo) * factor));
  for (let p = 0; p < gray.length; p++) gray[p] = lut[gray[p]];
  return gray;
}

/** In-place invert (dark-mode screenshot -> black text on white). */
export function invert(gray) {
  for (let p = 0; p < gray.length; p++) gray[p] = 255 - gray[p];
  return gray;
}

/**
 * Is this a dark-background image (white text on black, e.g. dark-mode
 * screenshot)? Judged by the border pixels: page photos and documents have
 * light borders, dark-mode UIs have dark ones. Median border value is used
 * so a shadowed corner cannot flip the decision.
 */
export function isInverted(gray, width, height) {
  const border = [];
  const stepX = Math.max(1, (width / 200) | 0);
  const stepY = Math.max(1, (height / 200) | 0);
  for (let x = 0; x < width; x += stepX) {
    border.push(gray[x], gray[(height - 1) * width + x]);
  }
  for (let y = 0; y < height; y += stepY) {
    border.push(gray[y * width], gray[y * width + width - 1]);
  }
  border.sort((a, b) => a - b);
  return border[Math.floor(border.length / 2)] < 110;
}

/**
 * Separable box blur with sliding-window sums: O(n) time, O(width) extra
 * memory, safe for multi-megapixel phone photos. Returns a new buffer.
 */
export function boxBlur(gray, width, height, radius) {
  if (radius < 1) return Uint8ClampedArray.from(gray);
  const tmp = new Float32Array(width * height);
  const out = new Uint8ClampedArray(width * height);
  const win = radius * 2 + 1;
  // Horizontal pass.
  for (let y = 0; y < height; y++) {
    const row = y * width;
    let sum = 0;
    for (let x = -radius; x <= radius; x++) {
      sum += gray[row + Math.min(width - 1, Math.max(0, x))];
    }
    for (let x = 0; x < width; x++) {
      tmp[row + x] = sum / win;
      const xOut = Math.max(0, x - radius);
      const xIn = Math.min(width - 1, x + radius + 1);
      sum += gray[row + xIn] - gray[row + xOut];
    }
  }
  // Vertical pass with per-column sliding sums.
  const colSum = new Float64Array(width);
  for (let y = -radius; y <= radius; y++) {
    const row = Math.min(height - 1, Math.max(0, y)) * width;
    for (let x = 0; x < width; x++) colSum[x] += tmp[row + x];
  }
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) out[row + x] = colSum[x] / win;
    const yOut = Math.max(0, y - radius) * width;
    const yIn = Math.min(height - 1, y + radius + 1) * width;
    for (let x = 0; x < width; x++) colSum[x] += tmp[yIn + x] - tmp[yOut + x];
  }
  return out;
}

/**
 * Uneven-lighting normalisation: divide by a large-scale background
 * estimate so shadowed corners and lighting gradients flatten out while
 * text strokes (small, dark) stay dark. The background is estimated on a
 * downscaled grid (cheap) and bilinearly sampled per pixel; the division
 * itself goes through a 256x256 lookup table.
 */
export function normalizeBackground(gray, width, height, maxGain = 2.2) {
  const cell = Math.max(8, Math.round(Math.min(width, height) / 48));
  const gw = Math.max(2, Math.ceil(width / cell));
  const gh = Math.max(2, Math.ceil(height / cell));
  // Bright-percentile-ish background per cell: the mean of the brighter
  // half of samples, so dense text does not drag the estimate down.
  const grid = new Float32Array(gw * gh);
  for (let gy = 0; gy < gh; gy++) {
    for (let gx = 0; gx < gw; gx++) {
      const x0 = gx * cell, y0 = gy * cell;
      const x1 = Math.min(width, x0 + cell), y1 = Math.min(height, y0 + cell);
      const samples = [];
      const step = Math.max(1, (cell / 8) | 0);
      for (let y = y0; y < y1; y += step) {
        for (let x = x0; x < x1; x += step) samples.push(gray[y * width + x]);
      }
      samples.sort((a, b) => a - b);
      const top = samples.slice(Math.floor(samples.length / 2));
      grid[gy * gw + gx] = top.reduce((s, v) => s + v, 0) / Math.max(1, top.length);
    }
  }
  // Smooth the grid a little so cell seams do not show.
  const smooth = Float32Array.from(grid);
  for (let gy = 0; gy < gh; gy++) {
    for (let gx = 0; gx < gw; gx++) {
      let s = 0, n = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const x = gx + dx, y = gy + dy;
          if (x >= 0 && x < gw && y >= 0 && y < gh) { s += grid[y * gw + x]; n++; }
        }
      }
      smooth[gy * gw + gx] = s / n;
    }
  }
  // LUT[bg][value] = value * gain, gain = 255/bg capped (default 2.2,
  // measured): uncapped, white text on a dark UI bar (screenshot header)
  // is divided up to white-on-white and erased; capped too low (1.75),
  // shadowed book photos keep a residual gradient that wrecks OCR.
  const lut = new Uint8ClampedArray(256 * 256);
  for (let bg = 0; bg < 256; bg++) {
    const gain = Math.min(255 / Math.max(bg, 48), maxGain);
    for (let v = 0; v < 256; v++) lut[bg * 256 + v] = Math.min(255, v * gain);
  }
  // Already-even lighting (clean scan/screenshot): division would be an
  // identity, so skip the per-pixel pass entirely.
  let gridMin = 255, gridMax = 0;
  for (const v of smooth) { if (v < gridMin) gridMin = v; if (v > gridMax) gridMax = v; }
  if (gridMax - gridMin < 20 && gridMin > 205) return Uint8ClampedArray.from(gray);

  const colGx = new Int32Array(width);
  const colTx = new Float32Array(width);
  for (let x = 0; x < width; x++) {
    const fx = Math.min(gw - 1.001, Math.max(0, (x + 0.5) / cell - 0.5));
    colGx[x] = Math.floor(fx);
    colTx[x] = fx - colGx[x];
  }
  const out = new Uint8ClampedArray(gray.length);
  for (let y = 0; y < height; y++) {
    const fy = Math.min(gh - 1.001, Math.max(0, (y + 0.5) / cell - 0.5));
    const gy = Math.floor(fy), ty = fy - gy;
    const row = y * width;
    const topRow = gy * gw, botRow = (gy + 1) * gw;
    for (let x = 0; x < width; x++) {
      const gx = colGx[x], tx = colTx[x];
      const g00 = smooth[topRow + gx], g10 = smooth[topRow + gx + 1];
      const g01 = smooth[botRow + gx], g11 = smooth[botRow + gx + 1];
      const bg = (g00 * (1 - tx) + g10 * tx) * (1 - ty) +
                 (g01 * (1 - tx) + g11 * tx) * ty;
      out[row + x] = lut[((bg + 0.5) | 0) * 256 + gray[row + x]];
    }
  }
  return out;
}

/**
 * Adaptive (local mean) threshold: a pixel is black when it is `offset`
 * darker than its neighbourhood mean. Handles shadows that defeat a
 * global Otsu cut, at the cost of thinning faint strokes.
 */
export function adaptiveThreshold(gray, width, height, radius, offset = 12) {
  const mean = boxBlur(gray, width, height, radius);
  const out = new Uint8ClampedArray(gray.length);
  for (let p = 0; p < gray.length; p++) {
    out[p] = gray[p] < mean[p] - offset ? 0 : 255;
  }
  return out;
}

/** Unsharp mask: out = gray + amount * (gray - blurred). Mild amounts
 *  recover stroke edges lost to blur/JPEG; too much creates halos. */
export function unsharpMask(gray, width, height, amount = 0.6, radius = 2) {
  const blur = boxBlur(gray, width, height, radius);
  const out = new Uint8ClampedArray(gray.length);
  for (let p = 0; p < gray.length; p++) {
    out[p] = gray[p] + amount * (gray[p] - blur[p]);
  }
  return out;
}

/** Add a white quiet-zone border (Tesseract dislikes text touching edges). */
export function addBorder(gray, width, height, pad, value = 255) {
  if (pad <= 0) return { gray, width, height };
  const w = width + pad * 2, h = height + pad * 2;
  const out = new Uint8ClampedArray(w * h).fill(value);
  for (let y = 0; y < height; y++) {
    out.set(gray.subarray(y * width, (y + 1) * width), (y + pad) * w + pad);
  }
  return { gray: out, width: w, height: h };
}

/**
 * Estimate the small rotation (degrees, clockwise positive) that makes
 * text lines horizontal, by maximising the variance of the horizontal
 * projection profile of dark pixels. Searches +/-maxAngle. Returns 0 when
 * there is too little (or too much) ink to judge.
 */
/**
 * Ink mask from a local-mean comparison, not a global threshold: a shadow
 * gradient or a dark UI bar must not count as ink, or projection profiles
 * chase the shadow instead of the text lines.
 */
export function inkMask(gray, width, height) {
  const radius = Math.max(10, Math.round(Math.min(width, height) / 40));
  const mean = boxBlur(gray, width, height, radius);
  const mask = new Uint8Array(gray.length);
  for (let p = 0; p < gray.length; p++) mask[p] = gray[p] < mean[p] - 28 ? 1 : 0;
  return mask;
}

/**
 * Horizontal-vs-vertical text orientation from projection-profile
 * variance. Normal pages score well above 1 (measured 1.4-28 on the
 * sample sets); a sideways photo scores ~0.2. Below 0.6 the text almost
 * certainly runs vertically and the image needs a quarter turn.
 */
export function orientationRatio(gray, width, height, mask = null) {
  const ink = mask ?? inkMask(gray, width, height);
  const stride = Math.max(1, Math.floor(Math.sqrt(gray.length / 400000)));
  const rows = new Float64Array(height);
  const cols = new Float64Array(width);
  let total = 0;
  for (let y = 0; y < height; y += stride) {
    const row = y * width;
    for (let x = 0; x < width; x += stride) {
      if (ink[row + x]) { rows[y]++; cols[x]++; total++; }
    }
  }
  if (total < 300) return 1;
  const variance = (a) => {
    let m = 0;
    for (const v of a) m += v;
    m /= a.length;
    let s = 0;
    for (const v of a) s += (v - m) * (v - m);
    return s / a.length;
  };
  const rv = variance(rows) / (width * width);
  const cv = variance(cols) / (height * height);
  return cv > 0 ? rv / cv : 1;
}

export function estimateSkew(gray, width, height, maxAngle = 7, mask = null) {
  const ink = mask ?? inkMask(gray, width, height);
  // Collect ink-pixel coordinates, strided to cap the work.
  const stride = Math.max(1, Math.floor(Math.sqrt(gray.length / 45000)));
  const xs = [], ys = [];
  for (let y = 0; y < height; y += stride) {
    const row = y * width;
    for (let x = 0; x < width; x += stride) {
      if (ink[row + x]) {
        xs.push(x - width / 2); ys.push(y - height / 2);
      }
    }
  }
  const inkRatio = xs.length / Math.ceil(width / stride) / Math.ceil(height / stride);
  if (xs.length < 400 || inkRatio > 0.45) return 0;

  const score = (deg) => {
    const rad = (deg * Math.PI) / 180;
    const sin = Math.sin(rad), cos = Math.cos(rad);
    const bins = new Float64Array(height + width);
    const offset = Math.floor((height + width) / 2);
    for (let i = 0; i < xs.length; i++) {
      const y2 = sin * xs[i] + cos * ys[i];
      const b = Math.round(y2 / stride) + offset;
      if (b >= 0 && b < bins.length) bins[b]++;
    }
    let s = 0;
    for (let i = 0; i < bins.length; i++) s += bins[i] * bins[i];
    return s;
  };

  let best = 0, bestScore = score(0);
  for (let a = -maxAngle; a <= maxAngle; a += 0.5) {
    const s = score(a);
    if (s > bestScore) { bestScore = s; best = a; }
  }
  const coarseBest = best;
  for (let a = coarseBest - 0.55; a <= coarseBest + 0.55; a += 0.05) {
    const s = score(a);
    if (s > bestScore) { bestScore = s; best = a; }
  }
  // Only trust a clearly better alignment than doing nothing.
  if (bestScore < score(0) * 1.04) return 0;
  return Math.max(-maxAngle, Math.min(maxAngle, Math.round(best * 20) / 20));
}

/**
 * Rotate grayscale content clockwise by `deg` (small angles, bilinear,
 * same canvas size, white fill). Pairs with estimateSkew: applying the
 * estimated angle straightens the text.
 */
export function rotateGray(gray, width, height, deg, fill = 255) {
  if (!deg) return gray;
  const rad = (deg * Math.PI) / 180;
  const cos = Math.cos(rad), sin = Math.sin(rad);
  const cx = width / 2, cy = height / 2;
  const out = new Uint8ClampedArray(gray.length).fill(fill);
  for (let y = 0; y < height; y++) {
    const dy = y - cy;
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const dx = x - cx;
      // Inverse map: source = R(-deg) * dest.
      const sx = cos * dx + sin * dy + cx;
      const sy = -sin * dx + cos * dy + cy;
      const x0 = Math.floor(sx), y0 = Math.floor(sy);
      if (x0 < 0 || y0 < 0 || x0 >= width - 1 || y0 >= height - 1) continue;
      const tx = sx - x0, ty = sy - y0;
      const i = y0 * width + x0;
      out[row + x] =
        gray[i] * (1 - tx) * (1 - ty) + gray[i + 1] * tx * (1 - ty) +
        gray[i + width] * (1 - tx) * ty + gray[i + width + 1] * tx * ty;
    }
  }
  return out;
}

/** Exact quarter/half turns (sideways / upside-down photos). */
export function rotateQuarter(gray, width, height, turns) {
  const t = ((turns % 4) + 4) % 4;
  if (t === 0) return { gray, width, height };
  if (t === 2) {
    const out = new Uint8ClampedArray(gray.length);
    for (let p = 0; p < gray.length; p++) out[p] = gray[gray.length - 1 - p];
    return { gray: out, width, height };
  }
  const out = new Uint8ClampedArray(gray.length);
  // t=1: 90deg clockwise -> out(x', y') with x' = height-1-y, y' = x.
  // t=3: 90deg counter-clockwise -> x' = y, y' = width-1-x.
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (t === 1) out[x * height + (height - 1 - y)] = gray[y * width + x];
      else out[(width - 1 - x) * height + y] = gray[y * width + x];
    }
  }
  return { gray: out, width: height, height: width };
}

/**
 * Scale plan for OCR: enlarge small images toward `targetWidth` (Tesseract
 * wants roughly 30px x-height), cap total pixels for phone memory/speed.
 * Very wide-but-short strips (a photographed paragraph) are judged by
 * their smaller dimension too, so they still get enlarged.
 */
export function planScale(width, height, { targetWidth = 1600, maxPixels = 10_000_000, maxUpscale = 3, maxWidth = 2000, maxSide = 3400 } = {}) {
  let scale = 1;
  const effective = Math.min(width, height * 1.6);
  if (effective < targetWidth) scale = Math.min(maxUpscale, targetWidth / effective);
  // A 4000px phone photo OCRs no better than at ~2000px, just slower and
  // with more memory pressure, so bring very wide images down.
  if (width * scale > maxWidth) scale = maxWidth / width;
  // Cap the longest side too: a sideways or very tall image must not
  // balloon to a 4700px strip (slow, memory-hungry, no accuracy gain).
  if (Math.max(width, height) * scale > maxSide) {
    scale = maxSide / Math.max(width, height);
  }
  if (width * scale * height * scale > maxPixels) {
    scale = Math.sqrt(maxPixels / (width * height));
  }
  return scale;
}

/**
 * The shared preprocessing pipeline. Options:
 *   clean     - invert dark mode, normalise lighting, stretch contrast,
 *               deskew, sharpen lightly (the default-on "clean up" path)
 *   threshold - 'none' | 'otsu' | 'adaptive' (black-and-white output)
 *   deskew    - apply estimateSkew correction (default follows clean)
 *   sharpen   - unsharp amount (0 = off)
 *   border    - white quiet-zone padding in px
 * Returns { gray, width, height, meta } with a NEW buffer; input untouched.
 */
export function preprocessGray(input, width, height, options = {}) {
  const {
    clean = true,
    threshold = 'none',
    deskew = clean,
    sharpen = 0,
    border = 24,
    maxGain = 2.2,
  } = options;
  let gray = Uint8ClampedArray.from(input);
  const meta = { inverted: false, skew: 0 };

  if (clean && isInverted(gray, width, height)) {
    invert(gray);
    meta.inverted = true;
  }
  if (clean) {
    gray = normalizeBackground(gray, width, height, maxGain);
    contrastStretch(gray);
  }
  let mask = null;
  if (clean) {
    mask = inkMask(gray, width, height);
    meta.orientationRatio = orientationRatio(gray, width, height, mask);
  }
  if (deskew) {
    const angle = estimateSkew(gray, width, height, 7, mask);
    if (Math.abs(angle) >= 0.35) {
      gray = rotateGray(gray, width, height, angle);
      meta.skew = angle;
    }
  }
  if (sharpen > 0) gray = unsharpMask(gray, width, height, sharpen);
  if (threshold === 'otsu') {
    applyThreshold(gray, otsuValue(histogram(gray), gray.length));
  } else if (threshold === 'adaptive') {
    const radius = Math.max(12, Math.round(Math.min(width, height) / 40));
    gray = adaptiveThreshold(gray, width, height, radius, 14);
  }
  const padded = addBorder(gray, width, height, border);
  return { gray: padded.gray, width: padded.width, height: padded.height, meta };
}

/**
 * Quality score for one OCR attempt, from Tesseract word confidences.
 * `confidentChars` (sum of word length x confidence) rewards attempts
 * that found more text confidently, so a retry that hallucinates a few
 * sure words cannot beat a fuller read. `meanConfidence` and `lowRatio`
 * drive the retry decision.
 */
export function scoreOcrWords(words) {
  let chars = 0, weighted = 0, low = 0, count = 0;
  for (const w of words ?? []) {
    const text = (w.text ?? '').trim();
    if (!text) continue;
    const conf = typeof w.confidence === 'number' ? w.confidence : 0;
    chars += text.length;
    weighted += text.length * conf;
    if (conf < 60) low++;
    count++;
  }
  return {
    words: count,
    chars,
    meanConfidence: chars ? weighted / chars : 0,
    lowRatio: count ? low / count : 1,
    confidentChars: weighted / 100,
  };
}

/**
 * Retry policy: a first pass is "weak" when confidence is low or many
 * words are doubtful; "garbage" (probably sideways/upside-down or wrong
 * preprocessing) when almost nothing confident came out. Thresholds were
 * set from measured scores on the clean + hard sample sets.
 */
export function classifyScore(score) {
  if (!score || score.chars < 12 || score.meanConfidence < 42) return 'garbage';
  if (score.meanConfidence < 86 || score.lowRatio > 0.18) return 'weak';
  return 'good';
}

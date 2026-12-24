// Shared OCR attempt strategy for Local OCR.
//
// One place decides how an image is OCRed: preprocess, recognise, score
// the result, and — only when the score says the first pass was weak or
// garbage — retry with a different preprocessing or a quarter/half turn
// (sideways / upside-down photos). The best attempt wins by
// confidentChars (see scoreOcrWords), so a retry can only replace the
// first pass when it found more text more confidently.
//
// The browser app (app.js) and the Node benchmark (tests/ocr-bench.mjs)
// both call this with their own `ocrFn`, so measured numbers match the
// shipped behaviour. ocrFn receives { gray, width, height } (already
// preprocessed) and must return { text, words, score }.
//
// Retries are part of the "clean up image" option: with clean off, the
// user asked for the image as-is, so exactly one attempt runs.

import {
  preprocessGray, rotateQuarter, classifyScore,
} from './preprocess.js?v=5';

export async function runOcrStrategy(gray, width, height, options, ocrFn, hooks = {}) {
  const { clean = true, threshold = 'none' } = options ?? {};
  let attempts = 0;
  let best = null;
  let bestSource = null; // { gray, width, height } the best attempt came from
  let bestPrepared = null; // preprocessed image the best boxes belong to
  let bestTurns = 0; // quarter turns applied to the source for the best attempt

  const attempt = async (srcGray, srcW, srcH, prepOptions) => {
    hooks.beforeAttempt?.(attempts);
    const prepared = preprocessGray(srcGray, srcW, srcH, prepOptions);
    attempts++;
    const res = await ocrFn(prepared);
    return { res, prepared };
  };
  const consider = (res, src, turns = 0, prepared = null) => {
    if (!best || res.score.confidentChars > best.score.confidentChars) {
      best = res;
      bestSource = src;
      bestTurns = turns;
      bestPrepared = prepared;
    }
  };
  // `overlay` describes how the winning word boxes map back to a display
  // image: rotate the source by `turns` quarter turns and the deskew
  // `skew` angle, and boxes sit `border` px inside that image (see
  // js/overlay.js). width/height are the rotated source size.
  const finish = () => ({
    ...best,
    attempts,
    overlay: bestSource && bestPrepared ? {
      turns: bestTurns,
      skew: bestPrepared.meta?.skew ?? 0,
      width: bestSource.width,
      height: bestSource.height,
      border: Math.max(0, Math.round((bestPrepared.width - bestSource.width) / 2)),
    } : null,
  });

  const primary = { clean, threshold };
  const first = preprocessGray(gray, width, height, primary);
  const sideways = clean && (first.meta.orientationRatio ?? 1) < 0.6;

  if (!clean) {
    attempts++;
    best = await ocrFn(first);
    bestSource = { gray, width, height };
    bestPrepared = first;
    return finish();
  }

  if (sideways) {
    // Text runs vertically: do not waste an OCR pass on the sideways
    // image. Direction (which quarter turn) is unknown, so try clockwise
    // first and counter-clockwise only if that reads as garbage.
    for (const turns of [1, 3]) {
      const rot = rotateQuarter(gray, width, height, turns);
      const { res, prepared } = await attempt(rot.gray, rot.width, rot.height, primary);
      consider(res, rot, turns, prepared);
      if (classifyScore(best.score) !== 'garbage') break;
    }
  } else {
    attempts++;
    best = await ocrFn(first);
    bestSource = { gray, width, height };
    bestPrepared = first;

    if (classifyScore(best.score) === 'garbage') {
      // Lines look horizontal but nothing read: probably upside down.
      // Half turn first, then quarter turns as a last resort.
      for (const turns of [2, 1, 3]) {
        const rot = rotateQuarter(gray, width, height, turns);
        const { res, prepared } = await attempt(rot.gray, rot.width, rot.height, primary);
        consider(res, rot, turns, prepared);
        if (classifyScore(best.score) !== 'garbage') break;
      }
    }
  }

  if (classifyScore(best.score) === 'weak') {
    // Alternate preprocessing: adaptive threshold when the primary was
    // grayscale (measured to rescue faint/shadowed weak reads), plain
    // grayscale when the user forced a threshold that read poorly.
    const altThreshold = threshold === 'none' ? 'adaptive' : 'none';
    const { res, prepared } = await attempt(bestSource.gray, bestSource.width, bestSource.height,
      { clean, threshold: altThreshold });
    consider(res, bestSource, bestTurns, prepared);
  }

  return finish();
}

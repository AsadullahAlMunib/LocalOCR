// Accuracy + speed benchmark for OCR pipeline variants (Node).
//
// Uses the same library versions as the browser app (tesseract.js 5.1.1,
// pdfjs-dist 4.2.67) and the app's own js/preprocess.js + js/text-utils.js,
// so variant numbers reflect what the phone will produce. The "baseline"
// variant replicates the v1.1.0 app pipeline exactly (upscale to 1600px,
// grayscale + 1-99% contrast stretch, optional Otsu from the pre-stretch
// histogram, no deskew/border/inversion, default Tesseract parameters).
//
// Usage:
//   node tests/ocr-bench.mjs [--variants baseline,clean2,retry]
//                            [--samples hard|clean|all|file1,file2]
//                            [--out tests/results/bench.json]
// Samples: tests/make-samples.py (clean) + tests/make-hard-samples.py (hard).
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createWorker } from 'tesseract.js';
import { createCanvas, loadImage, DOMMatrix, Path2D, ImageData } from '@napi-rs/canvas';
import {
  formatOcrText, reconstructPdfText, detectGarbled, charAccuracy, wordsFromBlocks,
} from '../js/text-utils.js';
import * as P from '../js/preprocess.js';
import { runOcrStrategy } from '../js/ocr-strategy.js';

globalThis.DOMMatrix ??= DOMMatrix;
globalThis.Path2D ??= Path2D;
globalThis.ImageData ??= ImageData;
delete globalThis.createImageBitmap;
const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');

class NapiCanvasFactory {
  create(width, height) {
    const canvas = createCanvas(width, height);
    return { canvas, context: canvas.getContext('2d') };
  }
  reset(c, width, height) { c.canvas.width = width; c.canvas.height = height; }
  destroy(c) { c.canvas.width = 0; c.canvas.height = 0; c.canvas = null; c.context = null; }
}

const SAMPLES = new URL('./samples/', import.meta.url);
const cleanTruth = JSON.parse(await readFile(new URL('ground-truth.json', SAMPLES), 'utf8'));
const hardTruth = JSON.parse(await readFile(new URL('ground-truth-hard.json', SAMPLES), 'utf8'));
const hardManifest = JSON.parse(await readFile(new URL('hard-manifest.json', SAMPLES), 'utf8'));

// Clean samples with the language a user would sensibly pick.
const CLEAN_CASES = [
  ['bangla.png', 'ben'], ['english.png', 'eng'], ['mixed.png', 'ben+eng'],
  ['arabic.png', 'ara'], ['arabic-diacritics.png', 'ara'],
  ['arabic-english.png', 'ara+eng'], ['bangla-photo.jpg', 'ben'],
  ['text.pdf', 'ben+eng'], ['arabic-text.pdf', 'ara+eng'],
  ['scanned.pdf', 'ben+eng'], ['mixed.pdf', 'ara'],
];
const HARD_CASES = Object.entries(hardManifest).map(([f, m]) => [f, m.lang]);

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};
const variantNames = opt('variants', 'baseline,clean2,retry').split(',');
const sampleSel = opt('samples', 'hard');
const outPath = opt('out', null);
let cases;
if (sampleSel === 'hard') cases = HARD_CASES;
else if (sampleSel === 'clean') cases = CLEAN_CASES;
else if (sampleSel === 'all') cases = [...CLEAN_CASES, ...HARD_CASES];
else {
  const wanted = sampleSel.split(',');
  cases = [...CLEAN_CASES, ...HARD_CASES].filter(([f]) => wanted.includes(f));
}
const truthOf = (f) => hardTruth[f] ?? cleanTruth[f];

/* ---------------- workers (reused per language, like the app) ---------------- */
const workers = new Map();
async function getWorker(lang) {
  if (!workers.has(lang)) {
    const langPath = new URL('./tessdata/', import.meta.url).pathname;
    workers.set(lang, await createWorker(lang, 1,
      { langPath, gzip: true, cacheMethod: 'none' }));
  }
  return workers.get(lang);
}

// Reset before every recognition, like app.js: a reused worker's adaptive
// classifier otherwise drifts and later reads degrade badly (measured).
const DEFAULT_PARAMS = {
  tessedit_pageseg_mode: '3',
  preserve_interword_spaces: '0',
  user_defined_dpi: '0',
};

async function ocrBuffer(buffer, lang, params = {}) {
  const worker = await getWorker(lang);
  if (params !== null) await worker.setParameters({ ...DEFAULT_PARAMS, ...params });
  const t0 = performance.now();
  const { data } = await worker.recognize(buffer, {}, { text: true, blocks: true });
  const ms = performance.now() - t0;
  const words = wordsFromBlocks(data.blocks);
  return { text: formatOcrText(data.text ?? ''), words, score: P.scoreOcrWords(words), ms };
}

/* ---------------- image loading / encoding ---------------- */

function grayToPng(gray, width, height, format = 'image/png') {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  const imgData = ctx.createImageData(width, height);
  P.grayToRgba(gray, imgData.data);
  ctx.putImageData(imgData, 0, 0);
  return format === 'image/jpeg'
    ? canvas.toBuffer('image/jpeg', 92)
    : canvas.toBuffer('image/png');
}

/** Load an image file, draw it at `scale`, return grayscale pixels. */
async function loadGray(path, scale, preloaded = null) {
  const img = preloaded ?? await loadImage(path);
  const w = Math.max(1, Math.round(img.width * scale));
  const h = Math.max(1, Math.round(img.height * scale));
  const canvas = createCanvas(w, h);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, w, h);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, w, h);
  const gray = P.rgbaToGray(ctx.getImageData(0, 0, w, h).data, w, h);
  return { gray, width: w, height: h, srcWidth: img.width, srcHeight: img.height };
}

/* ---------------- variants ---------------- */
// Each variant: async (path, lang) -> {text, score, ocrMs, prepMs, attempts}

function oldBaselineScale(w, h) {
  let scale = w < 1600 ? Math.min(3, 1600 / w) : 1;
  if (w * scale * h * scale > 14_000_000) scale = Math.sqrt(14_000_000 / (w * h));
  return scale;
}

/** v1.1.0 pipeline, replicated faithfully (including its Otsu histogram). */
function baselineGray(gray, width, height, threshold) {
  const out = Uint8ClampedArray.from(gray);
  const hist = P.histogram(out);
  const total = width * height;
  const lo = P.percentile(hist, total, 0.01);
  const hi = 255 - P.percentile([...hist].reverse(), total, 0.01);
  if (hi > lo + 10) {
    const f = 255 / (hi - lo);
    for (let p = 0; p < out.length; p++) {
      out[p] = Math.max(0, Math.min(255, (out[p] - lo) * f));
    }
  }
  if (threshold) P.applyThreshold(out, P.otsuValue(hist, total));
  return out;
}

async function simpleVariant(path, lang, { scaleOf, transform, params = {}, format = 'image/png' }) {
  const probe = await loadImage(path);
  const scale = scaleOf(probe.width, probe.height);
  const t0 = performance.now();
  const { gray, width, height } = await loadGray(path, scale);
  const r = transform(gray, width, height);
  const buffer = grayToPng(r.gray, r.width, r.height, format);
  const prepMs = performance.now() - t0;
  const res = await ocrBuffer(buffer, lang, params);
  return { ...res, prepMs, attempts: 1, meta: r.meta ?? {} };
}

const clean2Transform = (extra = {}) => (gray, width, height) =>
  P.preprocessGray(gray, width, height, { clean: true, ...extra });

async function retryVariant(path, lang, format, params = {}) {
  const probe = await loadImage(path);
  const scale = P.planScale(probe.width, probe.height);
  const t0 = performance.now();
  const { gray, width, height } = await loadGray(path, scale, probe);
  let ocrMs = 0;
  const res = await runOcrStrategy(gray, width, height,
    { clean: true, threshold: 'none' },
    async (prepared) => {
      const buffer = grayToPng(prepared.gray, prepared.width, prepared.height, format);
      const r = await ocrBuffer(buffer, lang);
      ocrMs += r.ms;
      return r;
    });
  // Everything that was not OCR recognition is preprocessing/encoding.
  const prepMs = performance.now() - t0 - ocrMs;
  return { ...res, ms: ocrMs, prepMs };
}

const VARIANTS = {
  raw: async (path, lang) => {
    const buffer = await readFile(path);
    const res = await ocrBuffer(buffer, lang);
    return { ...res, prepMs: 0, attempts: 1 };
  },
  baseline: (path, lang) => simpleVariant(path, lang, {
    scaleOf: oldBaselineScale,
    transform: (g, w, h) => ({ gray: baselineGray(g, w, h, false), width: w, height: h }),
  }),
  'baseline-threshold': (path, lang) => simpleVariant(path, lang, {
    scaleOf: oldBaselineScale,
    transform: (g, w, h) => ({ gray: baselineGray(g, w, h, true), width: w, height: h }),
  }),
  clean2: (path, lang) => simpleVariant(path, lang, {
    scaleOf: (w, h) => P.planScale(w, h),
    transform: clean2Transform(),
  }),
  'clean2-nodeskew': (path, lang) => simpleVariant(path, lang, {
    scaleOf: (w, h) => P.planScale(w, h),
    transform: clean2Transform({ deskew: false }),
  }),
  'clean2-sharpen': (path, lang) => simpleVariant(path, lang, {
    scaleOf: (w, h) => P.planScale(w, h),
    transform: clean2Transform({ sharpen: 0.7 }),
  }),
  'clean2-adaptive': (path, lang) => simpleVariant(path, lang, {
    scaleOf: (w, h) => P.planScale(w, h),
    transform: clean2Transform({ threshold: 'adaptive' }),
  }),
  'clean2-otsu': (path, lang) => simpleVariant(path, lang, {
    scaleOf: (w, h) => P.planScale(w, h),
    transform: clean2Transform({ threshold: 'otsu' }),
  }),
  'clean2-noborder': (path, lang) => simpleVariant(path, lang, {
    scaleOf: (w, h) => P.planScale(w, h),
    transform: clean2Transform({ border: 0 }),
  }),
  'clean2-scale1600': (path, lang) => simpleVariant(path, lang, {
    scaleOf: (w, h) => P.planScale(w, h, { targetWidth: 1600 }),
    transform: clean2Transform(),
  }),
  'clean2-scale2600': (path, lang) => simpleVariant(path, lang, {
    scaleOf: (w, h) => P.planScale(w, h, { targetWidth: 2600, maxPixels: 14_000_000 }),
    transform: clean2Transform(),
  }),
  'g22s1600': (path, lang) => simpleVariant(path, lang, {
    scaleOf: (w, h) => P.planScale(w, h, { targetWidth: 1600 }),
    transform: clean2Transform({ maxGain: 2.2 }),
  }),
  'g26s1600': (path, lang) => simpleVariant(path, lang, {
    scaleOf: (w, h) => P.planScale(w, h, { targetWidth: 1600 }),
    transform: clean2Transform({ maxGain: 2.6 }),
  }),
  'gInfs1600': (path, lang) => simpleVariant(path, lang, {
    scaleOf: (w, h) => P.planScale(w, h, { targetWidth: 1600 }),
    transform: clean2Transform({ maxGain: 10 }),
  }),
  'clean2-jpeg': (path, lang) => simpleVariant(path, lang, {
    scaleOf: (w, h) => P.planScale(w, h),
    transform: clean2Transform(),
    format: 'image/jpeg',
  }),
  'clean2-psm6': (path, lang) => simpleVariant(path, lang, {
    scaleOf: (w, h) => P.planScale(w, h),
    transform: clean2Transform(),
    params: { tessedit_pageseg_mode: '6' },
  }),
  'clean2-psm4': (path, lang) => simpleVariant(path, lang, {
    scaleOf: (w, h) => P.planScale(w, h),
    transform: clean2Transform(),
    params: { tessedit_pageseg_mode: '4' },
  }),
  'clean2-dpi300': (path, lang) => simpleVariant(path, lang, {
    scaleOf: (w, h) => P.planScale(w, h),
    transform: clean2Transform(),
    params: { user_defined_dpi: '300' },
  }),
  'clean2-preserve': (path, lang) => simpleVariant(path, lang, {
    scaleOf: (w, h) => P.planScale(w, h),
    transform: clean2Transform(),
    params: { preserve_interword_spaces: '1' },
  }),
  // Full strategy the app ships (js/ocr-strategy.js): clean2 first, weak
  // -> adaptive-threshold retry, garbage/sideways -> rotation retries.
  retry: (path, lang) => retryVariant(path, lang, 'image/png'),
  'retry-jpeg': (path, lang) => retryVariant(path, lang, 'image/jpeg'),
  'retry-jpeg-noparams': (path, lang) => retryVariant(path, lang, 'image/jpeg', null),
  'clean2-mw2000': (path, lang) => simpleVariant(path, lang, {
    scaleOf: (w, h) => P.planScale(w, h, { maxWidth: 2000 }),
    transform: clean2Transform(),
  }),
};

/* ---------------- PDF cases (mirror app per-page logic) ---------------- */

async function pdfVariant(path, lang, variant) {
  const data = new Uint8Array(await readFile(path));
  const pdf = await pdfjs.getDocument({
    data,
    canvasFactory: new NapiCanvasFactory(),
    standardFontDataUrl: new URL('../node_modules/pdfjs-dist/standard_fonts/', import.meta.url).pathname,
  }).promise;
  const sections = [];
  const sources = [];
  let ocrMs = 0, prepMs = 0, attempts = 0, scoreSum = null;
  const dpi = variant.includes('dpi200') ? 200 : variant.includes('dpi250') ? 250 : 300;
  const maxPixels = variant === 'baseline' ? 9_000_000 : 10_000_000;
  for (let p = 1; p <= pdf.numPages; p++) {
    const page = await pdf.getPage(p);
    const content = await page.getTextContent();
    const extracted = reconstructPdfText(content.items);
    const usable = extracted.replace(/\s/g, '').length >= 20;
    if (usable && !detectGarbled(extracted).garbled) {
      sections.push(extracted);
      sources.push(`p${p}:text`);
    } else {
      const base = page.getViewport({ scale: 1 });
      let scale = dpi / 72;
      if (base.width * scale * base.height * scale > maxPixels) {
        scale = Math.sqrt(maxPixels / (base.width * base.height));
      }
      const viewport = page.getViewport({ scale });
      const canvas = createCanvas(Math.floor(viewport.width), Math.floor(viewport.height));
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      const t0 = performance.now();
      await page.render({ canvasContext: ctx, viewport }).promise;
      const gray = P.rgbaToGray(
        ctx.getImageData(0, 0, canvas.width, canvas.height).data,
        canvas.width, canvas.height);
      let res;
      if (variant === 'baseline') {
        const g = baselineGray(gray, canvas.width, canvas.height, false);
        prepMs += performance.now() - t0;
        attempts++;
        res = await ocrBuffer(grayToPng(g, canvas.width, canvas.height), lang);
      } else if (variant.startsWith('retry')) {
        const ocrBefore = ocrMs;
        const res = await runOcrStrategy(gray, canvas.width, canvas.height,
          { clean: true, threshold: 'none' },
          async (prepared) => {
            const buffer = grayToPng(prepared.gray, prepared.width, prepared.height,
              variant.includes('jpeg') ? 'image/jpeg' : 'image/png');
            const r = await ocrBuffer(buffer, lang);
            ocrMs += r.ms;
            return r;
          });
        prepMs += performance.now() - t0 - (ocrMs - ocrBefore);
        attempts += res.attempts;
        sections.push(res.text);
        sources.push(`p${p}:ocr`);
        page.cleanup();
        continue;
      } else {
        const r = P.preprocessGray(gray, canvas.width, canvas.height, { clean: true });
        prepMs += performance.now() - t0;
        attempts++;
        res = await ocrBuffer(grayToPng(r.gray, r.width, r.height), lang);
      }
      ocrMs += res.ms;
      sections.push(res.text);
      sources.push(`p${p}:ocr`);
    }
    page.cleanup();
  }
  await pdf.destroy().catch(() => {});
  return {
    text: sections.join('\n'), ms: ocrMs, prepMs, attempts,
    score: scoreSum, sources,
  };
}

/* ---------------- run ---------------- */

const results = [];
for (const variant of variantNames) {
  if (!VARIANTS[variant] && !variant.startsWith('retry')) {
    console.error(`unknown variant: ${variant}`);
    process.exit(1);
  }
  console.log(`\n=== ${variant} ===`);
  let accSum = 0, timeSum = 0, n = 0;
  for (const [file, lang] of cases) {
    const path = new URL(file, SAMPLES).pathname;
    const isPdf = file.endsWith('.pdf');
    const res = isPdf
      ? await pdfVariant(path, lang, variant)
      : await (VARIANTS[variant] ?? VARIANTS['retry-jpeg'])(path, lang);
    const acc = charAccuracy(truthOf(file), res.text) * 100;
    const totalS = (res.ms + res.prepMs) / 1000;
    accSum += acc; timeSum += totalS; n++;
    const row = {
      variant, file, lang,
      accuracy: +acc.toFixed(2),
      ocrSeconds: +(res.ms / 1000).toFixed(2),
      prepSeconds: +(res.prepMs / 1000).toFixed(2),
      attempts: res.attempts,
      meanConfidence: res.score ? +res.score.meanConfidence.toFixed(1) : null,
      lowRatio: res.score ? +res.score.lowRatio.toFixed(3) : null,
      ...(res.sources ? { sources: res.sources } : {}),
      ...(res.meta && (res.meta.skew || res.meta.inverted) ? { meta: res.meta } : {}),
      actual: res.text,
    };
    results.push(row);
    console.log(
      `${file.padEnd(28)} ${lang.padEnd(12)} ${acc.toFixed(2).padStart(6)}%  ` +
      `${totalS.toFixed(2)}s (ocr ${(res.ms / 1000).toFixed(2)} + prep ${(res.prepMs / 1000).toFixed(2)})` +
      `  att=${res.attempts}` +
      (res.score ? `  conf=${res.score.meanConfidence.toFixed(0)} low=${res.score.lowRatio.toFixed(2)}` : '') +
      (res.sources ? `  [${res.sources.join(' ')}]` : ''));
  }
  console.log(`--- ${variant}: mean accuracy ${(accSum / n).toFixed(2)}%  ` +
    `total time ${timeSum.toFixed(1)}s over ${n} samples`);
}

for (const w of workers.values()) await w.terminate();
if (outPath) {
  await mkdir(new URL('./results/', import.meta.url), { recursive: true });
  const dest = outPath.startsWith('/') ? outPath
    : new URL(`./results/${outPath.split('/').pop()}`, import.meta.url);
  await writeFile(dest, JSON.stringify(results, null, 2));
  console.log(`\nwrote ${dest.pathname ?? dest}`);
}

// Real OCR / PDF accuracy harness (Node). Uses the same library versions as
// the browser app (tesseract.js 5.1.1, pdfjs-dist 4.2.67) and the app's own
// js/preprocess.js + js/ocr-strategy.js + js/text-utils.js, so numbers
// reflect what the phone will produce. For variant comparisons (baseline
// vs preprocessing options) use tests/ocr-bench.mjs instead.
// Run: npm run test:ocr   (needs: npm install, python3 tests/make-samples.py,
//                           python3 tests/make-hard-samples.py)
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createWorker } from 'tesseract.js';
import { createCanvas, loadImage, DOMMatrix, Path2D, ImageData } from '@napi-rs/canvas';
import {
  formatOcrText, reconstructPdfText, detectGarbled, charAccuracy, wordsFromBlocks, lowConfidenceWords,
} from '../js/text-utils.js';
import * as P from '../js/preprocess.js';
import { runOcrStrategy } from '../js/ocr-strategy.js';

globalThis.DOMMatrix ??= DOMMatrix;
globalThis.Path2D ??= Path2D;
globalThis.ImageData ??= ImageData;
delete globalThis.createImageBitmap; // napi canvas cannot draw Node ImageBitmaps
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
const truth = {
  ...JSON.parse(await readFile(new URL('ground-truth.json', SAMPLES), 'utf8')),
  ...JSON.parse(await readFile(new URL('ground-truth-hard.json', SAMPLES), 'utf8')),
};
const hardManifest = JSON.parse(
  await readFile(new URL('hard-manifest.json', SAMPLES), 'utf8'));
const stripDiacritics = (s) => s.replace(/[\u064B-\u0652\u0670\u0640]/g, '');

const workers = new Map();
async function recognize(buffer, lang) {
  if (!workers.has(lang)) {
    // Local copies of the exact traineddata files the browser downloads from
    // the CDN (tests/tessdata/, gitignored). See README "Development".
    const langPath = new URL('./tessdata/', import.meta.url).pathname;
    workers.set(lang, await createWorker(lang, 1, { langPath, gzip: true, cacheMethod: 'none' }));
  }
  const worker = workers.get(lang);
  // Same reset as app.js: without it the reused worker's adaptive
  // classifier drifts and later samples degrade (measured 90.3% -> 98.6%
  // mean on this harness).
  await worker.setParameters({
    tessedit_pageseg_mode: '3',
    preserve_interword_spaces: '0',
    user_defined_dpi: '0',
  });
  const { data } = await worker.recognize(buffer, {}, { text: true, blocks: true });
  const words = wordsFromBlocks(data.blocks);
  return { text: formatOcrText(data.text ?? ''), words, score: P.scoreOcrWords(words) };
}

/** Encode preprocessed grayscale exactly like app.js (JPEG quality 92). */
function grayToJpeg({ gray, width, height }) {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  const imgData = ctx.createImageData(width, height);
  P.grayToRgba(gray, imgData.data);
  ctx.putImageData(imgData, 0, 0);
  return canvas.toBuffer('image/jpeg', 92);
}

/** Mirror of app.js ocrGray(): shared strategy, clean-up on. */
async function ocrGray(gray, width, height, lang) {
  return runOcrStrategy(gray, width, height, { clean: true, threshold: 'none' },
    (prepared) => recognize(grayToJpeg(prepared), lang));
}

const results = [];
async function record(name, expected, actual, seconds, extra = {}) {
  const acc = charAccuracy(expected, actual);
  results.push({ name, accuracy: +(acc * 100).toFixed(2), seconds: +seconds.toFixed(2), ...extra, actual });
  console.log(`${name.padEnd(44)} ${(acc * 100).toFixed(2).padStart(6)}%  ${seconds.toFixed(2)}s`);
  return acc;
}

async function imageCase(file, lang) {
  const path = new URL(file, SAMPLES).pathname;
  const img = await loadImage(path);
  const scale = P.planScale(img.width, img.height);
  const w = Math.max(1, Math.round(img.width * scale));
  const h = Math.max(1, Math.round(img.height * scale));
  const canvas = createCanvas(w, h);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, w, h);
  const gray = P.rgbaToGray(ctx.getImageData(0, 0, w, h).data, w, h);
  const t0 = Date.now();
  const res = await ocrGray(gray, w, h, lang);
  const secs = (Date.now() - t0) / 1000;
  await record(`${file} [${lang}]`, truth[file], res.text, secs,
    { attempts: res.attempts, lowConfidence: lowConfidenceWords(res.words).length });
  if (file.includes('diacritics')) {
    await record(`${file} [${lang}, diacritics ignored]`,
      stripDiacritics(truth[file]), stripDiacritics(res.text), 0);
  }
}

/** Mirror of the app's per-page PDF logic (auto mode). */
async function pdfCase(file, ocrLang) {
  const data = new Uint8Array(await readFile(new URL(file, SAMPLES)));
  const pdf = await pdfjs.getDocument({
    data,
    canvasFactory: new NapiCanvasFactory(),
    standardFontDataUrl: new URL('../node_modules/pdfjs-dist/standard_fonts/', import.meta.url).pathname,
  }).promise;
  const sections = [];
  const sources = [];
  const t0 = Date.now();
  for (let p = 1; p <= pdf.numPages; p++) {
    const page = await pdf.getPage(p);
    const content = await page.getTextContent();
    const extracted = reconstructPdfText(content.items);
    const usable = extracted.replace(/\s/g, '').length >= 20;
    if (usable && !detectGarbled(extracted).garbled) {
      sections.push(extracted); sources.push(`p${p}:text`);
    } else {
      const base = page.getViewport({ scale: 1 });
      let scale = 300 / 72;
      if (base.width * scale * base.height * scale > 9_000_000) {
        scale = Math.sqrt(9_000_000 / (base.width * base.height));
      }
      const viewport = page.getViewport({ scale });
      const canvas = createCanvas(Math.floor(viewport.width), Math.floor(viewport.height));
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport }).promise;
      const gray = P.rgbaToGray(
        ctx.getImageData(0, 0, canvas.width, canvas.height).data,
        canvas.width, canvas.height);
      const res = await ocrGray(gray, canvas.width, canvas.height, ocrLang);
      sections.push(res.text); sources.push(`p${p}:ocr${usable ? '(garbled-text)' : ''}`);
    }
    page.cleanup();
  }
  await pdf.destroy().catch(() => {});
  await record(`${file} [auto, ocr=${ocrLang}] (${sources.join(' ')})`,
    truth[file], sections.join('\n'), (Date.now() - t0) / 1000, { sources });
}

console.log('--- clean images ---');
await imageCase('bangla.png', 'ben');
await imageCase('bangla.png', 'ben+eng');
await imageCase('english.png', 'eng');
await imageCase('mixed.png', 'ben+eng');
await imageCase('arabic.png', 'ara');
await imageCase('arabic-diacritics.png', 'ara');
await imageCase('arabic-english.png', 'ara+eng');
await imageCase('bangla-photo.jpg', 'ben');
console.log('--- hard images ---');
for (const [file, meta] of Object.entries(hardManifest)) {
  if (meta.kind === 'image') await imageCase(file, meta.lang);
}
console.log('--- PDFs ---');
await pdfCase('text.pdf', 'ben+eng');
await pdfCase('arabic-text.pdf', 'ara+eng');
await pdfCase('scanned.pdf', 'ben+eng');
await pdfCase('mixed.pdf', 'ara');
for (const [file, meta] of Object.entries(hardManifest)) {
  if (meta.kind === 'pdf') await pdfCase(file, meta.lang);
}

for (const w of workers.values()) await w.terminate();
await mkdir(new URL('./results/', import.meta.url), { recursive: true });
await writeFile(new URL('./results/accuracy.json', import.meta.url),
  JSON.stringify(results, null, 2));
const mean = results.reduce((s, r) => s + r.accuracy, 0) / results.length;
console.log(`\nmean accuracy ${mean.toFixed(2)}% over ${results.length} cases`);
console.log('wrote tests/results/accuracy.json');

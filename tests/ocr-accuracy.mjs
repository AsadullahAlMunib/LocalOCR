// Real OCR / PDF accuracy harness (Node). Uses the same library versions as
// the browser app (tesseract.js 5.1.1, pdfjs-dist 4.2.67) and the app's own
// text-utils, so numbers reflect what the phone will produce.
// Run: npm run test:ocr   (needs: npm install, python3 tests/make-samples.py)
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createWorker } from 'tesseract.js';
import { createCanvas, loadImage, DOMMatrix, Path2D, ImageData } from '@napi-rs/canvas';
import {
  formatOcrText, reconstructPdfText, detectGarbled, charAccuracy, wordsFromBlocks, lowConfidenceWords,
} from '../js/text-utils.js';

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
const truth = JSON.parse(await readFile(new URL('ground-truth.json', SAMPLES), 'utf8'));
const stripDiacritics = (s) => s.replace(/[\u064B-\u0652\u0670\u0640]/g, '');

const workers = new Map();
async function ocr(buffer, lang) {
  if (!workers.has(lang)) {
    // Local copies of the exact traineddata files the browser downloads from
    // the CDN (tests/tessdata/, gitignored). See README "Development".
    const langPath = new URL('./tessdata/', import.meta.url).pathname;
    workers.set(lang, await createWorker(lang, 1, { langPath, gzip: true, cacheMethod: 'none' }));
  }
  const { data } = await workers.get(lang).recognize(buffer, {}, { text: true, blocks: true });
  return { text: formatOcrText(data.text ?? ''), words: wordsFromBlocks(data.blocks) };
}

/** Same preprocessing as the app: grayscale + contrast stretch, optional Otsu. */
async function preprocess(path, { threshold = false } = {}) {
  const img = await loadImage(path);
  let scale = img.width < 1600 ? Math.min(3, 1600 / img.width) : 1;
  const w = Math.round(img.width * scale), h = Math.round(img.height * scale);
  const canvas = createCanvas(w, h);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h);
  ctx.drawImage(img, 0, 0, w, h);
  const imgData = ctx.getImageData(0, 0, w, h);
  const d = imgData.data;
  const gray = new Uint8ClampedArray(w * h);
  const hist = new Array(256).fill(0);
  for (let i = 0, p = 0; i < d.length; i += 4, p++) {
    const g = (0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]) | 0;
    gray[p] = g; hist[g]++;
  }
  const total = w * h;
  let lo = 0, hi = 255, acc = 0;
  for (let i = 0; i < 256; i++) { acc += hist[i]; if (acc >= total * 0.01) { lo = i; break; } }
  acc = 0;
  for (let i = 255; i >= 0; i--) { acc += hist[i]; if (acc >= total * 0.01) { hi = i; break; } }
  if (hi > lo + 10) {
    const f = 255 / (hi - lo);
    for (let p = 0; p < gray.length; p++) gray[p] = Math.max(0, Math.min(255, (gray[p] - lo) * f));
  }
  if (threshold) {
    // Otsu on the stretched histogram approximation
    const h2 = new Array(256).fill(0);
    for (const g of gray) h2[g]++;
    let sum = 0; for (let i = 0; i < 256; i++) sum += i * h2[i];
    let sumB = 0, wB = 0, maxVar = -1, cut = 127;
    for (let i = 0; i < 256; i++) {
      wB += h2[i]; if (!wB) continue;
      const wF = total - wB; if (!wF) break;
      sumB += i * h2[i];
      const between = wB * wF * (sumB / wB - (sum - sumB) / wF) ** 2;
      if (between > maxVar) { maxVar = between; cut = i; }
    }
    for (let p = 0; p < gray.length; p++) gray[p] = gray[p] > cut ? 255 : 0;
  }
  for (let i = 0, p = 0; i < d.length; i += 4, p++) {
    d[i] = d[i + 1] = d[i + 2] = gray[p]; d[i + 3] = 255;
  }
  ctx.putImageData(imgData, 0, 0);
  return canvas.toBuffer('image/png');
}

const results = [];
async function record(name, expected, actual, seconds, extra = {}) {
  const acc = charAccuracy(expected, actual);
  results.push({ name, accuracy: +(acc * 100).toFixed(2), seconds: +seconds.toFixed(1), ...extra, actual });
  console.log(`${name.padEnd(44)} ${(acc * 100).toFixed(2).padStart(6)}%  ${seconds.toFixed(1)}s`);
  return acc;
}

async function imageCase(file, lang, mode = 'clean') {
  const path = new URL(file, SAMPLES).pathname;
  const buf = mode === 'raw' ? await readFile(path)
    : await preprocess(path, { threshold: mode === 'threshold' });
  const t0 = Date.now();
  const { text, words } = await ocr(buf, lang);
  const secs = (Date.now() - t0) / 1000;
  await record(`${file} [${lang}, ${mode}]`, truth[file], text, secs,
    { lowConfidence: lowConfidenceWords(words).length });
  if (file.includes('diacritics')) {
    await record(`${file} [${lang}, ${mode}, diacritics ignored]`,
      stripDiacritics(truth[file]), stripDiacritics(text), 0);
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
      const { text } = await ocr(canvas.toBuffer('image/png'), ocrLang);
      sections.push(text); sources.push(`p${p}:ocr${usable ? '(garbled-text)' : ''}`);
    }
    page.cleanup();
  }
  await record(`${file} [auto, ocr=${ocrLang}] (${sources.join(' ')})`,
    truth[file], sections.join('\n'), (Date.now() - t0) / 1000, { sources });
}

console.log('--- images ---');
await imageCase('bangla.png', 'ben');
await imageCase('bangla.png', 'ben+eng');
await imageCase('english.png', 'eng');
await imageCase('mixed.png', 'ben+eng');
await imageCase('arabic.png', 'ara');
await imageCase('arabic-diacritics.png', 'ara');
await imageCase('arabic-english.png', 'ara+eng');
console.log('--- preprocessing comparison (photo-like Bangla) ---');
await imageCase('bangla-photo.jpg', 'ben', 'raw');
await imageCase('bangla-photo.jpg', 'ben', 'clean');
await imageCase('bangla-photo.jpg', 'ben', 'threshold');
console.log('--- PDFs ---');
await pdfCase('text.pdf', 'ben+eng');
await pdfCase('arabic-text.pdf', 'ara+eng');
await pdfCase('scanned.pdf', 'ben+eng');
await pdfCase('mixed.pdf', 'ara');

for (const w of workers.values()) await w.terminate();
await mkdir(new URL('./results/', import.meta.url), { recursive: true });
await writeFile(new URL('./results/accuracy.json', import.meta.url),
  JSON.stringify(results, null, 2));
console.log('\nwrote tests/results/accuracy.json');

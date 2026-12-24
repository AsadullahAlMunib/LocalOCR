import {
  formatOcrText, reconstructPdfText, detectGarbled, parsePageRange,
  findUnknownWords, lowConfidenceWords, suggestCorrection, wordsFromBlocks, toMarkdown,
} from './text-utils.js?v=8';
import { WORDLIST } from './wordlist.js?v=8';
import { STRINGS, UI_LANGUAGES, DEFAULT_UI_LANGUAGE } from './i18n.js?v=8';
import { rgbaToGray, grayToRgba, planScale, scoreOcrWords } from './preprocess.js?v=8';
import { runOcrStrategy } from './ocr-strategy.js?v=8';
import { toOverlayBoxes, overlayFontSize, rangeBoxes, nearestBox, selectionText } from './overlay.js?v=8';
import { BUILD_INFO } from './build-info.js?v=8';
import { RELEASES_API_URL, detectAbi, evaluateRelease } from './update.js?v=8';

const PDFJS_URL = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.2.67/build/pdf.min.mjs';
const PDFJS_WORKER = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.2.67/build/pdf.worker.min.mjs';
const PERSONAL_KEY = 'local-ocr-personal-dict';
const UI_LANG_KEY = 'local-ocr-ui-lang';

const $ = (id) => document.getElementById(id);
const els = {
  dropzone: $('dropzone'), fileInput: $('file-input'), cameraInput: $('camera-input'),
  fileList: $('file-list'), btnPick: $('btn-pick'), btnCamera: $('btn-camera'),
  langSelect: $('lang-select'), optClean: $('opt-clean'), optThreshold: $('opt-threshold'),
  pdfMode: $('pdf-mode'), pageRange: $('page-range'),
  btnStart: $('btn-start'), btnCancel: $('btn-cancel'),
  progressWrap: $('progress-wrap'), progressBar: $('progress-bar'), progressText: $('progress-text'),
  status: $('status'), resultCard: $('result-card'), result: $('result'),
  resultStats: $('result-stats'), review: $('review'),
  lowConfWrap: $('low-conf-wrap'), lowConfList: $('low-conf-list'),
  unknownWrap: $('unknown-wrap'), unknownList: $('unknown-list'),
  fixDialog: $('fix-dialog'), fixInput: $('fix-input'), fixContext: $('fix-context'),
  uiLangSelect: $('ui-lang-select'), offlineNote: $('offline-note'),
  overlayView: $('overlay-view'), overlayList: $('overlay-list'),
  textView: $('text-view'),
  viewOverlayBtn: $('view-overlay-btn'), viewTextBtn: $('view-text-btn'),
  selectionBar: $('selection-bar'), selectionPreview: $('selection-preview'),
  selectionCopy: $('selection-copy'), selectionClear: $('selection-clear'),
  selectionAll: $('selection-all'), selectionShare: $('selection-share'),
  selectionSearch: $('selection-search'),
  btnSelectAll: $('btn-select-all'),
  toast: $('toast'),
  updateBanner: $('update-banner'), updateText: $('update-text'),
  updateDownload: $('update-download'), updateDismiss: $('update-dismiss'),
  updateCheckWrap: $('update-check-wrap'),
  btnCheckUpdates: $('btn-check-updates'),
};

let queue = [];           // [{id, file, kind:'image'|'pdf', url}]
let lang = 'ben+eng';
let running = false;
let cancelled = false;
let worker = null;
let workerLang = null;
let pdfjsLib = null;
let collectedWords = [];  // tesseract words with confidence, for review
let progressCallback = null; // current recognize() progress sink
let fixTarget = null;
let resultSections = [];  // sections of the last run, incl. overlay data
let resultView = 'overlay'; // 'overlay' | 'text'
let selectionValue = '';    // text of the current overlay selection
let selectionAnchor = null; // { section, box } drag/shift-click anchor
let selectionState = null;  // { section, boxes } current range, for actions/handles
let overlayUrls = [];     // object URLs to revoke when results are replaced

const storageGet = (key) => {
  try { return localStorage.getItem(key); } catch { return null; }
};
const storageSet = (key, value) => {
  try { localStorage.setItem(key, value); } catch { /* full/blocked: non-fatal */ }
};
const personalDict = new Set((() => {
  try {
    const parsed = JSON.parse(storageGet(PERSONAL_KEY) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter((w) => typeof w === 'string') : [];
  } catch { return []; } // corrupted storage must not break startup
})());
const savePersonal = () => storageSet(PERSONAL_KEY, JSON.stringify([...personalDict]));

/* ---------------- interface language (i18n) ---------------- */

// Interface language is separate from the OCR text language (langSelect).
// Default is English; the choice is remembered on this device.
let uiLang = UI_LANGUAGES.includes(storageGet(UI_LANG_KEY))
  ? storageGet(UI_LANG_KEY)
  : DEFAULT_UI_LANGUAGE;

/** Translate a UI string key, filling {placeholders} from params. */
function t(key, params = {}) {
  const template = STRINGS[uiLang]?.[key] ?? STRINGS.en[key] ?? key;
  return template.replace(/\{(\w+)\}/g, (_, name) => params[name] ?? '');
}

function applyLanguage(next) {
  uiLang = UI_LANGUAGES.includes(next) ? next : DEFAULT_UI_LANGUAGE;
  storageSet(UI_LANG_KEY, uiLang);
  const root = document.documentElement;
  root.lang = uiLang;
  root.dir = uiLang === 'ar' ? 'rtl' : 'ltr';
  document.title = t('docTitle');
  document.querySelector('meta[name="description"]')
    ?.setAttribute('content', t('metaDescription'));
  for (const el of document.querySelectorAll('[data-i18n]')) {
    el.textContent = t(el.dataset.i18n);
  }
  for (const el of document.querySelectorAll('[data-i18n-aria]')) {
    el.setAttribute('aria-label', t(el.dataset.i18nAria));
  }
  for (const el of document.querySelectorAll('[data-i18n-placeholder]')) {
    el.setAttribute('placeholder', t(el.dataset.i18nPlaceholder));
  }
  els.uiLangSelect.value = uiLang;
  // Re-render dynamic bits so they follow the new language too. The OCR
  // result text and its content-based direction are left untouched.
  renderQueue();
  renderOverlay();
  renderUpdateBanner();
  updateStats();
  if (!running) { setStatus(''); els.progressText.textContent = ''; }
}

els.uiLangSelect.addEventListener('change', () => applyLanguage(els.uiLangSelect.value));

/* ---------------- file queue ---------------- */

const MAX_FILE_BYTES = 100 * 1024 * 1024;

function kindOf(file) {
  if (file.type === 'application/pdf' || /\.pdf$/i.test(file.name ?? '')) return 'pdf';
  if (file.type?.startsWith('image/')) return 'image';
  // Some Android pickers hand over images with an empty MIME type.
  if (/\.(jpe?g|png|webp|gif|bmp|avif|heic|heif)$/i.test(file.name ?? '')) return 'image';
  return null;
}

function addFiles(fileList) {
  if (running) return; // a run works on a snapshot; add files after it ends
  let added = 0, skipped = 0, empty = 0, tooLarge = 0;
  for (const file of fileList) {
    if (!file.size) { empty++; continue; }
    if (file.size > MAX_FILE_BYTES) { tooLarge++; continue; }
    const kind = kindOf(file);
    if (!kind) { skipped++; continue; }
    queue.push({
      id: crypto.randomUUID?.() ?? String(Date.now() + Math.random()),
      file, kind,
      url: kind === 'image' ? URL.createObjectURL(file) : null,
    });
    added++;
  }
  renderQueue();
  const parts = [];
  if (added) parts.push(t('filesAdded', { n: added }));
  if (skipped) parts.push(t('filesSkipped', { n: skipped }));
  if (empty) parts.push(t('filesEmpty', { n: empty }));
  if (tooLarge) parts.push(t('filesTooLarge', { n: tooLarge }));
  if (parts.length) {
    setStatus(parts.join(' '), skipped || empty || tooLarge ? 'error' : 'ok');
  }
}

function renderQueue() {
  els.fileList.innerHTML = '';
  for (const item of queue) {
    const li = document.createElement('li');
    const sizeKb = Math.max(1, Math.round(item.file.size / 1024));
    li.innerHTML = `
      ${item.kind === 'image'
        ? `<img class="thumb" alt="" src="${item.url}">`
        : '<span class="pdf-icon" aria-hidden="true">📄</span>'}
      <div class="meta">
        <div class="name"></div>
        <div class="muted">${item.kind === 'pdf' ? 'PDF' : t('imageKind')} · ${sizeKb} KB</div>
      </div>
      <button class="remove" type="button" aria-label="${t('removeFileAria')}">✖</button>`;
    li.querySelector('.name').textContent = item.file.name || t('pastedImageName');
    li.querySelector('.remove').disabled = running;
    li.querySelector('.remove').addEventListener('click', () => {
      if (running) return;
      if (item.url) URL.revokeObjectURL(item.url);
      queue = queue.filter((q) => q.id !== item.id);
      renderQueue();
    });
    els.fileList.appendChild(li);
  }
  els.btnStart.disabled = queue.length === 0 || running;
}

els.btnPick.addEventListener('click', () => els.fileInput.click());
els.btnCamera.addEventListener('click', () => els.cameraInput.click());
els.dropzone.addEventListener('click', () => els.fileInput.click());
els.dropzone.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); els.fileInput.click(); }
});
els.fileInput.addEventListener('change', () => { addFiles(els.fileInput.files); els.fileInput.value = ''; });
els.cameraInput.addEventListener('change', () => { addFiles(els.cameraInput.files); els.cameraInput.value = ''; });

for (const ev of ['dragenter', 'dragover']) {
  els.dropzone.addEventListener(ev, (e) => { e.preventDefault(); els.dropzone.classList.add('dragging'); });
}
for (const ev of ['dragleave', 'drop']) {
  els.dropzone.addEventListener(ev, (e) => { e.preventDefault(); els.dropzone.classList.remove('dragging'); });
}
els.dropzone.addEventListener('drop', (e) => addFiles(e.dataTransfer.files));

document.addEventListener('paste', (e) => {
  const files = [...(e.clipboardData?.files ?? [])];
  if (files.length) { addFiles(files); setStatus(t('pastedAdded'), 'ok'); }
});

/* ---------------- settings ---------------- */

els.langSelect.addEventListener('change', () => { lang = els.langSelect.value; });

/* ---------------- status / progress ---------------- */

function setStatus(msg, cls = '') {
  els.status.textContent = msg;
  els.status.className = `status ${cls}`;
}
function setProgress(fraction, text) {
  els.progressWrap.hidden = false;
  els.progressBar.style.width = `${Math.round(Math.min(1, Math.max(0, fraction)) * 100)}%`;
  if (text) els.progressText.textContent = text;
}

/* ---------------- image preprocessing + OCR ----------------
   Pixel work lives in js/preprocess.js and the attempt/retry policy in
   js/ocr-strategy.js, shared with the Node accuracy benchmark so the
   measured numbers match what runs here. */

function canvasToGray(canvas) {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
  return {
    gray: rgbaToGray(img.data, canvas.width, canvas.height),
    width: canvas.width,
    height: canvas.height,
  };
}

/** Draw a bitmap/canvas at the planned OCR scale and return grayscale. */
function sourceToGray(source, srcW, srcH) {
  const scale = planScale(srcW, srcH);
  const w = Math.max(1, Math.round(srcW * scale));
  const h = Math.max(1, Math.round(srcH * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, w, h);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, 0, 0, w, h);
  return canvasToGray(canvas);
}

/**
 * Encode preprocessed grayscale for Tesseract. JPEG quality 92 measured
 * the same accuracy as PNG on the sample sets and encodes ~8x faster,
 * which matters on a phone.
 */
async function grayToBlob({ gray, width, height }) {
  const canvas = document.createElement('canvas');
  canvas.width = width; canvas.height = height;
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(width, height);
  grayToRgba(gray, img.data);
  ctx.putImageData(img, 0, 0);
  const blob = await new Promise((resolve) =>
    canvas.toBlob(resolve, 'image/jpeg', 0.92));
  canvas.width = canvas.height = 0; // free memory before OCR
  if (!blob) throw new Error(t('imageEncodeFailed'));
  return blob;
}

/* ---------------- OCR worker ---------------- */

async function resetWorker() {
  const old = worker;
  worker = null;
  workerLang = null;
  progressCallback = null;
  if (old) await old.terminate().catch(() => {});
}

async function getWorker() {
  if (worker && workerLang === lang) return worker;
  await resetWorker();
  if (typeof Tesseract === 'undefined') {
    throw new Error(t('ocrLibMissing'));
  }
  setStatus(t('enginePreparing'));
  const created = await Tesseract.createWorker(lang, 1, {
    cacheMethod: 'write', // language data cached in IndexedDB -> offline next time
    logger: (m) => {
      if (m.status === 'recognizing text') progressCallback?.(m.progress);
      else if (m.status?.includes('language')) {
        setProgress(0, t('langFileLoading', { pct: Math.round((m.progress ?? 0) * 100) }));
      }
    },
  });
  if (cancelled) { // Stop was pressed while the engine was loading
    await created.terminate().catch(() => {});
    throw new Error(t('stopped'));
  }
  worker = created;
  workerLang = lang;
  return worker;
}

async function recognizeBlob(blob, onProgress) {
  progressCallback = onProgress;
  const w = await getWorker();
  try {
    return await recognizeWith(w, blob);
  } catch (err) {
    // A crashed/hung worker must not poison the next run: drop it so the
    // next attempt builds a fresh engine, and say so in plain words.
    await resetWorker();
    if (cancelled) throw err;
    throw new Error(t('workerFailed'));
  } finally {
    progressCallback = null;
  }
}

async function recognizeWith(w, blob) {
  // Reset parameters before every recognition. Measured: a reused
  // Tesseract worker's adaptive classifier drifts across images/pages
  // and later reads degrade badly (two-column page 100% -> 43%, vocalised
  // Arabic 89% -> 13% in the harness); setParameters reinitialises it.
  await w.setParameters({
    tessedit_pageseg_mode: '3',
    preserve_interword_spaces: '0',
    user_defined_dpi: '0',
  });
  const { data } = await w.recognize(blob, {}, { text: true, blocks: true });
  const words = wordsFromBlocks(data.blocks);
  return {
    text: formatOcrText(data.text ?? ''),
    words,
    score: scoreOcrWords(words),
  };
}

/**
 * OCR one grayscale image through the shared strategy: clean-up,
 * deskew, sideways/upside-down handling and a confidence-based retry
 * when the first pass reads weakly (all part of the clean-up option).
 * Only the winning attempt's words go to the review list.
 */
async function ocrGray(gray, width, height, onProgress, collect = true) {
  const clean = els.optClean.checked;
  const threshold = els.optThreshold.checked ? 'otsu' : 'none';
  const res = await runOcrStrategy(gray, width, height, { clean, threshold },
    async (prepared) => recognizeBlob(await grayToBlob(prepared), onProgress),
    {
      beforeAttempt: () => {
        if (cancelled) throw new Error(t('stopped'));
      },
    });
  if (collect) collectedWords.push(...res.words);
  return { text: res.text, words: res.words, overlay: res.overlay, score: res.score };
}

/**
 * Render a colour display copy of the source, transformed exactly like
 * the OCR pipeline transformed it (quarter/half turn + deskew angle), so
 * word boxes map onto it by simple border subtraction (js/overlay.js).
 * Capped at 1600px on the long side: plenty for a phone screen, and the
 * JPEG blob is far lighter than keeping the full-size canvas around.
 */
async function makeDisplayUrl(source, srcW, srcH, overlay) {
  const turns = overlay?.turns ?? 0;
  const skew = overlay?.skew ?? 0;
  const swap = turns % 2 === 1;
  const rotW = swap ? srcH : srcW;
  const rotH = swap ? srcW : srcH;
  const scale = Math.min(1, 1600 / Math.max(rotW, rotH));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(rotW * scale));
  canvas.height = Math.max(1, Math.round(rotH * scale));
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate(((turns * 90 + skew) * Math.PI) / 180);
  ctx.scale(scale, scale);
  ctx.drawImage(source, -srcW / 2, -srcH / 2, srcW, srcH);
  const blob = await new Promise((resolve) =>
    canvas.toBlob(resolve, 'image/jpeg', 0.88));
  canvas.width = canvas.height = 0; // free memory
  return blob ? URL.createObjectURL(blob) : null;
}

/** Build the overlay payload for one OCR'd image/page, or null. */
async function buildOverlay(source, srcW, srcH, ocr) {
  if (!ocr?.overlay || !ocr.words?.length) return null;
  const boxes = toOverlayBoxes(ocr.words, ocr.overlay);
  if (!boxes.length) return null;
  const url = await makeDisplayUrl(source, srcW, srcH, ocr.overlay);
  if (!url) return null;
  overlayUrls.push(url);
  // width/height let the stage reserve the exact aspect ratio before
  // the image loads, so chips can never collapse below the image.
  return { url, boxes, width: ocr.overlay.width, height: ocr.overlay.height };
}

async function ocrImageFile(file, onProgress) {
  const clean = els.optClean.checked;
  const threshold = els.optThreshold.checked;
  if (!clean && !threshold) {
    // User asked for the image exactly as-is: no preprocessing at all.
    // Boxes are in natural image coordinates; decode once for the size.
    const res = await recognizeBlob(file, onProgress);
    collectedWords.push(...res.words);
    let overlay = null;
    try {
      const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' })
        .catch(() => createImageBitmap(file));
      const bmpW = bmp.width, bmpH = bmp.height;
      const boxes = toOverlayBoxes(res.words,
        { width: bmpW, height: bmpH, border: 0 });
      bmp.close?.();
      if (boxes.length) {
        const url = URL.createObjectURL(file);
        overlayUrls.push(url);
        overlay = { url, boxes, width: bmpW, height: bmpH };
      }
    } catch { /* overlay is a bonus; text result still stands */ }
    return { text: res.text, overlay };
  }
  let bitmap;
  try {
    // Respect EXIF orientation so portrait phone photos are not sideways.
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
      .catch(() => createImageBitmap(file));
  } catch {
    throw new Error(t('imageDecodeFailed', { name: file.name }));
  }
  try {
    const { gray, width, height } = sourceToGray(bitmap, bitmap.width, bitmap.height);
    const ocr = await ocrGray(gray, width, height, onProgress);
    const overlay = await buildOverlay(bitmap, bitmap.width, bitmap.height, ocr)
      .catch(() => null);
    return { text: ocr.text, overlay };
  } finally {
    bitmap.close?.();
  }
}

/* ---------------- PDF ---------------- */

async function getPdfjs() {
  if (pdfjsLib) return pdfjsLib;
  try {
    pdfjsLib = await import(PDFJS_URL);
  } catch {
    pdfjsLib = null; // allow a later retry once back online
    throw new Error(t('pdfLibMissing'));
  }
  pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER;
  return pdfjsLib;
}

async function ocrPdfPage(page, onProgress) {
  const base = page.getViewport({ scale: 1 });
  // One render + OCR pass at a pixel cap. Target ~300 DPI, but the cap
  // is what really decides on large pages: a 1191x1684 pt book page at
  // the 9 MP cap renders at only ~153 effective DPI.
  const renderPass = async (maxPixels, targetDpi) => {
    let scale = targetDpi / 72;
    let capped = false;
    if (base.width * scale * base.height * scale > maxPixels) {
      scale = Math.sqrt(maxPixels / (base.width * base.height));
      capped = true;
    }
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.floor(viewport.width);
    canvas.height = Math.floor(viewport.height);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    try {
      await page.render({ canvasContext: ctx, viewport }).promise;
      const { gray, width, height } = canvasToGray(canvas);
      const ocr = await ocrGray(gray, width, height, onProgress, false);
      // Display copy from the still-live colour render, then free it.
      const overlay = await buildOverlay(canvas, canvas.width, canvas.height, ocr)
        .catch(() => null);
      return { ocr, overlay, capped };
    } finally {
      canvas.width = canvas.height = 0; // free the render even on error/cancel
    }
  };

  let best = await renderPass(9_000_000, 300);
  const s = best.ocr.score;
  // Adaptive second pass, measured on real book pages: a sparse/weak
  // page re-rendered larger read far better (mean confidence 65 -> 83,
  // several words fixed), while dense pages gained nothing and cost
  // time/memory — so only sparse weak pages retry, at a raised cap,
  // and the retry must win on confidentChars to replace the first read.
  if (best.capped && s && s.words > 0 && s.words <= 60 && s.meanConfidence < 75) {
    const retry = await renderPass(14_000_000, 450);
    if (retry.ocr.score.confidentChars > s.confidentChars) best = retry;
  }
  collectedWords.push(...best.ocr.words);
  return { text: best.ocr.text, overlay: best.overlay };
}

/**
 * Returns [{title, text, source}] sections for one PDF.
 * Per page: exact text-layer extraction when it exists and is not garbled
 * (legacy Bijoy), otherwise render + OCR. Pages are handled one at a time.
 */
async function processPdf(file, report) {
  const pdfjs = await getPdfjs();
  const data = new Uint8Array(await file.arrayBuffer());
  let pdf;
  try {
    pdf = await pdfjs.getDocument({
      data,
      cMapUrl: 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.2.67/cmaps/',
      cMapPacked: true,
      standardFontDataUrl: 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.2.67/standard_fonts/',
    }).promise;
  } catch (err) {
    if (err?.name === 'PasswordException') {
      throw new Error(t('pdfPassword', { name: file.name }));
    }
    throw new Error(t('pdfOpenFailed', { name: file.name }));
  }
  const pages = parsePageRange(els.pageRange.value, pdf.numPages);
  if (!pages.length) {
    await pdf.destroy().catch(() => {});
    throw new Error(t('pageRangeInvalid', { name: file.name, total: pdf.numPages }));
  }
  const mode = els.pdfMode.value;
  const sections = [];
  let textPages = 0, ocrPages = 0, garbledPages = 0;
  try {
    for (let i = 0; i < pages.length; i++) {
      if (cancelled) break;
      const pageNo = pages[i];
      let page = null;
      try {
      page = await pdf.getPage(pageNo);
      const label = t('pageLabel', { name: file.name, page: pageNo, total: pdf.numPages });
      let text = '';
      let source = 'ocr';
      let overlay = null; // text-layer pages have no image to overlay on

      if (mode !== 'ocr') {
        const content = await page.getTextContent();
        const extracted = reconstructPdfText(content.items);
        const usable = extracted.replace(/\s/g, '').length >= 20;
        if (usable && !detectGarbled(extracted).garbled) {
          text = extracted;
          source = 'text';
          textPages++;
          report((i + 1) / pages.length, t('pdfTextExact', { label }));
        } else if (usable && mode === 'text') {
          text = extracted; // user forced text-only; keep even if garbled
          source = 'text';
          textPages++;
          report((i + 1) / pages.length, t('pdfTextGarbledWarn', { label }));
        } else if (usable) {
          garbledPages++;
          report(i / pages.length, t('pdfGarbledOcr', { label }));
        }
      }

      if (!text && mode !== 'text') {
        const pageOcr = await ocrPdfPage(page, (p) =>
          report((i + p) / pages.length, t('pdfOcrProgress', { label, pct: Math.round(p * 100) })));
        text = pageOcr.text;
        overlay = pageOcr.overlay;
        source = 'ocr';
        ocrPages++;
      }
      if (!text && mode === 'text') {
        text = t('noTextLayer');
        source = 'none';
      }

      sections.push({
        title: pdf.numPages > 1 ? t('pageTitle', { page: pageNo }) : null,
        text: text || t('noTextFound'),
        source,
        overlay,
      });
      } catch (err) {
        if (cancelled) throw err;
        console.error(err);
        sections.push({
          title: pdf.numPages > 1 ? t('pageTitle', { page: pageNo }) : null,
          text: t('pageFailed', { page: pageNo, message: err?.message ?? err }),
          source: 'none',
          overlay: null,
        });
      } finally {
        page?.cleanup();
      }
    }
  } finally {
    await pdf.destroy().catch(() => {});
  }
  return { sections, textPages, ocrPages, garbledPages, totalPages: pdf.numPages };
}

/* ---------------- run ---------------- */

els.btnCancel.addEventListener('click', async () => {
  cancelled = true;
  setStatus(t('stopping'));
  await resetWorker();
});

// Controls that must not change mid-run: the run reads them as it goes,
// so changing language/settings/queue halfway would mix two jobs.
const runLockedControls = () => [
  els.btnPick, els.btnCamera, els.langSelect, els.optClean,
  els.optThreshold, els.pdfMode, els.pageRange,
];
function setRunLocked(locked) {
  for (const el of runLockedControls()) el.disabled = locked;
  renderQueue(); // remove buttons follow the running flag too
}

els.btnStart.addEventListener('click', async () => {
  if (running || !queue.length) return;
  running = true;
  cancelled = false;
  collectedWords = [];
  revokeOverlayUrls();
  const runQueue = [...queue]; // snapshot: later edits cannot disturb this run
  els.btnStart.disabled = true;
  els.btnCancel.hidden = false;
  setRunLocked(true);
  setStatus('');
  setProgress(0, t('starting'));

  const outSections = [];
  const notes = [];
  try {
    for (let fi = 0; fi < runQueue.length; fi++) {
      if (cancelled) break;
      const item = runQueue[fi];
      const fileFrac = (inner) => (fi + inner) / runQueue.length;

      try {
        if (item.kind === 'image') {
          setProgress(fileFrac(0), t('imageOcr', { name: item.file.name }));
          const imgOcr = await ocrImageFile(item.file, (p) =>
            setProgress(fileFrac(p), t('imageOcrProgress', { name: item.file.name, pct: Math.round(p * 100) })));
          outSections.push({
            title: runQueue.length > 1 ? item.file.name : null,
            text: imgOcr.text || t('noTextFoundImage'),
            overlay: imgOcr.overlay,
          });
        } else {
          const res = await processPdf(item.file, (inner, label) => setProgress(fileFrac(inner), label));
          if (runQueue.length > 1) outSections.push({ title: item.file.name, text: '' });
          outSections.push(...res.sections);
          if (res.textPages) notes.push(t('noteTextPages', { n: res.textPages }));
          if (res.ocrPages) notes.push(t('noteOcrPages', { n: res.ocrPages }));
          if (res.garbledPages) notes.push(t('noteGarbledPages', { n: res.garbledPages }));
        }
      } catch (err) {
        if (cancelled) throw err;
        // One corrupt/unsupported file must not lose the whole batch.
        console.error(err);
        outSections.push({
          title: runQueue.length > 1 ? item.file.name : null,
          text: t('fileFailed', { name: item.file.name, message: err?.message ?? err }),
        });
        notes.push(t('noteFileFailed', { name: item.file.name }));
      }
      setProgress(fileFrac(1), t('fileDone', { name: item.file.name }));
    }

    if (cancelled) {
      setStatus(t('stoppedPartial'), 'error');
    } else {
      setStatus(`${t('done')}${notes.length ? ' (' + notes.join(' · ') + ')' : ''}`, 'ok');
    }
    showResult(outSections);
  } catch (err) {
    if (cancelled) {
      setStatus(t('stopped'), 'error');
      if (outSections.length) showResult(outSections);
    } else {
      console.error(err);
      setStatus(t('errorOccurred', { message: err?.message ?? err }), 'error');
    }
  } finally {
    running = false;
    els.btnCancel.hidden = true;
    setRunLocked(false);
    els.btnStart.disabled = queue.length === 0;
  }
});

/* ---------------- result + review ---------------- */

function revokeOverlayUrls() {
  for (const url of overlayUrls) URL.revokeObjectURL(url);
  overlayUrls = [];
}

let toastTimer = null;
function showToast(message) {
  els.toast.textContent = message;
  els.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { els.toast.hidden = true; }, 2200);
}

async function copyText(text, toastMessage) {
  let ok = false;
  try {
    await navigator.clipboard.writeText(text);
    ok = true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.append(ta);
    ta.select();
    try { ok = document.execCommand?.('copy') === true; } catch { ok = false; }
    ta.remove();
  }
  // Never claim "Copied" when nothing was copied.
  if (toastMessage) showToast(ok ? toastMessage : t('copyFailed'));
  return ok;
}

/* Lens-style overlay: one card per image / OCR'd PDF page, words
   drag-selectable like mouse text selection.
   Chips are percentage-positioned (js/overlay.js); font size follows the
   rendered box height via ResizeObserver so zoom stays readable. */
const stageObservers = new WeakMap();
function fitOverlayFonts(stage) {
  const h = stage.clientHeight;
  if (!h) return;
  for (const chipEl of stage.querySelectorAll('.overlay-word')) {
    chipEl.style.fontSize =
      `${overlayFontSize((Number(chipEl.dataset.h) / 100) * h)}px`;
  }
}

/* Free drag selection, like selecting text with a mouse: press
   anywhere on the image and drag as far as you like; every word
   between the start and the pointer, in reading order, highlights
   live. A plain tap on a word copies just that word; a drag ends in
   the sticky selection bar (preview + Copy + Clear); tapping empty
   image area clears. Shift+click extends from the last anchor.
   Pointer Events cover mouse, touch and pen with one code path.
   Trade-off: the stage sets touch-action:none (css/style.css) so a
   touch-drag selects instead of scrolling; the page still scrolls
   from anywhere outside the image. Selection is per image/page. */
function clearSelection() {
  selectionValue = '';
  selectionAnchor = null;
  selectionState = null;
  els.selectionBar.hidden = true;
  els.selectionPreview.textContent = '';
  for (const el of els.overlayList.querySelectorAll('.overlay-word.selected')) {
    el.classList.remove('selected');
  }
  for (const h of els.overlayList.querySelectorAll('.sel-handle')) h.hidden = true;
}

/* Position the two drag handles at the selection's first/last word,
   Lens-style, so the range can be adjusted after selecting. */
function placeHandles(section, boxes) {
  for (const s of resultSections) {
    if (s._handles) { s._handles.start.hidden = true; s._handles.end.hidden = true; }
  }
  if (!section._handles || !boxes.length) return;
  const first = boxes[0];
  const last = boxes[boxes.length - 1];
  const { start, end } = section._handles;
  start.style.left = `${first.left}%`;
  start.style.top = `calc(${first.top + first.height}% )`;
  end.style.left = `${last.left + last.width}%`;
  end.style.top = `calc(${last.top + last.height}% )`;
  start.hidden = false;
  end.hidden = false;
}

function showSelection(section, boxes, { bar = true } = {}) {
  const inRange = new Set(boxes);
  for (const el of els.overlayList.querySelectorAll('.overlay-word')) {
    el.classList.toggle('selected', inRange.has(el._box));
  }
  selectionValue = selectionText(boxes);
  selectionState = boxes.length ? { section, boxes } : null;
  els.selectionPreview.textContent = selectionValue;
  els.selectionBar.hidden = !bar || !selectionValue;
  if (bar && boxes.length) placeHandles(section, boxes);
}

async function tapWord(section, box) {
  selectionAnchor = { section, box };
  showSelection(section, [box]); // bar stays: Share/Search/Select-all ready
  navigator.vibrate?.(10);
  await copyText(box.text, t('wordCopied', { word: box.text }));
}

function attachDragSelection(stage, section) {
  const boxes = section.overlay.boxes;
  let drag = null; // { pointerId, anchor, current, startX, startY, moved, fromEmpty }
  let suppressClickUntil = 0;

  const boxAtEvent = (e) => {
    const chip = e.target.closest?.('.overlay-word');
    if (chip?._box) return { box: chip._box, fromEmpty: false };
    // Empty image area: snap to the nearest word so a drag can start
    // or end between words without pixel-perfect aim.
    const r = stage.getBoundingClientRect();
    const x = ((e.clientX - r.left) / r.width) * 100;
    const y = ((e.clientY - r.top) / r.height) * 100;
    return { box: nearestBox(boxes, x, y), fromEmpty: true };
  };

  const activePointers = new Map();
  let pinch = null; // { dist, zoom }
  stage.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (activePointers.size === 2) {
      // Second finger: pinch-zoom takes over, selection drag cancels.
      drag = null;
      const [a, b] = [...activePointers.values()];
      pinch = { dist: Math.hypot(a.x - b.x, a.y - b.y), zoom: stage._getZoom?.() ?? 1 };
      return;
    }
    if (!e.isPrimary) return;
    const handle = e.target.closest?.('.sel-handle');
    if (handle && selectionState?.section === section) {
      // Dragging a handle moves that end of the range; the other end anchors.
      e.preventDefault();
      const cur = selectionState.boxes;
      const anchor = handle.classList.contains('start') ? cur[cur.length - 1] : cur[0];
      drag = {
        pointerId: e.pointerId, anchor, current: anchor,
        startX: e.clientX, startY: e.clientY, moved: true, fromEmpty: false,
      };
      stage.setPointerCapture?.(e.pointerId);
      return;
    }
    const { box, fromEmpty } = boxAtEvent(e);
    if (!box) return;
    e.preventDefault(); // no image drag, no native text selection
    if (e.shiftKey && selectionAnchor?.section === section) {
      showSelection(section, rangeBoxes(boxes, selectionAnchor.box, box));
      suppressClickUntil = Date.now() + 400;
      return;
    }
    drag = {
      pointerId: e.pointerId, anchor: box, current: box,
      startX: e.clientX, startY: e.clientY, moved: false, fromEmpty,
    };
    stage.setPointerCapture?.(e.pointerId);
    if (!fromEmpty) showSelection(section, [box], { bar: false });
  });

  stage.addEventListener('pointermove', (e) => {
    if (activePointers.has(e.pointerId)) {
      activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    }
    if (pinch && activePointers.size === 2) {
      const [a, b] = [...activePointers.values()];
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      if (pinch.dist > 0) stage._setZoom?.(pinch.zoom * (dist / pinch.dist));
      return;
    }
    if (!drag || e.pointerId !== drag.pointerId) return;
    if (Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) > 6) {
      drag.moved = true;
    }
    if (!drag.moved) return;
    const { box } = boxAtEvent(e);
    if (!box) return;
    drag.current = box;
    showSelection(section, rangeBoxes(boxes, drag.anchor, box));
  });

  const finish = async (e) => {
    activePointers.delete(e.pointerId);
    if (activePointers.size < 2) pinch = null;
    if (!drag || e.pointerId !== drag.pointerId) return;
    const done = drag;
    drag = null;
    suppressClickUntil = Date.now() + 400;
    if (!done.moved) {
      // Plain tap: empty area clears, a word copies itself.
      if (done.fromEmpty) clearSelection();
      else await tapWord(section, done.anchor);
      return;
    }
    selectionAnchor = { section, box: done.anchor };
    showSelection(section, rangeBoxes(boxes, done.anchor, done.current));
    navigator.vibrate?.(10);
  };
  stage.addEventListener('pointerup', finish);
  stage.addEventListener('pointercancel', (e) => {
    activePointers.delete(e.pointerId);
    if (activePointers.size < 2) pinch = null;
    if (drag?.pointerId === e.pointerId) drag = null; // aborted: no tap action
    suppressClickUntil = Date.now() + 400;
  });

  // Chips stay real buttons for keyboard users: Enter/Space fires a
  // click with detail 0 (pointer taps are handled above and the
  // follow-up click suppressed). Shift+click extends the range.
  stage.addEventListener('dblclick', (e) => {
    e.preventDefault();
    const z = stage._getZoom?.() ?? 1;
    stage._setZoom?.(z > 1 ? 1 : 2);
  });
  stage.addEventListener('click', async (e) => {
    if (Date.now() < suppressClickUntil) return;
    const chip = e.target.closest?.('.overlay-word');
    if (!chip?._box) return;
    if (e.shiftKey && selectionAnchor?.section === section) {
      showSelection(section, rangeBoxes(boxes, selectionAnchor.box, chip._box));
    } else if (e.detail === 0) {
      await tapWord(section, chip._box);
    }
  });
}

els.selectionCopy.addEventListener('click', async () => {
  if (selectionValue) await copyText(selectionValue, t('copied'));
});
els.selectionClear.addEventListener('click', clearSelection);
els.selectionAll.addEventListener('click', () => {
  if (!selectionState) return;
  const { section } = selectionState;
  selectionAnchor = { section, box: section.overlay.boxes[0] };
  showSelection(section, section.overlay.boxes);
});
els.selectionShare.addEventListener('click', async () => {
  if (!selectionValue) return;
  if (navigator.share) {
    try { await navigator.share({ text: selectionValue }); return; }
    catch { /* user cancelled or share failed: fall through to copy */ }
  }
  await copyText(selectionValue, t('copied'));
});
els.selectionSearch.addEventListener('click', () => {
  if (!selectionValue) return;
  const q = encodeURIComponent(selectionValue.slice(0, 500));
  window.open(`https://www.google.com/search?q=${q}`, '_blank', 'noopener');
});
els.btnSelectAll.addEventListener('click', () => {
  els.result.focus();
  els.result.select();
});

function renderOverlay() {
  clearSelection();
  els.overlayList.innerHTML = '';
  const withOverlay = resultSections.filter((s) => s.overlay?.boxes?.length);
  for (const section of withOverlay) {
    const card = document.createElement('div');
    card.className = 'overlay-card';
    if (section.title) {
      const title = document.createElement('p');
      title.className = 'overlay-title';
      title.textContent = section.title;
      card.append(title);
    }
    const frame = document.createElement('div');
    frame.className = 'overlay-frame';
    const stage = document.createElement('div');
    stage.className = 'overlay-stage';
    stage.dir = 'ltr'; // image coordinates are physical, never mirrored
    if (section.overlay.width && section.overlay.height) {
      stage.style.aspectRatio =
        `${section.overlay.width} / ${section.overlay.height}`;
    }
    const img = document.createElement('img');
    img.src = section.overlay.url;
    img.alt = section.title ?? '';
    img.draggable = false;
    stage.append(img);
    for (const box of section.overlay.boxes) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `overlay-word${box.low ? ' low' : ''}`;
      b.textContent = box.text;
      b.dataset.h = box.height;
      b.style.left = `${box.left}%`;
      b.style.top = `${box.top}%`;
      b.style.width = `${box.width}%`;
      b.style.height = `${box.height}%`;
      b.setAttribute('aria-label', box.text);
      b._box = box;
      stage.append(b);
    }
    const handleStart = document.createElement('div');
    handleStart.className = 'sel-handle start';
    handleStart.hidden = true;
    const handleEnd = document.createElement('div');
    handleEnd.className = 'sel-handle end';
    handleEnd.hidden = true;
    stage.append(handleStart, handleEnd);
    section._stage = stage;
    section._handles = { start: handleStart, end: handleEnd };
    attachDragSelection(stage, section);
    frame.append(stage);

    // Zoom: widen the stage inside its scrollable frame (100%..300%).
    let zoom = 1;
    const tools = document.createElement('div');
    tools.className = 'overlay-tools';
    const zoomOut = document.createElement('button');
    zoomOut.type = 'button'; zoomOut.className = 'zoom-btn';
    zoomOut.textContent = '−'; zoomOut.disabled = true;
    zoomOut.setAttribute('aria-label', t('zoomOut'));
    const zoomIn = document.createElement('button');
    zoomIn.type = 'button'; zoomIn.className = 'zoom-btn';
    zoomIn.textContent = '+';
    zoomIn.setAttribute('aria-label', t('zoomIn'));
    const spacer = document.createElement('span');
    spacer.className = 'spacer';
    const setZoom = (next) => {
      zoom = Math.max(1, Math.min(3, next));
      stage.style.width = `${zoom * 100}%`;
      zoomOut.disabled = zoom <= 1;
      zoomIn.disabled = zoom >= 3;
      requestAnimationFrame(() => fitOverlayFonts(stage));
    };
    stage._getZoom = () => zoom;
    stage._setZoom = setZoom;
    zoomIn.addEventListener('click', () => setZoom(zoom + 0.5));
    zoomOut.addEventListener('click', () => setZoom(zoom - 0.5));
    tools.append(spacer, zoomOut, zoomIn);

    card.append(frame, tools);
    els.overlayList.append(card);

    if ('ResizeObserver' in window) {
      const ro = new ResizeObserver(() => fitOverlayFonts(stage));
      ro.observe(stage);
      stageObservers.set(stage, ro);
    }
    img.addEventListener('load', () => fitOverlayFonts(stage));
  }
  // No overlay anywhere (e.g. text-layer PDF only): text view is the result.
  const hasOverlay = withOverlay.length > 0;
  els.viewOverlayBtn.disabled = !hasOverlay;
  setResultView(hasOverlay ? resultView : 'text');
}

function setResultView(view) {
  resultView = view;
  const overlayActive = view === 'overlay';
  els.overlayView.hidden = !overlayActive;
  els.textView.hidden = overlayActive;
  els.viewOverlayBtn.classList.toggle('active', overlayActive);
  els.viewTextBtn.classList.toggle('active', !overlayActive);
  els.viewOverlayBtn.setAttribute('aria-selected', String(overlayActive));
  els.viewTextBtn.setAttribute('aria-selected', String(!overlayActive));
  if (overlayActive) {
    requestAnimationFrame(() => {
      for (const stage of els.overlayList.querySelectorAll('.overlay-stage')) {
        fitOverlayFonts(stage);
      }
    });
  }
}
els.viewOverlayBtn.addEventListener('click', () => setResultView('overlay'));
els.viewTextBtn.addEventListener('click', () => setResultView('text'));

function showResult(sections) {
  resultSections = sections;
  const text = sections
    .map((s) => (s.title ? `===== ${s.title} =====\n\n${s.text}` : s.text))
    .join('\n\n')
    .trim();
  els.result.value = text;
  // Arabic-dominant result reads right-to-left; mixed stays auto per line.
  const arabic = (text.match(/[\u0600-\u06FF]/g) ?? []).length;
  const other = (text.match(/[\u0980-\u09FFA-Za-z]/g) ?? []).length;
  els.result.dir = arabic > other ? 'rtl' : 'auto';
  els.resultCard.hidden = false;
  resultView = 'overlay'; // Lens view first when boxes exist
  renderOverlay();
  updateStats();
  renderReview();
  els.resultCard.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function updateStats() {
  const text = els.result.value;
  const words = text.split(/\s+/).filter(Boolean).length;
  els.resultStats.textContent = text ? t('stats', { words, chars: [...text].length }) : '';
}

function chip(word, extra, onClick) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'chip';
  b.innerHTML = '';
  b.append(document.createTextNode(word));
  if (extra) {
    const s = document.createElement('span');
    s.className = 'conf';
    s.textContent = ` ${extra}`;
    b.append(s);
  }
  b.addEventListener('click', onClick);
  return b;
}

function renderReview() {
  const low = lowConfidenceWords(collectedWords, 75).slice(0, 60);
  const unknown = findUnknownWords(els.result.value, WORDLIST, personalDict).slice(0, 60);

  els.lowConfList.innerHTML = '';
  for (const w of low) {
    const sug = suggestCorrection(w.word, WORDLIST);
    els.lowConfList.append(chip(w.word, sug ? `${w.confidence}% → ${sug}?` : `${w.confidence}%`,
      () => openFix(w.word, t('lowConfContext', { conf: w.confidence }), sug)));
  }
  els.lowConfWrap.hidden = low.length === 0;

  els.unknownList.innerHTML = '';
  for (const w of unknown) {
    const sug = suggestCorrection(w.word, WORDLIST);
    els.unknownList.append(chip(w.word, sug ? `→ ${sug}?` : (w.count > 1 ? `×${w.count}` : ''),
      () => openFix(w.word, t('unknownContext'), sug)));
  }
  els.unknownWrap.hidden = unknown.length === 0;
  els.review.hidden = low.length === 0 && unknown.length === 0;
}

let editTimer = null;
els.result.addEventListener('input', () => {
  updateStats();
  clearTimeout(editTimer);
  editTimer = setTimeout(renderReview, 600);
});

/* fix dialog */
function openFix(word, context, suggestion = null) {
  fixTarget = word;
  els.fixContext.textContent = context;
  // Prefill the dictionary suggestion when there is one; the user
  // still decides — nothing is replaced until they tap Replace.
  els.fixInput.value = suggestion ?? word;
  if (!els.fixDialog.open) els.fixDialog.showModal();
  els.fixInput.focus();
  els.fixInput.select();
}
$('fix-replace').addEventListener('click', () => {
  const replacement = els.fixInput.value.trim();
  if (fixTarget && replacement && replacement !== fixTarget) {
    els.result.value = els.result.value.split(fixTarget).join(replacement);
    collectedWords = collectedWords.filter((w) => w.text !== fixTarget);
    updateStats();
    renderReview();
    setStatus(t('replacedMsg', { from: fixTarget, to: replacement }), 'ok');
  }
  els.fixDialog.close();
});
$('fix-add-dict').addEventListener('click', () => {
  const word = els.fixInput.value.trim() || fixTarget;
  if (word) {
    personalDict.add(/[\u0600-\u06FF]/.test(word) ? word.replace(/[\u064B-\u0652\u0670\u0640]/g, '') : /[\u0980-\u09FF]/.test(word) ? word : word.toLowerCase());
    savePersonal();
    collectedWords = collectedWords.filter((w) => w.text !== fixTarget);
    renderReview();
    setStatus(t('addedDictMsg', { word }), 'ok');
  }
  els.fixDialog.close();
});

/* copy + download */
$('btn-copy').addEventListener('click', async () => {
  await copyText(els.result.value, t('copied'));
  setStatus(t('copied'), 'ok');
});

function download(filename, content, type) {
  const blob = new Blob([content], { type });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
$('btn-download-txt').addEventListener('click', () =>
  download('ocr-result.txt', els.result.value, 'text/plain;charset=utf-8'));
$('btn-download-md').addEventListener('click', () => {
  const md = toMarkdown(els.result.value).replace(/^===== (.+?) =====$/gm, '## $1');
  download('ocr-result.md', md, 'text/markdown;charset=utf-8');
});
$('btn-clear').addEventListener('click', () => {
  els.result.value = '';
  collectedWords = [];
  resultSections = [];
  revokeOverlayUrls();
  renderOverlay();
  updateStats();
  renderReview();
});

/* ---------------- installed-app updates ---------------- */

// Only the bundled Android/desktop apps check for updates: the website
// is always the latest deploy. BUILD_INFO is stamped at bundle time by
// apps/shared/prepare-web.mjs (platform + version); on the web it says
// platform "web" and everything below stays hidden and silent. The
// check runs once on launch and on the manual button tap — nothing
// else, no tracking, and any failure (offline, rate limit) is silent
// on launch and a short toast on manual tap.
let pendingUpdate = null; // { version, url } when a newer release exists

function renderUpdateBanner() {
  if (!pendingUpdate) { els.updateBanner.hidden = true; return; }
  els.updateText.textContent = t('updateAvailable', { version: pendingUpdate.version });
  els.updateDownload.href = pendingUpdate.url;
  els.updateBanner.hidden = false;
}

async function checkForUpdates(manual) {
  if (BUILD_INFO.platform === 'web') return;
  if (manual) showToast(t('updateChecking'));
  try {
    const res = await fetch(RELEASES_API_URL, {
      headers: { Accept: 'application/vnd.github+json' },
      signal: AbortSignal.timeout?.(10000),
    });
    if (!res.ok) throw new Error(`releases API ${res.status}`);
    const abi = detectAbi(
      navigator.userAgent,
      navigator.userAgentData?.platform ?? navigator.platform ?? '',
    );
    const result = evaluateRelease(BUILD_INFO, await res.json(), abi);
    if (result.state === 'update') {
      pendingUpdate = result;
      renderUpdateBanner();
    } else if (manual) {
      showToast(t(result.state === 'current' ? 'updateCurrent' : 'updateFailed'));
    }
  } catch {
    if (manual) showToast(t('updateFailed')); // launch check stays silent
  }
}

if (BUILD_INFO.platform !== 'web') {
  els.updateCheckWrap.hidden = false;
  els.btnCheckUpdates.addEventListener('click', () => checkForUpdates(true));
  els.updateDismiss.addEventListener('click', () => {
    pendingUpdate = null;
    renderUpdateBanner();
  });
  // Download opens in the system browser (target=_blank): Android then
  // offers to install the APK over the current app. Nothing is
  // downloaded or installed silently.
  checkForUpdates(false);
}

/* PWA: cache the app shell + CDN libraries for offline use after first load */
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js')
    .then((reg) => {
      els.offlineNote.hidden = false;
      reg.update().catch(() => {}); // check for a newer shell now
    })
    .catch(() => {});
  // Self-healing updates: when a new service worker takes control,
  // reload once so the page never runs a mix of old/new files (the
  // stale-CSS overlay bug). sessionStorage guards against loops.
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    try {
      if (sessionStorage.getItem('local-ocr-sw-reloaded')) return;
      sessionStorage.setItem('local-ocr-sw-reloaded', '1');
    } catch { return; } // storage blocked: never risk a reload loop
    location.reload();
  });
}
applyLanguage(uiLang);

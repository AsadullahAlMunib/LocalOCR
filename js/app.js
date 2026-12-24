import {
  formatOcrText, reconstructPdfText, detectGarbled, parsePageRange,
  findUnknownWords, lowConfidenceWords, wordsFromBlocks, toMarkdown,
} from './text-utils.js';
import { WORDLIST } from './wordlist.js';
import { STRINGS, UI_LANGUAGES, DEFAULT_UI_LANGUAGE } from './i18n.js';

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

const personalDict = new Set(JSON.parse(localStorage.getItem(PERSONAL_KEY) ?? '[]'));
const savePersonal = () => localStorage.setItem(PERSONAL_KEY, JSON.stringify([...personalDict]));

/* ----------------- interface language (i18n) ----------------- */

// Interface language is separate from the OCR text language (langSelect).
// Default is English; the choice is remembered on this device.
let uiLang = UI_LANGUAGES.includes(localStorage.getItem(UI_LANG_KEY))
  ? localStorage.getItem(UI_LANG_KEY)
  : DEFAULT_UI_LANGUAGE;

/** Translate a UI string key, filling {placeholders} from params. */
function t(key, params = {}) {
  const template = STRINGS[uiLang]?.[key] ?? STRINGS.en[key] ?? key;
  return template.replace(/\{(\w+)\}/g, (_, name) => params[name] ?? '');
}

function applyLanguage(next) {
  uiLang = UI_LANGUAGES.includes(next) ? next : DEFAULT_UI_LANGUAGE;
  localStorage.setItem(UI_LANG_KEY, uiLang);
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
  updateStats();
  if (!running) { setStatus(''); els.progressText.textContent = ''; }
}

els.uiLangSelect.addEventListener('change', () => applyLanguage(els.uiLangSelect.value));

/* ---------------- file queue ---------------- */

function kindOf(file) {
  if (file.type === 'application/pdf' || /\.pdf$/i.test(file.name)) return 'pdf';
  if (file.type.startsWith('image/')) return 'image';
  return null;
}

function addFiles(fileList) {
  let added = 0, skipped = 0;
  for (const file of fileList) {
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
  if (added) setStatus(t('filesAdded', { n: added }), 'ok');
  if (skipped) setStatus(t('filesSkipped', { n: skipped }), 'error');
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
    li.querySelector('.remove').addEventListener('click', () => {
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

/* ---------------- image preprocessing ---------------- */

/**
 * Draw a bitmap/canvas to a canvas, optionally upscaling small images,
 * converting to grayscale with contrast stretch, and/or Otsu thresholding.
 * Returns a PNG Blob ready for Tesseract.
 */
async function preprocessToBlob(source, srcW, srcH) {
  const clean = els.optClean.checked;
  const threshold = els.optThreshold.checked;
  if (!clean && !threshold) return null; // caller uses the original

  // Upscale small images (OCR likes ~2000px wide), cap huge ones for memory.
  let scale = 1;
  if (srcW < 1600) scale = Math.min(3, 1600 / srcW);
  const maxPixels = 14_000_000;
  if (srcW * scale * srcH * scale > maxPixels) {
    scale = Math.sqrt(maxPixels / (srcW * srcH));
  }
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

  const img = ctx.getImageData(0, 0, w, h);
  const d = img.data;
  const gray = new Uint8ClampedArray(w * h);
  const hist = new Array(256).fill(0);
  for (let i = 0, p = 0; i < d.length; i += 4, p++) {
    const g = (0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]) | 0;
    gray[p] = g;
    hist[g]++;
  }

  if (clean) {
    // Contrast stretch between the 1st and 99th percentile.
    const total = w * h;
    let lo = 0, hi = 255, acc = 0;
    for (let i = 0; i < 256; i++) { acc += hist[i]; if (acc >= total * 0.01) { lo = i; break; } }
    acc = 0;
    for (let i = 255; i >= 0; i--) { acc += hist[i]; if (acc >= total * 0.01) { hi = i; break; } }
    if (hi > lo + 10) {
      const factor = 255 / (hi - lo);
      for (let p = 0; p < gray.length; p++) {
        gray[p] = Math.max(0, Math.min(255, (gray[p] - lo) * factor));
      }
    }
  }

  if (threshold) {
    // Otsu's method.
    const total = w * h;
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
    for (let p = 0; p < gray.length; p++) gray[p] = gray[p] > cut ? 255 : 0;
  }

  for (let i = 0, p = 0; i < d.length; i += 4, p++) {
    d[i] = d[i + 1] = d[i + 2] = gray[p];
    d[i + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
}

/* ---------------- OCR worker ---------------- */

async function getWorker() {
  if (worker && workerLang === lang) return worker;
  if (worker) { await worker.terminate().catch(() => {}); worker = null; }
  if (typeof Tesseract === 'undefined') {
    throw new Error(t('ocrLibMissing'));
  }
  setStatus(t('enginePreparing'));
  worker = await Tesseract.createWorker(lang, 1, {
    cacheMethod: 'write', // language data cached in IndexedDB -> offline next time
    logger: (m) => {
      if (m.status === 'recognizing text') progressCallback?.(m.progress);
      else if (m.status?.includes('language')) {
        setProgress(0, t('langFileLoading', { pct: Math.round((m.progress ?? 0) * 100) }));
      }
    },
  });
  workerLang = lang;
  return worker;
}

async function ocrBlob(blob, onProgress) {
  progressCallback = onProgress;
  const w = await getWorker();
  const { data } = await w.recognize(blob, {}, { text: true, blocks: true });
  collectedWords.push(...wordsFromBlocks(data.blocks));
  return formatOcrText(data.text ?? '');
}

async function ocrImageFile(file, onProgress) {
  let blob = null;
  try {
    const bitmap = await createImageBitmap(file);
    blob = await preprocessToBlob(bitmap, bitmap.width, bitmap.height);
    bitmap.close?.();
  } catch { /* fall through with original file */ }
  return ocrBlob(blob ?? file, onProgress);
}

/* ---------------- PDF ---------------- */

async function getPdfjs() {
  if (pdfjsLib) return pdfjsLib;
  pdfjsLib = await import(PDFJS_URL);
  pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER;
  return pdfjsLib;
}

async function ocrPdfPage(page, onProgress) {
  const base = page.getViewport({ scale: 1 });
  // Target ~300 DPI, but cap total pixels so a phone does not run out of memory.
  let scale = 300 / 72;
  const maxPixels = 9_000_000;
  if (base.width * scale * base.height * scale > maxPixels) {
    scale = Math.sqrt(maxPixels / (base.width * base.height));
  }
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.floor(viewport.width);
  canvas.height = Math.floor(viewport.height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, viewport }).promise;

  let blob = await preprocessToBlob(canvas, canvas.width, canvas.height);
  if (!blob) blob = await new Promise((r) => canvas.toBlob(r, 'image/png'));
  canvas.width = canvas.height = 0; // free memory before OCR
  return ocrBlob(blob, onProgress);
}

/**
 * Returns [{title, text, source}] sections for one PDF.
 * Per page: exact text-layer extraction when it exists and is not garbled
 * (legacy Bijoy), otherwise render + OCR. Pages are handled one at a time.
 */
async function processPdf(file, report) {
  const pdfjs = await getPdfjs();
  const data = new Uint8Array(await file.arrayBuffer());
  const pdf = await pdfjs.getDocument({
    data,
    cMapUrl: 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.2.67/cmaps/',
    cMapPacked: true,
    standardFontDataUrl: 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.2.67/standard_fonts/',
  }).promise;
  const pages = parsePageRange(els.pageRange.value, pdf.numPages);
  const mode = els.pdfMode.value;
  const sections = [];
  let textPages = 0, ocrPages = 0, garbledPages = 0;

  for (let i = 0; i < pages.length; i++) {
    if (cancelled) break;
    const pageNo = pages[i];
    const page = await pdf.getPage(pageNo);
    const label = t('pageLabel', { name: file.name, page: pageNo, total: pdf.numPages });
    let text = '';
    let source = 'ocr';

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
      text = await ocrPdfPage(page, (p) =>
        report((i + p) / pages.length, t('pdfOcrProgress', { label, pct: Math.round(p * 100) })));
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
    });
    page.cleanup();
  }
  await pdf.destroy().catch(() => {});
  return { sections, textPages, ocrPages, garbledPages, totalPages: pdf.numPages };
}

/* ---------------- run ---------------- */

els.btnCancel.addEventListener('click', async () => {
  cancelled = true;
  setStatus(t('stopping'));
  if (worker) { await worker.terminate().catch(() => {}); worker = null; workerLang = null; }
});

els.btnStart.addEventListener('click', async () => {
  if (running || !queue.length) return;
  running = true;
  cancelled = false;
  collectedWords = [];
  els.btnStart.disabled = true;
  els.btnCancel.hidden = false;
  setStatus('');
  setProgress(0, t('starting'));

  const outSections = [];
  const notes = [];
  try {
    for (let fi = 0; fi < queue.length; fi++) {
      if (cancelled) break;
      const item = queue[fi];
      const fileFrac = (inner) => (fi + inner) / queue.length;

      if (item.kind === 'image') {
        setProgress(fileFrac(0), t('imageOcr', { name: item.file.name }));
        const text = await ocrImageFile(item.file, (p) =>
          setProgress(fileFrac(p), t('imageOcrProgress', { name: item.file.name, pct: Math.round(p * 100) })));
        outSections.push({
          title: queue.length > 1 ? item.file.name : null,
          text: text || t('noTextFoundImage'),
        });
      } else {
        const res = await processPdf(item.file, (inner, label) => setProgress(fileFrac(inner), label));
        if (queue.length > 1) outSections.push({ title: item.file.name, text: '' });
        outSections.push(...res.sections);
        if (res.textPages) notes.push(t('noteTextPages', { n: res.textPages }));
        if (res.ocrPages) notes.push(t('noteOcrPages', { n: res.ocrPages }));
        if (res.garbledPages) notes.push(t('noteGarbledPages', { n: res.garbledPages }));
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
    els.btnStart.disabled = queue.length === 0;
  }
});

/* ---------------- result + review ---------------- */

function showResult(sections) {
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
    els.lowConfList.append(chip(w.word, `${w.confidence}%`, () => openFix(w.word, t('lowConfContext', { conf: w.confidence }))));
  }
  els.lowConfWrap.hidden = low.length === 0;

  els.unknownList.innerHTML = '';
  for (const w of unknown) {
    els.unknownList.append(chip(w.word, w.count > 1 ? `×${w.count}` : '', () =>
      openFix(w.word, t('unknownContext'))));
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
function openFix(word, context) {
  fixTarget = word;
  els.fixContext.textContent = context;
  els.fixInput.value = word;
  els.fixDialog.showModal();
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
  try {
    await navigator.clipboard.writeText(els.result.value);
    setStatus(t('copied'), 'ok');
  } catch {
    els.result.select();
    document.execCommand?.('copy');
    setStatus(t('copiedFallback'), 'ok');
  }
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
  updateStats();
  renderReview();
});

/* PWA: cache the app shell + CDN libraries for offline use after first load */
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js')
    .then(() => { els.offlineNote.hidden = false; })
    .catch(() => {});
}
applyLanguage(uiLang);

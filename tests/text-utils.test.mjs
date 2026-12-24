import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  formatOcrText, tidyPunctuation, reconstructPdfText, detectGarbled,
  parsePageRange, findUnknownWords, lowConfidenceWords, charAccuracy, fixArabicOrder,
} from '../js/text-utils.js';
import { WORDLIST } from '../js/wordlist.js';

test('formatOcrText joins wrapped lines, keeps paragraph breaks', () => {
  const raw = 'বাংলাদেশ একটি সুন্দর দেশ। এখানে অনেক\nনদী আছে এবং মানুষ খুবই অতিথিপরায়ণ।\n\nদ্বিতীয় অনুচ্ছেদ এখানে শুরু।';
  const out = formatOcrText(raw);
  assert.equal(out,
    'বাংলাদেশ একটি সুন্দর দেশ। এখানে অনেক নদী আছে এবং মানুষ খুবই অতিথিপরায়ণ।\n\nদ্বিতীয় অনুচ্ছেদ এখানে শুরু।');
});

test('formatOcrText preserves bullet and numbered lists', () => {
  const raw = 'করণীয়:\n- প্রথম কাজটি শেষ করো\n- দ্বিতীয় কাজ\n১. এক নম্বর\n২. দুই নম্বর';
  const out = formatOcrText(raw);
  assert.match(out, /- প্রথম কাজটি শেষ করো/);
  assert.match(out, /১\. এক নম্বর/);
  assert.match(out, /- প্রথম কাজটি শেষ করো\n- দ্বিতীয় কাজ/);
});

test('formatOcrText joins hyphenated English words', () => {
  assert.equal(
    formatOcrText('This is informa-\ntion about the\nnew system.'),
    'This is information about the new system.');
});

test('tidyPunctuation fixes danda spacing and | misread', () => {
  assert.equal(tidyPunctuation('সে গেল।তারপর এল ।'), 'সে গেল। তারপর এল।');
  assert.equal(tidyPunctuation('আমি বাড়ি গেলাম|'), 'আমি বাড়ি গেলাম।');
  assert.equal(tidyPunctuation('Hello , world !'), 'Hello, world!');
});

test('reconstructPdfText groups items into lines/paragraphs/headings', () => {
  const item = (str, x, y, size = 12, width = null) => ({
    str, transform: [size, 0, 0, size, x, y],
    width: width ?? str.length * size * 0.5, height: size, hasEOL: false,
  });
  const items = [
    item('অধ্যায় এক', 72, 720, 20),
    item('বাংলাদেশ একটি', 72, 680), item('সুন্দর দেশ।', 220, 680),
    item('এখানে অনেক নদী আছে।', 72, 660),
    item('নতুন অনুচ্ছেদ শুরু হলো এখানে।', 72, 610),
  ];
  const out = reconstructPdfText(items, { markdownHeadings: true });
  assert.match(out, /^## অধ্যায় এক/);
  assert.match(out, /বাংলাদেশ একটি সুন্দর দেশ। এখানে অনেক নদী আছে।/);
  assert.match(out, /\n\nনতুন অনুচ্ছেদ/);
});

test('detectGarbled flags Bijoy gibberish, not real Bangla/English', () => {
  const bijoy = 'Avwg evsjv †`‡k _vK‡Z fv‡jvevwm| ‡m K‡i‡Q Ges Zvi evwo ‡Z n‡q‡Q| ' +
    'K…lK g‡vV KvR K‡i| Avgv‡`i ‡`k evsjv‡`k|';
  assert.equal(detectGarbled(bijoy).garbled, true, JSON.stringify(detectGarbled(bijoy)));

  const bangla = 'আমি বাংলাদেশে থাকতে ভালোবাসি। সে কাজ করেছে এবং তার বাড়িতে হয়েছে। কৃষক মাঠে কাজ করে।';
  assert.equal(detectGarbled(bangla).garbled, false);

  const english = 'The quick brown fox jumps over the lazy dog. ' +
    'Science and technology are changing the world every day.';
  assert.equal(detectGarbled(english).garbled, false);
});

test('parsePageRange handles ranges, lists, open ends, junk', () => {
  assert.deepEqual(parsePageRange('', 5), [1, 2, 3, 4, 5]);
  assert.deepEqual(parsePageRange('1-3, 5', 10), [1, 2, 3, 5]);
  assert.deepEqual(parsePageRange('8-', 10), [8, 9, 10]);
  assert.deepEqual(parsePageRange('-2', 10), [1, 2]);
  assert.deepEqual(parsePageRange('99, abc, 2', 10), [2]);
});

test('findUnknownWords flags misspellings, respects personal dict', () => {
  const text = 'বাংলাদেশ একটি সুন্দর দেশ। কম্পিউটারর বিজ্ঞানন গুরুত্বপূর্ণ। NASA Dhaka';
  const unknown = findUnknownWords(text, WORDLIST, new Set());
  const words = unknown.map((u) => u.word);
  assert.ok(words.includes('কম্পিউটারর'), words.join(','));
  assert.ok(!words.includes('বাংলাদেশ'));
  assert.ok(!words.includes('NASA'));
  const withPersonal = findUnknownWords(text, WORDLIST, new Set(['কম্পিউটারর']));
  assert.ok(!withPersonal.map((u) => u.word).includes('কম্পিউটারর'));
});

test('lowConfidenceWords dedupes and sorts worst first', () => {
  const out = lowConfidenceWords([
    { text: 'বাংলা', confidence: 95 },
    { text: 'কম্পিউটারর', confidence: 40 },
    { text: 'কম্পিউটারর', confidence: 55 },
    { text: '123', confidence: 10 },
  ]);
  assert.deepEqual(out, [{ word: 'কম্পিউটারর', confidence: 40 }]);
});

test('charAccuracy measures similarity', () => {
  assert.equal(charAccuracy('বাংলা দেশ', 'বাংলা  দেশ'), 1);
  assert.ok(charAccuracy('বাংলাদেশ', 'বাংলাদে') > 0.85);
  assert.ok(charAccuracy('hello world', 'xyz') < 0.5);
});

test('Arabic: punctuation tidy, diacritics preserved', () => {
  assert.equal(tidyPunctuation('السلام عليكم ، كيف حالك ؟'), 'السلام عليكم، كيف حالك؟');
  const vocalised = 'بِسْمِ اللَّهِ الرَّحْمَٰنِ الرَّحِيمِ';
  assert.equal(formatOcrText(vocalised), vocalised);
});

test('Arabic PDF line: items read right-to-left', () => {
  const item = (str, x, y = 700, size = 14) => ({
    str, transform: [size, 0, 0, size, x, y],
    width: str.length * size * 0.5, height: size, hasEOL: false,
  });
  // Visually the first Arabic word sits on the right, the second on the
  // left, so reading order is right-to-left.
  const out = reconstructPdfText([item('نور', 100), item('العلم', 300)]);
  assert.equal(out, 'العلم نور');
});

test('detectGarbled flags Arabic presentation forms', () => {
  const legacy = '\uFE8D\uFEDF\uFE8E\uFEE0\uFEF3 '.repeat(8);
  assert.equal(detectGarbled(legacy).garbled, true);
  const real = 'العلم نور والجهل ظلام. القراءة مفتاح المعرفة والحكمة في كل زمان ومكان.';
  assert.equal(detectGarbled(real).garbled, false);
});

test('findUnknownWords: Arabic diacritic-insensitive, flags typos', () => {
  const unknown = findUnknownWords('الْعِلْمُ نُورٌ والكتتاب مفيد', WORDLIST, new Set())
    .map((u) => u.word);
  assert.ok(!unknown.includes('الْعِلْمُ'), unknown.join(','));
  assert.ok(unknown.includes('والكتتاب'), unknown.join(','));
});

test('fixArabicOrder reverses visual-order Arabic, leaves real Arabic alone', () => {
  assert.equal(fixArabicOrder('مالظ لهجلاو رون ملعلا'), 'العلم نور والجهل ظلام');
  assert.equal(fixArabicOrder('العلم نور والجهل ظلام'), 'العلم نور والجهل ظلام');
  assert.equal(fixArabicOrder('বাংলাদেশ একটি সুন্দর দেশ'), 'বাংলাদেশ একটি সুন্দর দেশ');
});

test('tidyPunctuation: spaced pipe after Bangla becomes danda; bidi marks stripped', () => {
  assert.equal(formatOcrText('এটি একটি বিষয় |'), 'এটি একটি বিষয়।');
  assert.equal(formatOcrText('\u200Fالعلم نور\u200E'), 'العلم نور');
});

/* ------------------------------------------------------------------ */
/* Image preprocessing (js/preprocess.js)                              */
/* ------------------------------------------------------------------ */
import {
  rgbaToGray, isInverted, invert, normalizeBackground, contrastStretch,
  estimateSkew, rotateGray, rotateQuarter, orientationRatio, planScale,
  preprocessGray, scoreOcrWords, classifyScore, adaptiveThreshold,
  otsuValue, histogram, addBorder,
} from '../js/preprocess.js';
import { runOcrStrategy } from '../js/ocr-strategy.js';
import { STRINGS, UI_LANGUAGES } from '../js/i18n.js';

/** Synthetic text page: dark bars as text lines on white, optionally rotated. */
function textPage(width = 900, height = 600, rotateDeg = 0) {
  const gray = new Uint8ClampedArray(width * height).fill(255);
  for (let line = 0; line < 7; line++) {
    const y0 = 60 + line * 70;
    for (let y = y0; y < y0 + 22; y++) {
      for (let x = 70; x < width - 70; x++) {
        if ((x / 34 | 0) % 3 !== 2) gray[y * width + x] = 30; // word-like gaps
      }
    }
  }
  return rotateDeg ? rotateGray(gray, width, height, rotateDeg) : gray;
}

test('rgbaToGray composites alpha onto white', () => {
  const gray = rgbaToGray(new Uint8ClampedArray([0, 0, 0, 255, 0, 0, 0, 0]), 2, 1);
  assert.equal(gray[0], 0);
  assert.equal(gray[1], 255);
});

test('isInverted detects dark-mode screenshots, not documents', () => {
  const doc = textPage();
  assert.equal(isInverted(doc, 900, 600), false);
  const dark = invert(Uint8ClampedArray.from(doc));
  assert.equal(isInverted(dark, 900, 600), true);
  // A shadowed corner must not flip the decision (median border).
  const shadowed = Uint8ClampedArray.from(doc);
  for (let y = 0; y < 600; y++) {
    for (let x = 0; x < 900; x++) {
      if (x + y > 1100) shadowed[y * 900 + x] = Math.min(shadowed[y * 900 + x], 90);
    }
  }
  assert.equal(isInverted(shadowed, 900, 600), false);
});

test('normalizeBackground flattens a lighting gradient, keeps text dark', () => {
  const w = 600, h = 400;
  const gray = new Uint8ClampedArray(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const bg = 250 - Math.round(120 * (x / w)); // bright left, shadow right
      gray[y * w + x] = (y % 60 < 18 && x > 40 && x < w - 40) ? bg - 110 : bg;
    }
  }
  const out = normalizeBackground(gray, w, h);
  const bgLeft = out[30 * w + 20], bgRight = out[30 * w + w - 20];
  assert.ok(Math.abs(bgLeft - bgRight) < 45, `bg ${bgLeft} vs ${bgRight}`);
  const textRight = out[65 * w + w - 100];
  assert.ok(textRight < bgRight - 60, `text ${textRight} vs bg ${bgRight}`);
});

test('estimateSkew recovers small rotations and straightens them', () => {
  for (const deg of [2.5, -2, 4]) {
    const page = textPage(900, 600, deg);
    const est = estimateSkew(page, 900, 600);
    // Correction is the opposite sign of the applied rotation.
    assert.ok(Math.abs(est + deg) < 0.6, `rotated ${deg}, estimated ${est}`);
    const fixed = rotateGray(page, 900, 600, est);
    assert.ok(Math.abs(estimateSkew(fixed, 900, 600)) < 0.6);
  }
  assert.equal(estimateSkew(textPage(), 900, 600), 0);
  // Blank and solid images: no judgement, no crash.
  assert.equal(estimateSkew(new Uint8ClampedArray(10000).fill(255), 100, 100), 0);
  assert.equal(estimateSkew(new Uint8ClampedArray(10000).fill(0), 100, 100), 0);
});

test('orientationRatio separates sideways from normal pages', () => {
  const page = textPage();
  assert.ok(orientationRatio(page, 900, 600) > 1);
  const sideways = rotateQuarter(page, 900, 600, 1);
  assert.ok(orientationRatio(sideways.gray, sideways.width, sideways.height) < 0.6);
  assert.equal(orientationRatio(new Uint8ClampedArray(10000).fill(255), 100, 100), 1);
});

test('rotateQuarter turns are exact and reversible', () => {
  const src = new Uint8ClampedArray([1, 2, 3, 4, 5, 6]); // 3x2
  const cw = rotateQuarter(src, 3, 2, 1);
  assert.deepEqual([cw.width, cw.height, [...cw.gray]], [2, 3, [4, 1, 5, 2, 6, 3]]);
  const back = rotateQuarter(cw.gray, cw.width, cw.height, 3);
  assert.deepEqual([...back.gray], [...src]);
  const half = rotateQuarter(src, 3, 2, 2);
  assert.deepEqual([...half.gray], [6, 5, 4, 3, 2, 1]);
});

test('planScale enlarges small, caps huge and very tall images', () => {
  assert.ok(planScale(800, 1000) > 1.5);            // small screenshot enlarged
  assert.ok(4000 * planScale(4000, 3000) <= 2000);  // phone photo brought down
  const tall = planScale(567, 1664);                // sideways photo
  assert.ok(Math.max(567, 1664) * tall <= 3400);
  assert.ok(planScale(2000, 2800) <= 1);
});

test('preprocessGray: inverts dark mode, adds border, thresholds on request', () => {
  const dark = invert(Uint8ClampedArray.from(textPage()));
  const out = preprocessGray(dark, 900, 600, { clean: true });
  assert.equal(out.meta.inverted, true);
  assert.equal(out.width, 900 + 48);
  assert.equal(out.gray[0], 255); // white quiet zone
  const bw = preprocessGray(textPage(), 900, 600, { clean: true, threshold: 'otsu' });
  assert.ok([...bw.gray].every((v) => v === 0 || v === 255));
  const adaptive = adaptiveThreshold(textPage(), 900, 600, 20, 14);
  assert.ok([...adaptive].every((v) => v === 0 || v === 255));
  const cut = otsuValue(histogram(textPage()), 900 * 600); assert.ok(cut >= 30 && cut < 255);
  const bordered = addBorder(new Uint8ClampedArray(4).fill(9), 2, 2, 1);
  assert.equal(bordered.width, 4);
  assert.equal(bordered.gray[5], 9);
});

test('contrastStretch expands faint print', () => {
  const gray = new Uint8ClampedArray(10000).fill(230);
  for (let i = 0; i < 2000; i++) gray[i] = 170;
  contrastStretch(gray);
  assert.ok(gray[0] < 60 && gray[9999] > 240);
});

test('scoreOcrWords + classifyScore drive the retry policy', () => {
  const good = scoreOcrWords([{ text: 'বাংলাদেশ', confidence: 95 }, { text: 'বিশ্ববিদ্যালয়', confidence: 92 }]);
  assert.equal(classifyScore(good), 'good');
  const weak = scoreOcrWords([{ text: 'বাংলাদেশ', confidence: 70 }, { text: 'বিশ্ববিদ্যালয়', confidence: 65 }]);
  assert.equal(classifyScore(weak), 'weak');
  assert.equal(classifyScore(scoreOcrWords([])), 'garbage');
  assert.equal(classifyScore(scoreOcrWords([{ text: 'x', confidence: 99 }])), 'garbage');
});

/* ------------------------------------------------------------------ */
/* OCR strategy (js/ocr-strategy.js) with a fake recogniser            */
/* ------------------------------------------------------------------ */

function fakeOcr(results) {
  let call = 0;
  const fn = async () => {
    const r = results[Math.min(call++, results.length - 1)];
    const words = r.words;
    return { text: r.text, words, score: scoreOcrWords(words) };
  };
  fn.calls = () => call;
  return fn;
}
const wordsOf = (conf, n = 20) =>
  Array.from({ length: n }, () => ({ text: 'শব্দ', confidence: conf }));

test('strategy: good first pass runs exactly once', async () => {
  const ocr = fakeOcr([{ text: 'ok', words: wordsOf(95) }]);
  const res = await runOcrStrategy(textPage(), 900, 600, { clean: true }, ocr);
  assert.equal(res.attempts, 1);
  assert.equal(res.text, 'ok');
});

test('strategy: weak first pass retries adaptive, keeps the better read', async () => {
  const ocr = fakeOcr([
    { text: 'weak', words: wordsOf(70) },
    { text: 'better', words: wordsOf(92) },
  ]);
  const res = await runOcrStrategy(textPage(), 900, 600, { clean: true }, ocr);
  assert.equal(res.attempts, 2);
  assert.equal(res.text, 'better');
});

test('strategy: retry never replaces a fuller read with a shorter sure one', async () => {
  const ocr = fakeOcr([
    { text: 'full weak', words: wordsOf(72, 40) },
    { text: 'short sure', words: wordsOf(99, 3) },
  ]);
  const res = await runOcrStrategy(textPage(), 900, 600, { clean: true }, ocr);
  assert.equal(res.text, 'full weak');
});

test('strategy: garbage first pass tries the half turn (upside down)', async () => {
  const ocr = fakeOcr([
    { text: '', words: [] },
    { text: 'right way up', words: wordsOf(95) },
  ]);
  const res = await runOcrStrategy(textPage(), 900, 600, { clean: true }, ocr);
  assert.equal(res.attempts, 2);
  assert.equal(res.text, 'right way up');
});

test('strategy: sideways image skips the sideways OCR pass', async () => {
  const sideways = rotateQuarter(textPage(), 900, 600, 1);
  const ocr = fakeOcr([
    { text: '', words: [] },               // wrong quarter turn
    { text: 'straight', words: wordsOf(95) }, // right quarter turn
  ]);
  const res = await runOcrStrategy(sideways.gray, sideways.width, sideways.height,
    { clean: true }, ocr);
  assert.equal(res.attempts, 2);
  assert.equal(res.text, 'straight');
});

test('strategy: clean off means exactly one attempt, as-is', async () => {
  const ocr = fakeOcr([{ text: 'raw', words: wordsOf(40) }]);
  const res = await runOcrStrategy(textPage(), 900, 600, { clean: false }, ocr);
  assert.equal(res.attempts, 1);
});

/* ------------------------------------------------------------------ */
/* i18n + punctuation regressions                                      */
/* ------------------------------------------------------------------ */

test('i18n key parity across en/bn/ar', () => {
  const en = Object.keys(STRINGS.en).sort();
  for (const lang of UI_LANGUAGES) {
    assert.deepEqual(Object.keys(STRINGS[lang]).sort(), en, lang);
    for (const key of en) assert.ok(STRINGS[lang][key].length > 0, `${lang}.${key}`);
  }
});

test('tidyPunctuation: U+09F7 and standalone pipe become danda in Bangla', () => {
  assert.equal(tidyPunctuation('সে গেল\u09F7 তারপর এল\u09F7'), 'সে গেল। তারপর এল।');
  assert.equal(tidyPunctuation('দাম ৩৬০ টাকা। | যোগাযোগ করো'), 'দাম ৩৬০ টাকা। যোগাযোগ করো');
  assert.equal(tidyPunctuation('ছাড়ে পাওয়া যাচ্ছে (২০% ছাড়) | যোগাযোগ: ০১৭'), 'ছাড়ে পাওয়া যাচ্ছে (২০% ছাড়)। যোগাযোগ: ০১৭');
});

/* ------------------------------------------------------------------ */
/* Lens-style overlay box mapping                                      */
/* ------------------------------------------------------------------ */

import { toOverlayBoxes, overlayFontSize, rangeBoxes, nearestBox, selectionText } from '../js/overlay.js';
import { wordsFromBlocks } from '../js/text-utils.js';

test('wordsFromBlocks keeps word bounding boxes', () => {
  const words = wordsFromBlocks([{ paragraphs: [{ lines: [{ words: [
    { text: 'hello', confidence: 96, bbox: { x0: 10, y0: 20, x1: 110, y1: 50 } },
    { text: 'world', confidence: 40 },
  ] }] }] }]);
  assert.deepEqual(words[0].bbox, { x0: 10, y0: 20, x1: 110, y1: 50 });
  assert.equal(words[1].bbox, null);
});

test('toOverlayBoxes subtracts the border and uses percentages', () => {
  // Prepared image = 1000x500 source + 24px border each side.
  const boxes = toOverlayBoxes([
    { text: 'hello', confidence: 96, bbox: { x0: 124, y0: 74, x1: 324, y1: 124 } },
  ], { width: 1000, height: 500, border: 24 });
  assert.equal(boxes.length, 1);
  assert.equal(boxes[0].left, 10);
  assert.equal(boxes[0].top, 10);
  assert.equal(boxes[0].width, 20);
  assert.equal(boxes[0].height, 10);
  assert.equal(boxes[0].low, false);
});

test('toOverlayBoxes flags low confidence and drops unusable words', () => {
  const boxes = toOverlayBoxes([
    { text: 'doubtful', confidence: 52, bbox: { x0: 0, y0: 0, x1: 100, y1: 40 } },
    { text: 'nobox', confidence: 99, bbox: null },
    { text: '  ', confidence: 99, bbox: { x0: 0, y0: 0, x1: 10, y1: 10 } },
    { text: 'flat', confidence: 99, bbox: { x0: 5, y0: 5, x1: 5, y1: 20 } },
  ], { width: 800, height: 600, border: 0 });
  assert.equal(boxes.length, 1);
  assert.equal(boxes[0].low, true);
  assert.equal(boxes[0].confidence, 52);
});

test('toOverlayBoxes clamps boxes inside the image', () => {
  const boxes = toOverlayBoxes([
    { text: 'edge', confidence: 90, bbox: { x0: 950, y0: 480, x1: 1200, y1: 700 } },
    { text: 'neg', confidence: 90, bbox: { x0: -50, y0: -20, x1: 100, y1: 60 } },
  ], { width: 1000, height: 500, border: 0 });
  assert.ok(boxes[0].left + boxes[0].width <= 100);
  assert.ok(boxes[0].top + boxes[0].height <= 100);
  assert.equal(boxes[1].left, 0);
  assert.equal(boxes[1].top, 0);
  assert.deepEqual(toOverlayBoxes([], { width: 0, height: 0 }), []);
});

test('overlayFontSize fills the box but stays readable', () => {
  assert.equal(overlayFontSize(0), 12);
  assert.equal(overlayFontSize(5), 9);      // floor for tiny boxes
  assert.ok(overlayFontSize(24) > 18 && overlayFontSize(24) < 21);
  assert.equal(overlayFontSize(200), 30);   // cap when zoomed far in
});

test('strategy reports overlay geometry for the winning attempt', async () => {
  const seen = [];
  const ocr = async (prepared) => {
    seen.push(prepared);
    return {
      text: 'ok',
      words: [{ text: 'ok', confidence: 95, bbox: { x0: 24, y0: 24, x1: 80, y1: 50 } }],
      score: { words: 1, chars: 40, meanConfidence: 95, lowRatio: 0, confidentChars: 38 },
    };
  };
  const gray = new Uint8ClampedArray(900 * 600).fill(255);
  const res = await runOcrStrategy(gray, 900, 600, { clean: true }, ocr);
  assert.equal(res.overlay.width, 900);
  assert.equal(res.overlay.height, 600);
  assert.equal(res.overlay.turns, 0);
  assert.equal(res.overlay.border, 24);
  const boxes = toOverlayBoxes(res.words, res.overlay);
  assert.equal(boxes[0].left, 0);
  assert.equal(boxes[0].top, 0);
});

/* ------------------------------------------------------------------ */
/* Free drag selection: arbitrary reading-order range                                  */
/* ------------------------------------------------------------------ */

function sampleBlocks() {
  const w = (text, x) => ({ text, confidence: 95, bbox: { x0: x, y0: 0, x1: x + 50, y1: 30 } });
  return [{ paragraphs: [
    { lines: [
      { words: [w('আমি', 0), w('বই', 60), w('পড়ি', 120)] },
      { words: [w('প্রতিদিন', 0), w('সকালে।', 90)] },
    ] },
    { lines: [
      { words: [w('নতুন', 0), w('অনুচ্ছেদ।', 70)] },
    ] },
  ] }];
}

test('wordsFromBlocks carries line/paragraph identity and reading order', () => {
  const words = wordsFromBlocks(sampleBlocks());
  assert.deepEqual(words.map((x) => x.order), [0, 1, 2, 3, 4, 5, 6]);
  assert.deepEqual(words.map((x) => x.lineId), [0, 0, 0, 1, 1, 2, 2]);
  assert.deepEqual(words.map((x) => x.paraId), [0, 0, 0, 0, 0, 1, 1]);
});

test('rangeBoxes selects any drag range, forward or backward', () => {
  const boxes = toOverlayBoxes(wordsFromBlocks(sampleBlocks()),
    { width: 1000, height: 500, border: 0 });
  // Partial line, mid-word to mid-word: exactly what was dragged over.
  assert.deepEqual(
    rangeBoxes(boxes, boxes[1], boxes[3]).map((b) => b.text),
    ['বই', 'পড়ি', 'প্রতিদিন']);
  // Dragging backwards selects the same range in reading order.
  assert.deepEqual(
    rangeBoxes(boxes, boxes[3], boxes[1]).map((b) => b.text),
    ['বই', 'পড়ি', 'প্রতিদিন']);
  // Single word, and a range crossing into the next paragraph.
  assert.equal(rangeBoxes(boxes, boxes[2], boxes[2]).length, 1);
  assert.deepEqual(
    rangeBoxes(boxes, boxes[4], boxes[6]).map((b) => b.text),
    ['সকালে।', 'নতুন', 'অনুচ্ছেদ।']);
  assert.deepEqual(rangeBoxes(boxes, null, boxes[0]), []);
});

test('nearestBox snaps empty-area points to the closest word', () => {
  const boxes = [
    { text: 'a', order: 0, left: 0, top: 0, width: 10, height: 10 },
    { text: 'b', order: 1, left: 50, top: 0, width: 10, height: 10 },
    { text: 'c', order: 2, left: 0, top: 50, width: 10, height: 10 },
  ];
  assert.equal(nearestBox(boxes, 55, 5).text, 'b');   // inside b
  assert.equal(nearestBox(boxes, 30, 5).text, 'a');   // gap: nearer a
  assert.equal(nearestBox(boxes, 5, 40).text, 'c');   // below a, nearer c
  assert.equal(nearestBox([], 5, 5), null);
});

test('selectionText joins a wrapped sentence whole across lines', () => {
  const boxes = toOverlayBoxes(wordsFromBlocks(sampleBlocks()),
    { width: 1000, height: 500, border: 0 });
  assert.equal(selectionText(rangeBoxes(boxes, boxes[0], boxes[2])),
    'আমি বই পড়ি');
  // Line 1 wraps mid-sentence into line 2: one sentence, no line break.
  assert.equal(selectionText(rangeBoxes(boxes, boxes[0], boxes[4])),
    'আমি বই পড়ি প্রতিদিন সকালে।');
  // Crossing a paragraph boundary keeps a blank line.
  assert.equal(selectionText(rangeBoxes(boxes, boxes[3], boxes[6])),
    'প্রতিদিন সকালে।\n\nনতুন অনুচ্ছেদ।');
});

test('selectionText keeps a line break after a finished sentence', () => {
  const mk = (text, lineId, order) => ({ text, lineId, paraId: 0, order });
  const boxes = [
    mk('First', 0, 0), mk('sentence.', 0, 1),
    mk('Second', 1, 2), mk('sentence', 1, 3), mk('here', 1, 4),
    mk('wraps', 2, 5), mk('on.', 2, 6),
  ];
  assert.equal(
    selectionText(boxes),
    'First sentence.\nSecond sentence here wraps on.');
});

test('selectionText copies Arabic in reading order, not x-position', () => {
  // Arabic line: first-read word sits at the right (large left %).
  const boxes = [
    { text: 'العلم', lineId: 0, paraId: 0, order: 0, left: 70 },
    { text: 'نور', lineId: 0, paraId: 0, order: 1, left: 45 },
    { text: 'والجهل', lineId: 0, paraId: 0, order: 2, left: 15 },
    { text: 'ظلام', lineId: 1, paraId: 0, order: 3, left: 70 },
  ];
  // Dragging from the last-read word back to the first still copies
  // in reading order.
  assert.equal(selectionText(rangeBoxes(boxes, boxes[2], boxes[0])),
    'العلم نور والجهل');
  // Shuffled input still comes out in reading order.
  const shuffled = [boxes[2], boxes[0], boxes[1]];
  assert.equal(selectionText(shuffled), 'العلم نور والجهل');
});

test('selectionText hugs punctuation to its word', () => {
  const boxes = [
    { text: 'সে', lineId: 0, paraId: 0, order: 0 },
    { text: 'গেল', lineId: 0, paraId: 0, order: 1 },
    { text: '।', lineId: 0, paraId: 0, order: 2 },
  ];
  assert.equal(selectionText(boxes), 'সে গেল।');
  assert.equal(selectionText([]), '');
});

import { suggestCorrection } from '../js/text-utils.js';

test('suggestCorrection fixes real old-print OCR errors unambiguously', () => {
  // Errors actually seen on a 1933 Bangla book page in live testing.
  assert.equal(suggestCorrection('চলেচে', WORDLIST), 'চলেছে');
  assert.equal(suggestCorrection('স্পঞ্ট', WORDLIST), 'স্পষ্ট');
  assert.equal(suggestCorrection('আগ্রাহ', WORDLIST), 'আগ্রহ');
  assert.equal(suggestCorrection('ধরশ্মতন্ত্র', WORDLIST), 'ধর্মতন্ত্র');
  assert.equal(suggestCorrection('শাস্তিনিকেতম', WORDLIST), 'শান্তিনিকেতন');
});

test('suggestCorrection never touches known words or far-off names', () => {
  assert.equal(suggestCorrection('বাংলা', WORDLIST), null); // known word
  assert.equal(suggestCorrection('অপরিচিতনাম', WORDLIST), null); // too far
  assert.equal(suggestCorrection('ab', WORDLIST), null); // too short
  assert.equal(suggestCorrection('', WORDLIST), null);
});

import {
  parseVersion, compareVersions, isUpdateAvailable,
  detectAbi, pickApkAsset, evaluateRelease,
} from '../js/update.js';

test('parseVersion/compareVersions handle tags and partial versions', () => {
  assert.deepEqual(parseVersion('v1.3.0'), [1, 3, 0]);
  assert.deepEqual(parseVersion('1.3'), [1, 3, 0]);
  assert.deepEqual(parseVersion('2'), [2, 0, 0]);
  assert.equal(parseVersion('nightly'), null);
  assert.equal(parseVersion(null), null);
  assert.equal(compareVersions('v1.3.0', '1.2.9'), 1);
  assert.equal(compareVersions('1.2.0', 'v1.2.0'), 0);
  assert.equal(compareVersions('1.2.0', '1.10.0'), -1); // numeric, not lexical
  assert.equal(compareVersions('x', '1.0.0'), null);
  assert.equal(isUpdateAvailable('1.2.0', 'v1.3.0'), true);
  assert.equal(isUpdateAvailable('1.3.0', 'v1.3.0'), false);
  assert.equal(isUpdateAvailable('1.3.0', 'v1.2.0'), false);
});

test('detectAbi reads 64-bit and 32-bit hints, else null', () => {
  assert.equal(detectAbi('Mozilla/5.0 (Linux; Android 14; arm64-v8a)'), 'arm64-v8a');
  assert.equal(detectAbi('', 'aarch64'), 'arm64-v8a');
  assert.equal(detectAbi('Mozilla/5.0 (Linux; Android 9; armeabi-v7a)'), 'armeabi-v7a');
  assert.equal(detectAbi('Mozilla/5.0 (Linux; Android 14; SM-A155F)'), null);
  assert.equal(detectAbi(), null);
});

const RELEASE_ASSETS = [
  { name: 'LocalOCR-android-arm64-v8a.apk', browser_download_url: 'https://x/arm64.apk' },
  { name: 'LocalOCR-android-armeabi-v7a.apk', browser_download_url: 'https://x/v7a.apk' },
  { name: 'LocalOCR-android-universal.apk', browser_download_url: 'https://x/universal.apk' },
  { name: 'LocalOCR-windows-x64.exe', browser_download_url: 'https://x/win.exe' },
];

test('pickApkAsset matches ABI, falls back to universal, then any APK', () => {
  assert.equal(pickApkAsset(RELEASE_ASSETS, 'arm64-v8a'), 'https://x/arm64.apk');
  assert.equal(pickApkAsset(RELEASE_ASSETS, 'armeabi-v7a'), 'https://x/v7a.apk');
  assert.equal(pickApkAsset(RELEASE_ASSETS, null), 'https://x/universal.apk');
  assert.equal(pickApkAsset([RELEASE_ASSETS[0]], null), 'https://x/arm64.apk');
  assert.equal(pickApkAsset([], 'arm64-v8a'), null);
  assert.equal(pickApkAsset(null, null), null);
});

test('evaluateRelease decides update/current/unknown per platform', () => {
  const release = {
    tag_name: 'v1.3.0', html_url: 'https://x/release', assets: RELEASE_ASSETS,
  };
  assert.deepEqual(
    evaluateRelease({ version: '1.2.0', platform: 'android' }, release, 'armeabi-v7a'),
    { state: 'update', version: '1.3.0', url: 'https://x/v7a.apk' });
  assert.deepEqual(
    evaluateRelease({ version: '1.2.0', platform: 'desktop' }, release),
    { state: 'update', version: '1.3.0', url: 'https://x/release' });
  assert.deepEqual(
    evaluateRelease({ version: '1.3.0', platform: 'android' }, release),
    { state: 'current' });
  assert.deepEqual(
    evaluateRelease({ version: '1.2.0', platform: 'android' }, {}),
    { state: 'unknown' });
  // No APK assets: fall back to the release page rather than nothing.
  assert.equal(
    evaluateRelease({ version: '1.2.0', platform: 'android' },
      { tag_name: 'v1.3.0', html_url: 'https://x/release', assets: [] }).url,
    'https://x/release');
});

/* Stabilization round: edge cases that used to fail silently. */

test('parsePageRange: reversed range works, impossible range is empty', () => {
  assert.deepEqual(parsePageRange('5-2', 10), [2, 3, 4, 5]);
  assert.deepEqual(parsePageRange('99-120', 10), []); // app shows a clear message
  assert.deepEqual(parsePageRange('abc', 10), []);
  assert.deepEqual(parsePageRange('0', 10), []);
  assert.deepEqual(parsePageRange('3,3,2', 10), [2, 3]); // de-duplicated
});

test('suggestCorrection: known letter confusions beat unrelated ties', () => {
  // চলেচে differs from চলেছে by চ/ছ, a classic Tesseract confusion.
  assert.equal(suggestCorrection('চলেচে', new Set(['চলেছে', 'চলেভে'])), 'চলেছে');
  // Transposed letters still suggest the real word.
  assert.equal(suggestCorrection('বাংলদেশ', new Set(['বাংলাদেশ'])), 'বাংলাদেশ');
});

test('nearestBox/toOverlayBoxes survive NaN geometry', () => {
  assert.equal(nearestBox([{ left: 0, top: 0, width: 10, height: 10 }], NaN, 5), null);
  assert.deepEqual(toOverlayBoxes(
    [{ text: 'word', confidence: 90, bbox: { x0: NaN, y0: 0, x1: 10, y1: 10 } }],
    { width: 100, height: 100, border: 0 }), []);
});

test('selectionText keeps a blank line across paragraphs', () => {
  const boxes = [
    { text: 'প্রথম', order: 0, lineId: 0, paraId: 0 },
    { text: 'প্যারা।', order: 1, lineId: 0, paraId: 0 },
    { text: 'দ্বিতীয়', order: 2, lineId: 1, paraId: 1 },
    { text: 'প্যারা।', order: 3, lineId: 1, paraId: 1 },
  ];
  assert.equal(selectionText(boxes), 'প্রথম প্যারা।\n\nদ্বিতীয় প্যারা।');
});

test('evaluateRelease ignores draft and prerelease releases', () => {
  const base = { tag_name: 'v9.9.9', html_url: 'https://x/r', assets: RELEASE_ASSETS };
  assert.deepEqual(
    evaluateRelease({ version: '1.2.0', platform: 'android' }, { ...base, draft: true }),
    { state: 'unknown' });
  assert.deepEqual(
    evaluateRelease({ version: '1.2.0', platform: 'android' }, { ...base, prerelease: true }),
    { state: 'unknown' });
});

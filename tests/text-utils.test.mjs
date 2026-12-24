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

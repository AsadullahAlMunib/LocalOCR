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

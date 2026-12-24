// Pure text helpers for Local OCR.
// No DOM, no network: everything here is unit-tested with `node --test`.

const BENGALI_RE = /[\u0980-\u09FF]/;
const LIST_RE = /^\s*(?:[-•*▪◦·]|\d{1,3}[.)]|[০-৯]{1,3}[.)]|[٠-٩]{1,3}[.)]|[a-zA-Z][.)])\s+/;
const TERMINAL_RE = /[।.!?;:…؟۔]$/;
const ARABIC_RE = /[\u0600-\u06FF]/;

/** Collapse runs of spaces/tabs, trim line ends, keep line breaks. */
export function normalizeSpaces(text) {
  return String(text ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, '')
    .replace(/[\u00A0\u2000-\u200A\u202F]/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/ +\n/g, '\n')
    .replace(/\n +/g, '\n');
}

/**
 * Safe punctuation tidy-ups only. Never rewrites a word.
 * - removes space before sentence punctuation (. , ? ! ; : % and the
 *   Bangla danda / Arabic comma and question mark)
 * - ensures a space after a danda when a letter follows directly
 * - a "|" that Tesseract often produces instead of the Bangla danda,
 *   when it sits right after Bengali text at a sentence end, becomes ।
 */
export function tidyPunctuation(text) {
  let t = String(text ?? '');
  t = t.replace(/ +([।.,!?;:%،؟؛])/g, '$1');
  // Arabic comma/question mark stuck to the next word
  t = t.replace(/([،؟؛])(?=[\u0600-\u06FF])/g, '$1 ');
  t = t.replace(/([(\[{“‘]) +/g, '$1');
  t = t.replace(/ +([)\]}”’])/g, '$1');
  // danda stuck to the next word gets a space after it
  t = t.replace(/।(?=[\u0980-\u09FFA-Za-z])/g, '। ');
  // "|" misread as danda, only in a clearly Bengali context
  t = t.replace(/([\u0980-\u09FF])\s*\|(?=\s|$)/gm, '$1।');
  t = t.replace(/।\s*\|\s*/g, '। ');
  t = t.replace(/([\u0980-\u09FF)%.])\s+\|\s+(?=[\u0980-\u09FF])/g, '$1। ');
  // Tesseract's Bengali model often emits U+09F7 for the danda; in modern
  // Bangla prose that codepoint is not used for anything else.
  t = t.replace(/\u09F7/g, '।');
  t = t.replace(/([A-Za-z])\s+([.,!?;:])/g, '$1$2');
  return t;
}

/** Join blocks: consecutive list items stay on adjacent lines. */
function joinBlocks(blocks) {
  let out = '';
  for (const b of blocks) {
    if (!out) out = b;
    else out += (isListLine(b) && isListLine(out.split('\n').pop()) ? '\n' : '\n\n') + b;
  }
  return out;
}

function isListLine(line) {
  return LIST_RE.test(line);
}

function looksLikeHeading(line, nextLine) {
  const s = line.trim();
  if (!s || s.length > 70) return false;
  if (TERMINAL_RE.test(s)) return false;
  if (isListLine(s)) return false;
  const words = s.split(/\s+/).length;
  if (words > 10) return false;
  // A short line followed by a clearly longer body line reads as a heading.
  if (nextLine && nextLine.trim().length > s.length * 1.6) return true;
  // Short line ending with a colon is usually a label/heading.
  if (s.endsWith(':') || s.endsWith('\u0983')) return true; // colon or Bangla visarga
  return false;
}

/**
 * Turn raw OCR text (hard line breaks everywhere) into neatly arranged text:
 * wrapped lines inside a paragraph are joined, paragraph breaks, headings
 * and bullet/numbered lists are preserved.
 */
export function formatOcrText(raw) {
  const lines = normalizeSpaces(raw).split('\n');
  const out = []; // array of blocks; a block is one output line/paragraph
  let para = '';

  const flush = () => {
    if (para.trim()) out.push(para.trim());
    para = '';
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    const next = (lines[i + 1] ?? '').trim();

    if (!line) { flush(); continue; }

    if (isListLine(line)) {
      flush();
      out.push(line);
      continue;
    }
    // Continuation of a list item that wrapped onto the next line:
    // keep it attached to the item instead of starting a paragraph.
    if (!para && out.length && isListLine(out[out.length - 1]) &&
        /^[a-z\u0980-\u09FF]/.test(line) && !TERMINAL_RE.test(out[out.length - 1])) {
      out[out.length - 1] += ' ' + line;
      continue;
    }

    if (!para && looksLikeHeading(line, next)) {
      out.push(line);
      continue;
    }

    if (!para) {
      para = line;
    } else if (para.endsWith('-') && /^[a-z]/.test(line)) {
      // English word split across lines with a hyphen: "informa-" + "tion"
      para = para.slice(0, -1) + line;
    } else {
      para += ' ' + line;
    }
  }
  flush();

  return tidyPunctuation(joinBlocks(out)).replace(/\n{3,}/g, '\n\n').trim();
}

/** Markdown version: list markers normalised, headings kept as-is. */
export function toMarkdown(text) {
  return String(text ?? '')
    .split('\n')
    .map((line) => line.replace(/^\s*[•▪◦·]\s+/, '- '))
    .join('\n');
}

/* ------------------------------------------------------------------ */
/* PDF text-layer reconstruction                                       */
/* ------------------------------------------------------------------ */

/**
 * Rebuild reading-order text from pdf.js text items.
 * items: [{ str, transform:[a,b,c,d,x,y], width, height, hasEOL }]
 * Groups items into lines by their y position, joins with spaces where
 * there is a real gap, inserts paragraph breaks on large vertical gaps,
 * and (optionally) marks clearly-larger-font short lines as ## headings.
 */
export function reconstructPdfText(items, { markdownHeadings = false } = {}) {
  const clean = (items ?? []).filter((it) => it && typeof it.str === 'string' && it.str.trim() !== '');
  if (!clean.length) return '';

  const enriched = clean.map((it) => {
    const size = Math.abs(it.transform?.[3] ?? it.height ?? 10) || 10;
    return {
      str: it.str,
      x: it.transform?.[4] ?? 0,
      y: it.transform?.[5] ?? 0,
      width: it.width ?? 0,
      size,
      hasEOL: !!it.hasEOL,
    };
  });

  // Body font size = median of item sizes (weighted by characters).
  const sizes = [];
  for (const it of enriched) for (let i = 0; i < Math.max(1, it.str.length); i++) sizes.push(it.size);
  sizes.sort((a, b) => a - b);
  const bodySize = sizes[Math.floor(sizes.length / 2)] || 10;

  // Group into lines: items whose y is within half a body-size of the
  // line's y belong to that line (PDF y grows upwards).
  const sorted = [...enriched].sort((a, b) => b.y - a.y || a.x - b.x);
  const lines = [];
  for (const it of sorted) {
    const tol = Math.max(2, bodySize * 0.45);
    let line = lines.find((l) => Math.abs(l.y - it.y) <= tol);
    if (!line || it.hasEOL && line.items.length && Math.abs(line.y - it.y) > tol) {
      line = { y: it.y, items: [], size: it.size };
      lines.push(line);
    }
    line.items.push(it);
    line.size = Math.max(line.size, it.size);
  }
  lines.sort((a, b) => b.y - a.y);

  const rendered = lines.map((line) => {
    // Arabic (RTL) lines: pdf.js items sit at visual x positions, so reading
    // order is right-to-left. Bengali/English lines read left-to-right.
    const lineText = line.items.map((i) => i.str).join('');
    const arabicChars = (lineText.match(/[\u0600-\u06FF]/g) ?? []).length;
    const rtl = arabicChars > 0 && arabicChars >= lineText.replace(/\s/g, '').length * 0.4;
    const parts = [...line.items].sort((a, b) => rtl ? b.x - a.x : a.x - b.x);
    let text = '';
    let prevEdge = null; // LTR: right edge of previous item; RTL: its left edge
    for (const p of parts) {
      const w = p.width || p.str.length * p.size * 0.5;
      if (prevEdge !== null) {
        const gap = rtl ? prevEdge - (p.x + w) : p.x - prevEdge;
        const needSpace = gap > bodySize * 0.22 && !text.endsWith(' ') && !p.str.startsWith(' ');
        if (needSpace) text += ' ';
      }
      text += p.str;
      prevEdge = rtl ? p.x : p.x + w;
    }
    return { text: fixArabicOrder(text.replace(/\s+/g, ' ').trim()), y: line.y, size: line.size };
  }).filter((l) => l.text);

  if (!rendered.length) return '';

  const blocks = [];
  let para = '';
  const flush = () => { if (para.trim()) blocks.push(para.trim()); para = ''; };

  for (let i = 0; i < rendered.length; i++) {
    const { text, y, size } = rendered[i];
    const prev = rendered[i - 1];
    const gap = prev ? prev.y - y : 0;
    const isHeading = size >= bodySize * 1.3 && text.length <= 90 && !TERMINAL_RE.test(text);

    if (isHeading) {
      flush();
      blocks.push(markdownHeadings ? `## ${text}` : text);
      continue;
    }
    if (isListLine(text)) {
      flush();
      blocks.push(text);
      continue;
    }
    // Big vertical gap compared with the normal line pitch = new paragraph.
    if (prev && gap > bodySize * 1.9) flush();

    if (!para) para = text;
    else if (para.endsWith('-') && /^[a-z]/.test(text)) para = para.slice(0, -1) + text;
    else para += ' ' + text;
  }
  flush();

  return tidyPunctuation(joinBlocks(blocks)).trim();
}


/** Rough Arabic plausibility: the definite article (al-) at word starts,
 *  ta marbuta at word ends, common function words. Used to detect
 *  visual-order (reversed)
 *  Arabic text layers, which some PDF producers emit. */
function arabicScore(text) {
  let score = 0;
  for (const w of String(text).split(/\s+/)) {
    const word = w.replace(/[^\u0600-\u06FF]/g, '');
    if (!word) continue;
    if (word.startsWith('ال') && word.length > 3) score += 2;
    if (word.endsWith('ة')) score += 1;
    if (['في', 'من', 'إلى', 'على', 'أن', 'إن', 'ما', 'لا', 'هو', 'هي', 'الله'].includes(word)) score += 2;
    if (word.startsWith('و') && word.length > 3) score += 0.5;
  }
  return score;
}

/** Reverse a string by grapheme-ish clusters (base char + combining marks),
 *  so harakat stay attached to their letter. */
function reverseClusters(text) {
  const clusters = [];
  for (const ch of String(text)) {
    if (/[\u064B-\u0652\u0670]/.test(ch) && clusters.length) clusters[clusters.length - 1] += ch;
    else clusters.push(ch);
  }
  return clusters.reverse().join('');
}

/** If an Arabic-dominant line reads as visual-order gibberish and its
 *  reversal reads as real Arabic, return the reversal; else unchanged. */
export function fixArabicOrder(line) {
  const t = String(line ?? '');
  const arabic = (t.match(/[\u0600-\u06FF]/g) ?? []).length;
  if (arabic < 8 || arabic < t.replace(/\s/g, '').length * 0.5) return t;
  const reversed = reverseClusters(t);
  return arabicScore(reversed) > arabicScore(t) + 2 ? reversed : t;
}

/* ------------------------------------------------------------------ */
/* Legacy Bangla (Bijoy / ANSI) garble detection                       */
/* ------------------------------------------------------------------ */

// Characters that almost never appear in real English/Bangla documents but
// are all over Bijoy-encoded text layers (‡ † ÿ ¥ ¤ § ¨ © ª « ¬ ® ¯ ° ± …).
const BIJOY_CHARS = /[‡†ÿ¥¤§¨©ª«¬®¯°±²³´µ¶·¸¹º»¼½¾¿ÀÁÂÃÄÅÆÇÈÉÊËÌÍÎÏÐÑÒÓÔÕÖ×ØÙÚÛÜÝÞßàáâãäåæçèéêëìíîïðñòóôõö÷øùúûüýþ]/g;

/**
 * Heuristic: does this extracted text look like a legacy Bijoy/ANSI Bangla
 * text layer (which extracts as Latin gibberish) rather than real text?
 * Returns { garbled, score, reasons[] }.
 */
export function detectGarbled(text) {
  const t = String(text ?? '');
  const reasons = [];
  if (t.trim().length < 20) return { garbled: false, score: 0, reasons };

  const total = t.replace(/\s/g, '').length || 1;
  const bijoyCount = (t.match(BIJOY_CHARS) ?? []).length;
  const bijoyRatio = bijoyCount / total;
  if (bijoyRatio > 0.015) reasons.push(`bijoy-chars ${(bijoyRatio * 100).toFixed(1)}%`);

  const replacement = (t.match(/[\uFFFD\uE000-\uF8FF]/g) ?? []).length;
  // Legacy Arabic PDFs often extract as presentation-form glyphs
  // (U+FB50–U+FDFF, U+FE70–U+FEFF) instead of real letters.
  const presentation = (t.match(/[\uFB50-\uFDFF\uFE70-\uFEFF]/g) ?? []).length;
  if (presentation / total > 0.02) reasons.push('Arabic presentation forms');
  if (replacement / total > 0.01) reasons.push('replacement/private-use chars');

  // Bijoy words frequently contain a capital letter in the middle/end of an
  // otherwise lowercase word ("evsjv", "Avwg", "K‡i‡Q", "n‡q‡Q").
  const words = t.split(/\s+/).filter((w) => /[A-Za-z]/.test(w));
  if (words.length >= 8) {
    const weird = words.filter((w) => /^[a-z]{1,}[A-Z]/.test(w.replace(/[^A-Za-z]/g, '')) ||
      /[a-z][A-Z][a-z]/.test(w)).length;
    const weirdRatio = weird / words.length;
    if (weirdRatio > 0.18) reasons.push(`mixed-case words ${(weirdRatio * 100).toFixed(0)}%`);
  }

  // Real Bangla has plenty of vowel signs and other combining marks.
  const bengali = (t.match(/[\u0980-\u09FF]/g) ?? []).length;
  if (bengali > 40) {
    const signs = (t.match(/[\u0981-\u0983\u09BC\u09BE-\u09C4\u09C7\u09C8\u09CB\u09CC\u09CD\u09D7]/g) ?? []).length;
    if (signs / bengali < 0.08) reasons.push('Bengali without vowel signs');
  }

  const score = reasons.length;
  return { garbled: score >= 1 && (bijoyRatio > 0.03 || score >= 2 || replacement / total > 0.03 || presentation / total > 0.02), score, reasons };
}

/* ------------------------------------------------------------------ */
/* Page ranges, review helpers, accuracy                               */
/* ------------------------------------------------------------------ */

/** "1-3, 5, 8-" -> [1,2,3,5,8,...total]; empty string -> all pages. */
export function parsePageRange(input, total) {
  const s = String(input ?? '').trim();
  if (!s) return Array.from({ length: total }, (_, i) => i + 1);
  const pages = new Set();
  for (const part of s.split(/[,\s]+/).filter(Boolean)) {
    const m = part.match(/^(\d+)?\s*[-–]\s*(\d+)?$/) || part.match(/^(\d+)$/);
    if (!m) continue;
    if (m.length === 2 || (m[1] && m[2] === undefined && !part.includes('-'))) {
      const n = Number(m[1]);
      if (n >= 1 && n <= total) pages.add(n);
    } else {
      let from = m[1] ? Number(m[1]) : 1;
      let to = m[2] ? Number(m[2]) : total;
      if (from > to) [from, to] = [to, from]; // reversed range: still clear intent
      for (let p = Math.max(1, from); p <= Math.min(total, to); p++) pages.add(p);
    }
  }
  return [...pages].sort((a, b) => a - b);
}

const WORD_RE = /[\u0980-\u09FF]+|[\u0600-\u06FF]+|[A-Za-z]+(?:['’][A-Za-z]+)?/g;

/** Unique words in text that are in neither wordlist nor the personal dict. */
export function findUnknownWords(text, wordSet, personalSet = new Set()) {
  const counts = new Map();
  for (const m of String(text ?? '').matchAll(WORD_RE)) {
    const raw = m[0];
    if (raw.length < 3) continue;
    if (/^[A-Z]{2,}$/.test(raw)) continue; // acronyms: NASA, PDF…
    // Arabic: compare without harakat/diacritics so vocalised text still
    // matches the (unvocalised) wordlist. The word itself is never altered.
    const key = ARABIC_RE.test(raw)
      ? raw.replace(/[\u064B-\u0652\u0670\u0640]/g, '')
      : BENGALI_RE.test(raw) ? raw : raw.toLowerCase();
    if (wordSet.has(key) || personalSet.has(key)) continue;
    // Arabic attaches prefixes (the article, conjunctions, prepositions):
    // accept if a prefix-stripped form is in the wordlist.
    if (ARABIC_RE.test(raw)) {
      const variants = [key.replace(/^[وف]/, ''), key.replace(/^(وال|فال|بال|كال|لل|ال)/, ''),
        key.replace(/^[وف]/, '').replace(/^ال/, '')];
      if (variants.some((v) => v.length >= 2 && (wordSet.has(v) || personalSet.has(v)))) continue;
    }
    // Capitalised English words are usually names/places: don't flag.
    if (/^[A-Z][a-z]+$/.test(raw)) continue;
    counts.set(raw, (counts.get(raw) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([word, count]) => ({ word, count }))
    .sort((a, b) => b.count - a.count || a.word.localeCompare(b.word));
}

/** Words Tesseract itself was unsure about, worst first, de-duplicated. */
/**
 * Dictionary-guided correction suggestion for a doubtful word.
 * Returns the single closest wordlist word (same script) when it is
 * unambiguously close, else null. This is only ever a *suggestion*
 * shown in the review list — the text is never changed silently, so
 * proper nouns and rare correct words stay untouched unless the user
 * taps to accept. Distance is Levenshtein over code points; Bengali
 * conjuncts are multi-code-point, so the budget scales with length.
 */
export function suggestCorrection(word, wordSet) {
  const w = String(word ?? '').trim();
  if (w.length < 3 || !wordSet?.size) return null;
  const script = BENGALI_RE.test(w) ? BENGALI_RE
    : ARABIC_RE.test(w) ? ARABIC_RE : /^[A-Za-z]+$/.test(w) ? /^[A-Za-z]+$/ : null;
  if (!script) return null;
  const key = ARABIC_RE.test(w) ? w.replace(/[\u064B-\u0652\u0670\u0640]/g, '')
    : BENGALI_RE.test(w) ? w : w.toLowerCase();
  if (wordSet.has(key)) return null; // already a known word
  const maxDist = [...key].length <= 5 ? 1 : 2;
  let best = null;
  let bestDist = maxDist + 1;
  let tied = false;
  for (const cand of wordSet) {
    if (!script.test(cand)) continue;
    if (Math.abs([...cand].length - [...key].length) > maxDist) continue;
    const d = editDistance(key, cand, maxDist);
    if (d < bestDist - 0.01) { best = cand; bestDist = d; tied = false; }
    else if (Math.abs(d - bestDist) <= 0.01 && cand !== best) tied = true;
  }
  return best && !tied && bestDist <= maxDist ? best : null;
}

// Letter pairs Tesseract commonly confuses in Bangla print (aspirated vs
// plain, similar conjunct parts, vowel-sign lookalikes). Substituting one
// of these costs half a normal edit, so a suggestion that only differs by
// a known confusion beats an equally-distant unrelated word instead of
// tying with it and being suppressed.
const CONFUSION_PAIRS = [
  'চছ', 'জঝ', 'টঠ', 'ডঢ', 'তথ', 'দধ', 'পফ', 'বভ', 'শষ', 'ষস', 'শস',
  'নণ', 'মণ', 'রড়', 'য়য', 'ইঈ', 'উঊ', 'এঐ', 'ওঔ', 'িী', 'ুূ', 'েৈ', 'োৌ',
  'ংঙ', 'ঃহ', 'ঁং', 'কখ', 'গঘ', 'ঞঙ', 'টত', 'ণন',
];
const CONFUSIONS = new Set();
for (const pair of CONFUSION_PAIRS) {
  const [a, b] = [...pair];
  if (a && b) { CONFUSIONS.add(a + b); CONFUSIONS.add(b + a); }
}

function editDistance(a, b, cap) {
  const A = [...a], B = [...b];
  let prev = Array.from({ length: B.length + 1 }, (_, j) => j);
  for (let i = 1; i <= A.length; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= B.length; j++) {
      const sub = A[i - 1] === B[j - 1] ? 0
        : CONFUSIONS.has(A[i - 1] + B[j - 1]) ? 0.5 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + sub);
      // Adjacent transposition (common OCR/typing slip) at reduced cost.
      if (i > 1 && j > 1 && A[i - 1] === B[j - 2] && A[i - 2] === B[j - 1]) {
        cur[j] = Math.min(cur[j], prev[j - 2] + 0.7);
      }
      rowMin = Math.min(rowMin, cur[j]);
    }
    if (rowMin > cap) return cap + 1; // early exit: already too far
    prev = cur;
  }
  return prev[B.length];
}

export function lowConfidenceWords(words, threshold = 75) {
  const byWord = new Map();
  for (const w of words ?? []) {
    const text = (w.text ?? '').trim();
    if (!text || text.length < 2) continue;
    if (!/[\u0980-\u09FF\u0600-\u06FFA-Za-z]/.test(text)) continue;
    const conf = typeof w.confidence === 'number' ? w.confidence : 100;
    if (conf >= threshold) continue;
    const prev = byWord.get(text);
    if (!prev || conf < prev.confidence) byWord.set(text, { word: text, confidence: Math.round(conf) });
  }
  return [...byWord.values()].sort((a, b) => a.confidence - b.confidence);
}

/**
 * Flatten tesseract.js v5 blocks output into a flat word list.
 * Each word also carries its block/paragraph/line identity and its
 * reading-order index, so the overlay can select a whole line or
 * paragraph and copy it in the order Tesseract read it (for Arabic
 * that is right-to-left reading order, not left-to-right position).
 */
export function wordsFromBlocks(blocks) {
  const words = [];
  let blockId = 0, paraId = 0, lineId = 0;
  for (const block of blocks ?? []) {
    for (const para of block.paragraphs ?? []) {
      for (const line of para.lines ?? []) {
        for (const w of line.words ?? []) {
          words.push({
            text: w.text,
            confidence: w.confidence,
            // Pixel box in the prepared image; the overlay view maps it
            // onto the displayed image (see js/overlay.js).
            bbox: w.bbox ? { x0: w.bbox.x0, y0: w.bbox.y0, x1: w.bbox.x1, y1: w.bbox.y1 } : null,
            blockId, paraId, lineId,
            order: words.length,
          });
        }
        lineId++;
      }
      paraId++;
    }
    blockId++;
  }
  return words;
}

/** Levenshtein distance (for accuracy measurement in tests). */
export function levenshtein(a, b) {
  const s = [...String(a)], t = [...String(b)];
  if (!s.length) return t.length;
  if (!t.length) return s.length;
  let prev = Array.from({ length: t.length + 1 }, (_, i) => i);
  for (let i = 1; i <= s.length; i++) {
    const cur = [i];
    for (let j = 1; j <= t.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (s[i - 1] === t[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[t.length];
}

/** Character accuracy 0..1, whitespace-insensitive. */
export function charAccuracy(expected, actual) {
  const norm = (x) => String(x ?? '').replace(/\s+/g, ' ').trim();
  const e = norm(expected), a = norm(actual);
  if (!e.length) return a.length ? 0 : 1;
  return Math.max(0, 1 - levenshtein(e, a) / Math.max([...e].length, [...a].length));
}

# LocalOCR architecture

LocalOCR is a static, client-only web app: plain HTML, CSS and JavaScript
(ES modules), no framework and no build step. The two heavy dependencies —
[Tesseract.js](https://github.com/naptha/tesseract.js) for OCR and
[pdf.js](https://mozilla.github.io/pdf.js/) for PDFs — are loaded from a CDN
at pinned versions and cached by the service worker, so after first use the
app works fully offline. User documents are never sent anywhere; see
[Privacy model](#privacy-model).

## Overview

```
index.html ── loads ──► Tesseract.js (CDN, global `Tesseract`)
     │                  js/app.js (ES module)
     │                       ├── js/text-utils.js  (pure text logic)
     │                       ├── js/i18n.js        (interface translations)
     │                       └── js/wordlist.js    (spell-review wordlist)
     └── registers ──► sw.js (service worker, offline cache)
manifest.webmanifest ── PWA install metadata
```

Data flows in one direction: files enter a queue, are processed one at a
time (images through the OCR pipeline, PDFs through the PDF pipeline, which
may itself call the OCR pipeline per page), and the resulting text sections
are assembled into the editable result, where the review step flags doubtful
words.

## Modules

### `index.html` and `css/style.css`

The single page: file dropzone/pickers, settings (OCR language, cleanup
options, PDF mode, page range), progress, result and review areas, and the
word-fix dialog. Static text is annotated with `data-i18n`,
`data-i18n-aria` and `data-i18n-placeholder` attributes so `js/app.js` can
localize it. The page loads Tesseract.js from the CDN as a classic script
(global `Tesseract`) and `js/app.js` as an ES module.

### `js/app.js` — application and orchestration

Everything DOM- and workflow-related:

- **Interface language** — `t(key, params)` looks up strings in
  `js/i18n.js`, filling `{placeholder}` values, with English fallback.
  `applyLanguage()` sets `lang`/`dir` on the document (Arabic is RTL),
  re-renders all annotated elements and dynamic bits, and persists the
  choice in `localStorage` (`local-ocr-ui-lang`). It deliberately leaves the
  OCR result text and its content-based direction untouched.
- **File queue** — accepts images and PDFs via file picker, camera input,
  drag-and-drop and paste; classifies each file, shows thumbnails, and
  supports removal. Files are held as `File` objects (plus object URLs for
  image thumbnails) and processed sequentially, with a cancel button that
  terminates the OCR worker.
- **Image preprocessing** — pixel work lives in `js/preprocess.js` (pure
  functions on grayscale buffers, shared with the Node benchmark): dark-mode
  inversion, background-division lighting normalization, contrast stretch,
  projection-profile deskew, white border padding, scale planning, and
  adaptive/Otsu threshold variants. With cleanup off, the original file is
  OCR'd exactly as-is.
- **OCR attempt strategy** — `js/ocr-strategy.js` scores each pass by
  confident characters; weak passes retry with an adaptive-threshold
  variant, and sideways/upside-down pages are detected (projection-variance
  ratio, then garbage-pass turns) and re-read in the correct orientation.
  Worker parameters are reset before every recognition to prevent
  adaptive-classifier drift across files and pages.
- **OCR worker management** — a single Tesseract worker is created lazily
  for the selected language combination (`ben`, `eng`, `ara` joined with
  `+`), reused across files, and recreated when the language changes.
  Language data is cached by Tesseract.js in IndexedDB
  (`cacheMethod: 'write'`) for offline reuse. Progress events are routed to
  the current file/page progress display.
- **PDF orchestration** — pdf.js is imported lazily on first PDF use (so
  image-only sessions never download it), with its worker, CMaps and
  standard font data from the same pinned CDN version.
- **Result views** — the default result is a Lens-style overlay: each
  OCR'd image/page is shown with its recognized words on top, at their
  real positions; doubtful words are amber and zoom widens the stage
  inside a scrollable frame. Selection is free drag, like mouse text
  selection (Pointer Events, so mouse/touch/pen share one path): press
  anywhere on the image and drag as far as you want; every word between
  the start and the pointer in reading order highlights live, snapping
  to the nearest word when the pointer is on empty image area. A plain
  tap copies the single word, a drag ends in a sticky selection bar
  previewing the text with Copy / Select all / Share (Web Share API,
  copy fallback) / Search web / Clear, tapping empty area clears, and
  Shift+click extends from the last anchor. Lens-style drag handles at
  the selection ends adjust the range after selecting; pinch and
  double-tap/double-click zoom the stage (buttons too), and a short
  vibration confirms tap/drag selection on phones that support it. The stage uses
  `touch-action: none`, so a touch-drag on the image selects instead of
  scrolling (the page still scrolls from outside the image). Copying
  follows reading order (Arabic right-to-left); wrapped lines join with
  spaces so sentences stay whole, a line break follows a finished
  sentence, and a blank line marks a paragraph crossing. A toggle switches
  to the plain text view (editable, copy/download). Text-layer PDF pages
  have no image, so they appear in the text view only.
- **Result and review** — sections are joined with `===== title =====`
  headers, the result direction is set from the script balance (Arabic-
  dominant → RTL, otherwise `auto`), and the review lists are rendered from
  `lowConfidenceWords()` and `findUnknownWords()`. Tapping a flagged word
  opens a dialog to replace it everywhere or add it to the personal
  dictionary (`localStorage`, `local-ocr-personal-dict`). Flagged words
  also show a dictionary correction suggestion when one wordlist word is
  unambiguously close (`suggestCorrection()`, edit distance; the dialog
  is prefilled with it) — suggestions are never applied silently, so
  proper nouns stay untouched unless the user accepts. Copy uses the
  Clipboard API with a fallback; downloads produce `ocr-result.txt` /
  `ocr-result.md` (Markdown conversion via `toMarkdown()`, section headers
  becoming `##`).
- **PWA registration** — registers `sw.js` when available.

### `js/overlay.js` — overlay box mapping

Pure helpers for the Lens-style view. The app displays a colour copy of
the source transformed exactly like the OCR pipeline transformed it
(quarter/half turn + deskew angle); word boxes from Tesseract are in
"prepared" coordinates, which differ from that display image only by the
white quiet-zone border. `toOverlayBoxes()` subtracts the border and
expresses boxes as percentages, so chips track the image at any size or
zoom. Boxes also carry block/paragraph/line identity and reading order
(from `wordsFromBlocks()`): `rangeBoxes()` turns a drag's start/end
words into the inclusive reading-order range, `nearestBox()` snaps a
pointer on empty image area to the closest word, and `selectionText()`
renders the range copyable (wrapped lines joined, sentence/paragraph
breaks kept). `js/ocr-strategy.js` reports the
winning attempt's geometry (turns, skew, size, border) for this mapping.

### `js/text-utils.js` — pure text logic

No DOM, no network: every export is unit-tested with `node --test`
(`tests/text-utils.test.mjs`). It contains:

- `normalizeSpaces()` / `tidyPunctuation()` — whitespace and bidi-control
  cleanup; safe punctuation fixes (space before । ، ؟ etc., danda spacing,
  `|` misread as danda in Bengali context). It never rewrites a word.
- `formatOcrText()` — turns raw OCR output (hard line breaks everywhere)
  into arranged text: wrapped paragraph lines are joined, paragraph breaks,
  headings and bullet/numbered lists (including Bangla and Arabic-Indic
  numerals) are preserved, list continuations stay attached.
- `toMarkdown()` — normalizes list markers for the `.md` download.
- `reconstructPdfText()` — rebuilds reading-order text from pdf.js text
  items: groups items into lines by vertical position, orders items
  left-to-right or right-to-left for Arabic-dominant lines, inserts spaces
  where there is a real horizontal gap, detects headings by font size, and
  inserts paragraph breaks on large vertical gaps.
- `fixArabicOrder()` — detects visual-order (reversed) Arabic lines using a
  plausibility score (definite article, ta marbuta, common function words)
  and reverses them by grapheme-ish clusters so harakat stay attached to
  their letters.
- `detectGarbled()` — heuristic detection of unusable text layers: legacy
  Bijoy/ANSI Bangla (character set, mixed-case words, Bengali without vowel
  signs), Arabic presentation forms, and replacement/private-use
  characters. Returns `{ garbled, score, reasons }`.
- `parsePageRange()` — parses `1-5, 8, 10-` style input into a sorted page
  list; empty input means all pages.
- `findUnknownWords()` / `lowConfidenceWords()` / `wordsFromBlocks()` —
  review helpers: dictionary lookup with Arabic diacritic stripping and
  prefix handling, Tesseract confidence filtering (default threshold 75),
  and flattening Tesseract's block output into a word list.
- `levenshtein()` / `charAccuracy()` — accuracy measurement used by the OCR
  test suite.

### `js/i18n.js` — interface translations

The only place non-English interface text lives. Exports `UI_LANGUAGES`
(`en`, `bn`, `ar`), `DEFAULT_UI_LANGUAGE` (`en`) and `STRINGS`, one object
per language with identical keys (97 at the time of writing). All code,
comments and identifiers elsewhere are in English; the Bangla and Arabic
strings here are translation data. Key parity across the three languages is
a hard rule — see [CONTRIBUTING.md](../CONTRIBUTING.md).

### `js/wordlist.js` — spell-review wordlist

A deliberately small bundled wordlist (roughly 440 Bangla, 680 English and
190 Arabic words) exported as a single `WORDLIST` set, plus per-language
counts. It catches obvious OCR mistakes while keeping the app light; a
correct rare word may still be flagged, and the user can add it to their
personal dictionary with one tap.

### `sw.js` and `manifest.webmanifest` — PWA shell

The manifest provides install metadata (name, icons, theme). The service
worker precaches the app shell (`index.html`, CSS, the four JS modules,
manifest, icons) under a versioned cache name, deletes older caches on
activation, and runtime-caches same-origin GET requests plus the pinned CDN
libraries and OCR language data (jsDelivr / tessdata / unpkg) cache-first,
filling from the network on a miss. Bump the cache version in `sw.js`
whenever shell files change.

## OCR pipeline (images)

1. The image file is decoded with `createImageBitmap` (falling back to the
   original file if decoding fails).
2. `preprocessToBlob()` applies the selected cleanup options and returns a
   PNG blob, or `null` to use the original.
3. The Tesseract worker recognizes the blob, returning text plus block data;
   words with confidence scores are collected for the review step.
4. `formatOcrText()` arranges the raw text into paragraphs, headings and
   lists.

## PDF pipeline

For each selected page (page range parsed by `parsePageRange()`), depending
on the PDF mode setting:

- **Automatic (default)** — extract the text layer with pdf.js
  (`getTextContent()`), rebuild it with `reconstructPdfText()`, and accept
  it as exact text if it has enough content and `detectGarbled()` passes.
  A garbled layer (e.g. Bijoy Bangla) or a missing layer falls through to
  OCR.
- **Text layer only** — always use the extracted text, warning if it looks
  garbled; pages without a layer are reported as such.
- **Force OCR** — skip the text layer entirely.

OCR pages are rendered to a canvas at roughly 300 DPI (capped at about
9 megapixels to protect phone memory), passed through the same
preprocessing as images, recognized, and formatted. Pages are processed one
at a time and freed (`page.cleanup()`, canvas reset) before the next, and
the run reports how many pages were exact-text, OCR'd, or detected garbled.

## Privacy model

- Documents and extracted text exist only in page memory and in the result
  box. Nothing is uploaded; there is no backend, account, analytics or
  tracking code.
- Persistent storage is limited to the device: interface-language choice
  and personal dictionary in `localStorage`, Tesseract language data in
  IndexedDB, and the service-worker cache.
- The only network traffic is fetching the app's own static files and, on
  first use, the pinned Tesseract.js/pdf.js libraries and language data
  from the CDN. Those requests contain no document content.

## Tests

- `tests/text-utils.test.mjs` — unit tests for the pure text logic
  (`npm test`), run in CI with the syntax check (`npm run check`) on every
  push and pull request.
- `tests/ocr-accuracy.mjs` — end-to-end accuracy measurement in Node using
  the same Tesseract.js/pdf.js versions and language data as the browser,
  against synthetic printed samples generated by `tests/make-samples.py`
  (`npm run test:ocr`). The numbers in the READMEs come from this suite.

## Installable apps (Android / Windows / Linux / macOS)

The website's web core is the single source of truth for every
platform. Thin wrappers package it without duplicating app code:

- `apps/shared/prepare-web.mjs` copies the web core into a wrapper's
  generated `web/` folder, downloads the pinned Tesseract.js / pdf.js
  libraries and ben/eng/ara language data into `web/vendor/`, and
  rewrites CDN URLs to those local files. Installed apps are therefore
  fully offline from first launch, with the identical engine, language
  data and preprocessing as the website — same OCR quality everywhere.
- `apps/desktop/` is an Electron shell. It serves `web/` over a custom
  `app://` protocol (ES modules, workers and WASM need a secure origin;
  `file://` would block them) with Node integration disabled.
  electron-builder produces the Windows NSIS installer, macOS dmgs
  (Intel + Apple silicon) and Linux AppImage/.deb. Electron was chosen
  over Tauri for build reliability across the three runner OSes and a
  rendering engine identical to the tested browser, at the cost of a
  larger installer.
- `apps/android/` is a Capacitor shell. The native `android/` project
  is generated (`npx cap add android`), never committed;
  `apps/android/patch-abi-splits.mjs` adds Gradle ABI splits so builds
  emit separate `armeabi-v7a` (32-bit) and `arm64-v8a` (64-bit) APKs
  plus a universal APK. The app has almost no native code, so the
  splits are near-identical in size.
- `.github/workflows/apps.yml` builds all installers on free
  GitHub-hosted runners (manual dispatch, or a `v*` tag to also attach
  them to a Release). Builds are unsigned — see `docs/BUILDING.md` for
  the install-time warnings that causes and the release-signing steps.
- **In-app updates (Android + desktop):** `prepare-web.mjs` stamps
  `js/build-info.js` in the bundled copy with the platform and the
  version being built (release tag in CI, else root `package.json` —
  the single source). On launch, and from a "Check for updates"
  button, the app asks the GitHub Releases API for the latest release
  and compares tags (`js/update.js`, pure and unit-tested). Android
  is offered the APK asset matching its ABI (universal fallback) in
  the system browser; desktop is sent to the release page. The
  website never checks. Android `versionCode` is stamped from the
  version in CI (`apps/android/patch-version.mjs`) and the debug
  signing key is kept stable (repo secret, else Actions cache) so a
  new APK installs over the old one — see `docs/BUILDING.md`.

## Engine choice (researched, measured)

The OCR engine is Tesseract.js with its default language data, which is
integerized `tessdata_best` from jsDelivr (`@tesseract.js-data`), not
`tessdata_fast`. Alternatives were evaluated for a 100%-local phone
browser (GitHub Pages, no server):

- **Float `tessdata_best`** — rejected by measurement: 7.5x the Bengali
  download (10.3 MB vs 1.37 MB; 34.6 MB for three languages), slower,
  and no accuracy gain on the sample set (97.62% vs 98.38% overall).
- **`tessdata_fast`** — slightly ahead on synthetic samples (98.52%,
  faster, 0.55 MB Bengali) but the synthetic set is saturated; switching
  needs a real-page A/B first, not synthetic evidence.
- **PaddleOCR PP-OCR** — no Bengali recognizer in any version (Arabic
  exists); Bengali only in a ~0.9B vision-language model. Not feasible.
- **Surya** — Bengali+Arabic, but a 650M+ VLM (~1.4 GB). Not feasible
  on a phone browser.
- **EasyOCR** — Bengali+Arabic, but ONNX recognizers are ~205 MB per
  script. Not feasible as-is.
- **TrOCR** — English-only official checkpoints, line-level. Rejected.
- **Python/Pyodide** — changes none of the above; the models, not the
  language, are the constraint.

So quality work stays on the Tesseract path: preprocessing, retry
strategy, and dictionary-guided correction suggestions (never silent).
The realistic ceiling is near-clean modern print, with old-print errors
surfaced in the review list — not cloud-ML (Google Lens) parity.
Next candidates, ranked: a larger lazy-loaded Bangla wordlist for
corrections, a real-page test set for fast-vs-current A/B, and
old-print preprocessing / low-confidence line re-OCR.

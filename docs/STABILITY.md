# Stability checklist

What was verified in the stabilization round, and the limits that remain.
LocalOCR is a fully local, free OCR tool: near-Lens behaviour and
accuracy on clean print is the target. Lens itself is cloud ML trained
on billions of images; matching it everywhere (old print, handwriting,
scene text) from a phone browser is not claimed.

## Verified

- [x] Unit tests green (`npm test`), syntax gate green (`npm run check`),
      i18n key parity across English/Bangla/Arabic.
- [x] Accuracy harness (`npm run test:ocr`, same pipeline as the app):
      mean character accuracy unchanged at 98.57% over 30 synthetic
      cases (clean + hard photo-like + PDFs).
- [x] Corrupt/empty/oversized/unsupported files are skipped or reported
      per file; one bad file or PDF page no longer loses the batch.
- [x] Password-protected and corrupt PDFs, missing PDF/OCR libraries
      (offline first load, CDN failure), and impossible page ranges all
      show a clear message in the interface language.
- [x] Stop mid-OCR terminates the engine; a crashed/hung engine is reset
      so the next run starts fresh instead of failing forever.
- [x] Queue and settings cannot change mid-run; a run works on a
      snapshot, so rapid re-runs and language switching cannot mix jobs.
- [x] Copy only reports success when a copy path actually worked.
- [x] Cancelled touch gestures never copy or clear a selection.
- [x] Blocked/full browser storage cannot crash startup or saving.
- [x] Service worker precaches the pinned OCR/PDF engine files, so the
      installed web app works offline after the first visit; language
      data is cached per language on first use.
- [x] Update check has a network timeout and ignores draft/prerelease
      releases; app builds have job timeouts and cannot cancel a
      release build already in flight.
- [x] Correction suggestions use confusion-weighted distance (known
      Tesseract letter confusions cost less), so real old-print errors
      suggest the right word instead of tying with unrelated words.
      Suggestions are never applied silently.
- [x] Real-page A/B (Tagore 1933 book pages + Bangla Academy sign
      photo; no ground truth, so confidence/known-word counts only):
      fast traineddata rejected (faster on dense pages, but one dense
      page degraded, mean confidence 84 -> 79, and the sign photo
      collapsed to 3 garbage words vs 29); low-confidence line re-OCR
      rejected (20 worst lines, confidence 81.6 -> 81.0, known errors
      survived, one correct word destroyed); larger render kept only
      as an adaptive retry for sparse weak PDF pages (<= 60 words,
      mean confidence < 75, raised pixel cap, must win on
      confidentChars) — on the sparse book page it raised mean
      confidence 65 -> 83 and fixed several words, while dense pages
      skip it (no gain, more memory).

## Known limits (honest)

- Old print (e.g. 1930s Bangla books), curved/shadowed pages and
  handwriting produce more errors; doubtful words are surfaced in the
  review list with one-tap correction suggestions.
- Arabic harakat/tashkeel are often missed; vocalized text needs
  verification against the original.
- A larger Bangla dictionary was evaluated and rejected for now: the
  available hunspell bn_BD wordlist is GPL-2.0, which does not fit this
  MIT-licensed bundle. The bundled wordlist stays modest on purpose;
  the personal dictionary covers a user's own vocabulary.
- Very large PDFs are processed page by page, but every page's text
  and overlay image is kept for the result view — use page ranges for
  huge scanned books on low-memory phones.
- Android/desktop builds are unsigned (free route): install-time
  warnings remain, and Android update-over-install depends on the
  signing key staying stable (see docs/BUILDING.md).
- Selection is per image/page; a drag cannot span two pages.

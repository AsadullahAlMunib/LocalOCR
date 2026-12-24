# Changelog

All notable changes to LocalOCR are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.2.0] - 2026-12-24

### Added

- Professional repository documentation: polished trilingual READMEs
  (English, Bangla, Arabic), this changelog, a contributing guide, an
  architecture overview, and issue/pull-request templates.
- Harder photo-like accuracy test suite (rotation, shadows, blur, JPEG
  artifacts, small fonts, two columns, dark screenshots, sideways and
  upside-down pages, hard PDFs) with a reproducible benchmark harness.
- Shared preprocessing module (`js/preprocess.js`) and OCR attempt/retry
  strategy (`js/ocr-strategy.js`), used by both the app and the benchmark.

### Changed

- Image cleanup now normalizes uneven lighting, inverts dark-mode
  screenshots, deskews tilted pages, adds a white border and plans scaling
  for both accuracy and speed. Mean character accuracy on the hard
  photo-like sample set rose from 57.60% to 99.09%; the clean set mean is
  98.12%.
- Weak OCR passes automatically retry with an adaptive-threshold variant,
  and sideways/upside-down pages are detected and re-read in the correct
  orientation.
- The Tesseract worker's parameters are reset before every recognition,
  fixing accuracy drift across multi-image and multi-page runs.
- Faster image encoding for OCR (JPEG instead of PNG, same measured
  accuracy).

### Fixed

- One corrupt or unsupported file no longer stops the whole batch; empty,
  oversized and unsupported files are skipped with a clear message in the
  interface language. Password-protected and corrupt PDFs, image decode
  failures and cancellation are handled gracefully.
- EXIF photo orientation is honored, and files with missing MIME types
  (common on Android) are detected by extension.

## [1.1.0] - 2026-12-24

### Added

- Interface language dropdown — English (default), Bangla or Arabic — with
  a fully right-to-left Arabic interface. The choice is remembered on the
  device and is independent of the OCR text language.
- All interface strings moved into a single translation module
  (`js/i18n.js`) with identical keys across the three languages.

### Changed

- The entire codebase — code, comments and identifiers — is now in English;
  Bangla and Arabic text lives only as translation data in `js/i18n.js`
  (and in the wordlist data used for spell review).

## [1.0.0] - 2026-12-24

### Added

- Fully local, in-browser OCR for Bangla, English and Arabic in any
  combination, powered by Tesseract.js in a Web Worker.
- Image input by upload, camera capture, paste and drag-and-drop, including
  multiple images at once, with grayscale/contrast cleanup, upscaling of
  small images, and an optional black-and-white (Otsu) threshold.
- PDF support via pdf.js: per-page exact text-layer extraction when a usable
  layer exists, rendering plus OCR otherwise. Mixed PDFs are handled page by
  page; page ranges and forced text-only/OCR-only modes are supported.
- Detection of garbled text layers (legacy Bijoy-font Bangla, Arabic
  presentation forms) with automatic fallback to OCR, and correction of
  visual-order Arabic lines.
- Formatted output: wrapped lines joined, paragraphs/headings/lists
  preserved, Bangla danda and Arabic punctuation spacing fixed, correct
  right-to-left display for Arabic.
- Review step flagging low-confidence OCR words and words missing from the
  bundled dictionary, with tap-to-fix and a personal dictionary stored on
  the device.
- Editable result with copy and download as `.txt` / `.md`.
- Installable PWA: after the first download of the engine and language
  files, the app works fully offline.
- Unit tests for the text-processing module and a Node-based OCR accuracy
  test suite using synthetic printed samples.

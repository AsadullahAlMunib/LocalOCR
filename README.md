# LocalOCR

**Bangla, English and Arabic OCR that runs entirely in your browser — no server, no uploads, no account.**

[![Tests](https://github.com/AsadullahAlMunib/LocalOCR/actions/workflows/test.yml/badge.svg)](https://github.com/AsadullahAlMunib/LocalOCR/actions/workflows/test.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Live demo](https://img.shields.io/badge/Live%20demo-Open%20LocalOCR-brightgreen)](https://asadullahalmunib.github.io/LocalOCR/)

**English** | [বাংলা](README_BN.md) | [العربية](README_AR.md)

LocalOCR extracts neatly formatted text from book and notebook photos,
screenshots, multiple images, and both kinds of PDF — text-based and
scanned/image-based, including mixed PDFs — right in your phone's browser.
Your images and PDFs **never leave the device**. After the language files are
downloaded once, it also works offline as an installable PWA.

**▶ Live demo: https://asadullahalmunib.github.io/LocalOCR/**

## Features

- 🔎 **Lens-style result**: recognized words appear on top of the image, right where they are — drag across the words to select as much as you want — like selecting text with a mouse — tap a word to copy it, adjust the selection with drag handles, copy/share/search the selection, pinch or double-tap to zoom, or switch to the plain text view to edit and copy everything

- **Images** — upload, camera capture, paste, drag-and-drop, and multiple
  images at once.
- **Smart PDF handling** — each page is checked for a text layer first. If one
  exists, the text is extracted **exactly**; if it is missing or garbled
  (legacy Bijoy-font Bangla, Arabic presentation forms), the page is rendered
  and OCR'd instead. Mixed PDFs are handled page by page, and page ranges are
  supported (e.g. `1-5, 8`). You can also force text-only or OCR-only mode.
- **Trilingual OCR** — Bangla, English and Arabic in any combination
  (see [Languages](#languages)).
- **Trilingual interface** — English (default), Bangla or Arabic, switchable
  from the dropdown at the top and remembered on the device. The Arabic
  interface is fully right-to-left. Interface language is independent of the
  OCR text language.
- **Formatted output** — wrapped lines are joined, paragraphs, headings and
  lists are preserved, and Bangla danda (।) and Arabic punctuation (، ؟)
  spacing is fixed. Arabic results are shown correctly right-to-left.
- **Built-in review step** — low-confidence OCR words and words missing from
  the dictionary are flagged; tap any flagged word to fix it or add it to
  your personal dictionary, which is stored on the device only.
- **Editable result** — copy to the clipboard or download as `.txt` / `.md`.
- **Image cleanup** — grayscale with contrast stretch, small images upscaled;
  optional black-and-white (Otsu) threshold.
- **Offline PWA** — installable to the home screen; after the first download
  of the engine and language files, everything runs from cache.
- **No build step** — plain HTML, CSS and JavaScript. Clone it, serve it,
  or publish it straight from a branch.

## How it works

1. **Add files** — photos, screenshots or PDFs, by picker, camera, paste or
   drag-and-drop.
2. **Pick the text language** — choose only the language(s) actually in the
   document; fewer languages means faster, more accurate OCR.
3. **Extract** — images are cleaned up and read by
   [Tesseract.js](https://github.com/naptha/tesseract.js) in a Web Worker.
   PDF pages with a usable text layer are extracted exactly with
   [pdf.js](https://mozilla.github.io/pdf.js/); other pages are rendered at
   roughly 300 DPI and OCR'd.
4. **Review and export** — fix flagged words in place, then copy or download
   the result as plain text or Markdown.

Everything runs client-side. The only network requests the app ever makes are
for its own static files and the pinned CDN libraries/language data on first
use (see [Privacy](#privacy)).

## Languages

| | Options |
|---|---|
| **OCR text language** | Bangla + English (default) · Bangla · English · Arabic · Arabic + English · Arabic + Bangla · Bangla + English + Arabic |
| **Interface language** | English (default) · বাংলা · العربية (RTL) |

## Measured accuracy

Character accuracy from real OCR runs on our own synthetic printed samples.
These numbers describe those samples only — real photos vary with lighting,
angle and print quality, which is why the review step exists.

| Sample | OCR language | Character accuracy |
|---|---|---|
| Bangla image | Bangla | 98.77% |
| English image | English | 100% |
| Mixed Bangla + English image | Bangla + English | 100% |
| Arabic image (no diacritics) | Arabic | 95.31% |
| Arabic image (full harakat) | Arabic | 88.71% (97.26% ignoring diacritics) |
| Arabic + English image | Arabic + English | 100% |
| Photo-like Bangla (tilted, noise, low contrast) | Bangla | 98.77% |
| Text PDF (Bangla + English, 2 pages) | — (exact extraction) | 100% |
| Arabic text PDF | — (exact extraction) | 100% |
| Scanned PDF | Bangla + English | 100% |
| Mixed PDF (page 1 text, page 2 scanned Arabic) | Arabic | 97.73% |
| Hard photo-like Bangla (rotated, shadow, blur, JPEG) | Bangla | 99.48% |
| Hard photo-like English (rotated, shadow) | English | 100% |
| Hard photo-like Arabic (rotated, shadow) | Arabic | 99.55% |
| Sideways Bangla page (90°) | Bangla | 99.21% |
| Upside-down English page (180°) | English | 100% |
| Two-column page | Bangla + English | 100% |
| Dark-mode screenshot | English | 100% |
| Hard scanned PDF (rotated, shadow) | Bangla | 99.48% |
| Multi-page mixed PDF (4 pages) | Bangla + English + Arabic | 98.37% |

A harder photo-like sample set was added (17 samples: rotation, shadows, blur, JPEG artifacts, small fonts, two columns, dark screenshots, sideways/upside-down pages, hard PDFs). Mean character accuracy on that set rose from 57.60% (previous pipeline) to **99.09%**; the clean set mean is 98.12%. Fully vocalized Arabic remains the weakest case.

The black-and-white threshold made the photo-like sample worse (97.56%), so
it is off by default.

## Honest limits

- **Text-based PDFs are extracted exactly** — direct text, no OCR involved.
- OCR from images and scans is **never 100% error-free**. On clean printed
  samples we measured 96–100% character accuracy (table above); expect less
  from difficult photos, and always use the review step.
- **Arabic harakat/tashkeel** (diacritics) are often missed or misread by
  Tesseract. For fully vocalized Quranic text, always verify against the
  original.
- Handwriting, blurry or tilted photos, and very small fonts give poor
  results.
- The first OCR run downloads the engine and language files (Bangla ≈ 1.4 MB,
  English ≈ 3 MB, Arabic ≈ 1.7 MB); afterwards it runs offline from cache.
- Long scanned PDFs can be slow on a phone — process them in page ranges.

## Privacy

- Images, PDFs and extracted text are processed **entirely on your device**
  and are never uploaded anywhere. There is no server, no account, no
  analytics and no tracking.
- The only data stored is on the device itself: your interface-language
  choice and personal dictionary (in `localStorage`), plus cached app files
  and language data for offline use.
- On first use the browser downloads the app's static files and the pinned
  Tesseract.js / pdf.js libraries and language data from a CDN. Those
  requests carry no document content.

## Usage

Open the [live demo](https://asadullahalmunib.github.io/LocalOCR/) on your
phone or computer — nothing to install. To use it like an app, open it once,
then choose **"Add to Home screen"** (or **Install app**) from the browser
menu; after the first OCR run it works offline.

## Apps for Android, Windows, Linux and macOS

The same LocalOCR — same engine, same quality — is also packaged as
installable apps that work fully offline. Download them from the
repository's **Releases** page, or build them yourself from the
**Actions** tab ("Build apps" workflow). See
[docs/BUILDING.md](docs/BUILDING.md) for details.

- **Android:** three APKs — `LocalOCR-android-arm64-v8a.apk` (64-bit,
  most modern phones), `LocalOCR-android-armeabi-v7a.apk` (32-bit, older
  phones) and `LocalOCR-android-universal.apk` (both, if unsure). They
  are nearly the same size; the split just guarantees your phone can
  install it. Allow "install unknown apps" when asked. The Android
  app checks for updates itself and offers the new APK when one is
  released (there is also a "Check for updates" button in the app).
- **Windows:** `LocalOCR-windows-x64.exe` installer. It is unsigned, so
  SmartScreen may warn — choose **More info → Run anyway**.
- **macOS:** `LocalOCR-macos-arm64.dmg` (Apple silicon) or
  `LocalOCR-macos-x64.dmg` (Intel). Unsigned, so on first open
  right-click the app and choose **Open**.
- **Linux:** `LocalOCR-linux-x86_64.AppImage` (make it executable first)
  or `LocalOCR-linux-amd64.deb`.

## Publish your own copy on GitHub Pages

LocalOCR has no build step, so it can be published straight from a branch:

1. Fork or upload this repository to GitHub.
2. Go to **Settings → Pages**.
3. Under **Build and deployment**, choose **Source: Deploy from a branch**,
   branch `main`, folder `/ (root)`, and save.
4. Your copy will be live at `https://<your-username>.github.io/<repo-name>/`.

## Development

No build step — any static server works:

```bash
python3 -m http.server 8000   # then open http://localhost:8000
npm test                      # unit tests (node --test)
npm run check                 # syntax check for all JS entry points
```

OCR accuracy tests run in Node with the same libraries the browser uses:

```bash
npm install
pip install --target .pylibs reportlab
python3 tests/make-samples.py
# Language files — exactly the ones the browser downloads from the CDN:
mkdir -p tests/tessdata
for l in ben eng ara; do
  curl -L -o tests/tessdata/$l.traineddata.gz \
    https://cdn.jsdelivr.net/npm/@tesseract.js-data/$l/4.0.0_best_int/$l.traineddata.gz
done
npm run test:ocr
```

Every push and pull request runs the syntax check and unit tests via GitHub
Actions (`.github/workflows/test.yml`).

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for how the code is
organized, and [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull
request. Release history is in [CHANGELOG.md](CHANGELOG.md).

## Tech stack

| Piece | Role |
|---|---|
| [Tesseract.js](https://github.com/naptha/tesseract.js) 5.1.1 | OCR engine (Web Worker + WebAssembly), loaded from CDN and cached |
| [pdf.js](https://mozilla.github.io/pdf.js/) 4.2.67 | PDF parsing, text-layer extraction and page rendering, loaded from CDN |
| Vanilla HTML / CSS / JavaScript (ES modules) | The app itself — no framework, no bundler |
| PWA (web app manifest + service worker) | Installable, offline after first use |

## Contributing

Bug reports, feature requests and pull requests are welcome — see
[CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE) © Md Asadullah Al Munib

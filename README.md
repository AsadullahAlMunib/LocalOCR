# LocalOCR — Bangla + English + Arabic OCR

**English** | [বাংলা](README_BN.md) | [العربية](README_AR.md)

A fully local, in-browser OCR tool for **Bangla, English and Arabic**. It extracts
neatly formatted text from book/notebook photos, screenshots, multiple images, and
both kinds of PDF (text-based and scanned/image-based, including mixed PDFs) —
right in your phone's browser. **Images and PDFs never leave the device**: no
server, no account, no card. After the first download of the language files it
also works offline (PWA).

**Live demo:** https://asadullahalmunib.github.io/LocalOCR/

## Features

- 📷 Images: upload, camera capture, paste, drag-and-drop, multiple images at once
- 📄 PDFs: each page is checked for a text layer first — if present, the text is
  extracted **exactly**; if missing or garbled (legacy Bijoy-font Bangla, Arabic
  presentation forms), the page is rendered and OCR'd. Mixed PDFs are handled
  page by page. Page ranges supported (e.g. `1-5, 8`).
- 🖥️ Interface language: English (default), Bangla or Arabic, switchable
  from the dropdown at the top (Arabic interface is right-to-left). This is
  separate from the OCR text language below; the choice is remembered.
- 🌐 Languages: Bangla+English (default), Bangla only, English only, Arabic only,
  Arabic+English, Arabic+Bangla, or all three. Fewer languages = faster and more
  accurate.
- ✨ Formatted output: wrapped lines joined, paragraphs/headings/lists preserved,
  Bangla danda (।) and Arabic punctuation (، ؟) spacing fixed. Arabic is shown
  correctly right-to-left (RTL).
- 🔍 Review step: low-confidence OCR words and words missing from the dictionary
  are flagged; tap to fix them or add them to your personal dictionary (stored
  on the device only).
- 📋 Editable result with copy and download (.txt / .md).
- 🖼️ Image cleanup (grayscale + contrast, small images upscaled); optional
  black-and-white threshold.

## Honest limits

- **Text-based PDFs are extracted exactly** (direct text, no OCR).
- OCR from images/scans is **never 100% error-free** — that is why the review
  step exists. On clean printed samples our tests measured 96–100% character
  accuracy (table below).
- **Arabic harakat/tashkeel** (diacritics) are often missed or misread by
  Tesseract — for fully vocalized Quranic text, always verify against the
  original.
- Handwriting, blurry/tilted photos and very small fonts give poor results.
- The first OCR run downloads language files (Bangla ≈1.4 MB, English ≈3 MB,
  Arabic ≈1.7 MB, plus the engine); afterwards it runs offline from cache.
- Long scanned PDFs can be slow on a phone — process them in page ranges.

## Measured accuracy

Character accuracy from real OCR runs on our own synthetic printed samples:

| Sample | Language | Accuracy |
|---|---|---|
| Bangla image | Bangla | 99.59% |
| Bangla image | Bangla+English | 97.95% |
| English image | English | 100% |
| Mixed Bangla+English image | Bangla+English | 100% |
| Arabic image (no diacritics) | Arabic | 96.88% |
| Arabic image (full harakat) | Arabic | 85.48% (95.89% ignoring diacritics) |
| Arabic+English image | Arabic+English | 100% |
| Photo-like Bangla (tilted, noise, low contrast) | Bangla | 98.77% |
| Text PDF (Bangla+English, 2 pages) | — | 100% (exact) |
| Arabic text PDF | — | 100% (exact) |
| Scanned PDF | Bangla+English | 100% |
| Mixed PDF (page 1 text, page 2 scanned Arabic) | Arabic | 98.58% |

The black-and-white threshold made the photo-like sample worse (97.56%), so it
is off by default.

## Publish on GitHub Pages

This tool has no build step, so it can be published straight from the branch:

1. Upload all files of this repo to GitHub.
2. Go to **Settings → Pages**.
3. Under **Build and deployment**, choose **Source: Deploy from a branch**,
   branch `main`, folder `/ (root)`, and save.
4. Your link will be `https://<your-username>.github.io/<repo-name>/`
5. Open the link on your phone and use the browser menu's
   **"Add to Home screen"** to use it like an app.

## Development

No build step — any static server works:

```bash
python3 -m http.server 8000   # then http://localhost:8000
npm test                      # unit tests (node --test)
```

OCR accuracy tests (in Node, with the same libraries as the browser):

```bash
npm install
pip install --target .pylibs reportlab
python3 tests/make-samples.py
# language files (exactly the ones the browser downloads from the CDN):
mkdir -p tests/tessdata
for l in ben eng ara; do
  curl -L -o tests/tessdata/$l.traineddata.gz \
    https://cdn.jsdelivr.net/npm/@tesseract.js-data/$l/4.0.0_best_int/$l.traineddata.gz
done
npm run test:ocr
```

Every push and pull request also runs the syntax check and unit tests
automatically via GitHub Actions (`.github/workflows/test.yml`).

## Tech

[Tesseract.js](https://github.com/naptha/tesseract.js) 5.1.1 (OCR, from CDN,
cached) · [pdf.js](https://mozilla.github.io/pdf.js/) 4.2.67 (PDF, from CDN) ·
vanilla HTML/CSS/JS · PWA (manifest + service worker).

## License

MIT — see [LICENSE](LICENSE).

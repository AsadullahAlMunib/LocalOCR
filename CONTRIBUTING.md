# Contributing to LocalOCR

Thanks for your interest in LocalOCR. Bug reports, feature requests,
documentation fixes and pull requests are all welcome.

## Ground rules

These are the project's core commitments — changes that break them will not
be merged:

- **Fully local.** Images, PDFs and extracted text must never leave the
  device. No server calls with user content, no analytics, no tracking, no
  accounts.
- **Free and open.** No paid services, no API keys, no card requirements.
- **Honest about accuracy.** OCR is never 100% error-free; documentation and
  UI copy must not claim otherwise. Measured numbers must come from real
  test runs.
- **No build step.** The app is plain HTML, CSS and JavaScript (ES modules)
  that can be published straight from a branch. Please do not introduce a
  bundler or framework without discussing it first in an issue.

## Getting started

There is nothing to build. Clone the repository and serve it with any static
server:

```bash
git clone https://github.com/AsadullahAlMunib/LocalOCR.git
cd LocalOCR
python3 -m http.server 8000   # then open http://localhost:8000
```

Node.js is only needed for the tests:

```bash
npm test        # unit tests (node --test)
npm run check   # syntax check for all JS entry points
```

The OCR accuracy suite additionally needs the sample generator and the same
language files the browser downloads; see the Development section of
[README.md](README.md) for the full setup, then run `npm run test:ocr`.

## Project layout

| Path | What it is |
|---|---|
| `index.html`, `css/style.css` | Page structure and styling |
| `js/app.js` | UI wiring, file queue, OCR/PDF orchestration, review step |
| `js/text-utils.js` | Pure text helpers (formatting, PDF reconstruction, garble detection) — unit-tested |
| `js/i18n.js` | All interface translations (English, Bangla, Arabic) |
| `js/wordlist.js` | Bundled wordlist for spell-review highlighting |
| `sw.js`, `manifest.webmanifest` | PWA offline caching and install metadata |
| `tests/` | Unit tests and the OCR accuracy suite |

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the details.

## Code style

- **All code, comments and identifiers are in English — always.** The only
  places non-English text may appear are translation data in `js/i18n.js`,
  wordlist data in `js/wordlist.js`, and the localized READMEs.
- Follow the existing style: ES modules, two-space indentation, single
  quotes, semicolons, `const`/`let` (no `var`). `.editorconfig` covers the
  basics.
- Keep pure logic in `js/text-utils.js` (no DOM, no network) so it stays
  unit-testable; keep DOM and orchestration in `js/app.js`.
- Comment the *why*, especially around Bangla/Arabic text handling where the
  reason is not obvious from the code.
- If you change the app shell (files cached by `sw.js`), bump the cache
  version in `sw.js` so returning users get the update.
- If you change user-facing behavior, update all three READMEs
  (`README.md`, `README_BN.md`, `README_AR.md`) and add a `CHANGELOG.md`
  entry under **Unreleased**.

## Internationalization (i18n)

- Every interface string lives in `js/i18n.js`, keyed identically in the
  `en`, `bn` and `ar` objects. **Key parity is mandatory:** adding, renaming
  or removing a key means doing it in all three languages in the same change.
- Placeholders use `{name}` syntax and are filled in by `t()` in `js/app.js`.
- Static text in `index.html` is wired with `data-i18n`,
  `data-i18n-aria` and `data-i18n-placeholder` attributes.
- The Arabic interface is right-to-left; check your change with the
  interface language set to Arabic as well as English.
- Interface language and OCR text language are separate settings — do not
  couple them.

## Tests

- `npm test` and `npm run check` must pass. CI runs both on every push and
  pull request.
- New pure logic in `js/text-utils.js` needs unit tests in
  `tests/text-utils.test.mjs`, including Bangla/Arabic edge cases where
  relevant.
- If your change can affect OCR accuracy (preprocessing, language handling,
  formatting), run `npm run test:ocr` and report the before/after numbers in
  the pull request. Do not update the accuracy tables in the READMEs with
  numbers you did not measure.

## Pull request process

1. Open an issue first for anything larger than a small fix, so the approach
   can be agreed before you spend time on it.
2. Fork the repository and create a topic branch from `main`.
3. Make your change, keeping it focused — one logical change per pull
   request.
4. Run `npm test` and `npm run check`; run `npm run test:ocr` if accuracy
   could be affected.
5. Update the READMEs (all three) and `CHANGELOG.md` if behavior changed.
6. Open the pull request against `main`, describing what changed, why, and
   how you tested it. Screenshots help for UI changes — please use sample
   documents, never private ones.

## Reporting bugs

Use the bug report template and include: your browser and device, the OCR
language selected, the kind of input (photo, screenshot, text PDF, scanned
PDF), what you expected, and what happened. A small sample file that
reproduces the problem is gold — but only share documents you are comfortable
making public.

## License

By contributing, you agree that your contributions will be licensed under
the [MIT License](LICENSE).

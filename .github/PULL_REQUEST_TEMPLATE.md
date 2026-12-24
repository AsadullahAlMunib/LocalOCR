## What this changes

<!-- A short summary of the change and the issue it addresses (if any). -->

## Why

<!-- The problem this solves or the improvement it makes. -->

## How it was tested

- [ ] `npm test` passes
- [ ] `npm run check` passes
- [ ] `npm run test:ocr` run, with before/after numbers below
      (only if OCR accuracy could be affected)
- [ ] Checked in the browser, including the Arabic (RTL) interface
      (only if UI or strings changed)

<!-- Notes on manual testing, accuracy numbers, screenshots with sample
     documents (never private ones), etc. -->

## Checklist

- [ ] Code, comments and identifiers are in English
- [ ] i18n key parity kept across `en` / `bn` / `ar` in `js/i18n.js`
      (if interface strings changed)
- [ ] All three READMEs updated (if user-facing behavior changed)
- [ ] `CHANGELOG.md` entry added under **Unreleased**
      (if user-facing behavior changed)
- [ ] Service-worker cache version bumped in `sw.js`
      (if app-shell files changed)
- [ ] No user content leaves the device; no new network calls with
      document data, analytics, accounts or paid services

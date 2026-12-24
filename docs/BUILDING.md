# Building the LocalOCR apps

LocalOCR ships as a website plus installable apps for Android, Windows,
Linux and macOS. Every version runs the **same web core and the same OCR
engine** (Tesseract.js with the same ben/eng/ara language data, same
preprocessing), so OCR quality is identical everywhere. The installed
apps bundle the engine and language data, so they work fully offline
from the first launch — no first-run download.

| Platform | Wrapper | Output |
| --- | --- | --- |
| Web / PWA | — (repo root) | GitHub Pages site |
| Android | Capacitor (`apps/android/`) | Split APKs: `arm64-v8a`, `armeabi-v7a`, universal |
| Windows | Electron (`apps/desktop/`) | NSIS installer `.exe` (x64) |
| macOS | Electron (`apps/desktop/`) | `.dmg` for Intel (x64) and Apple silicon (arm64) |
| Linux | Electron (`apps/desktop/`) | `.AppImage` and `.deb` (x64) |

Electron was chosen over Tauri for the desktop shell: it is heavier
(installers are roughly 80–100 MB because Chromium is bundled), but it
builds reliably on all three GitHub-hosted runner OSes with no Rust
toolchain, and the rendering engine matches the browser the web core is
tested in. The Android APK is much smaller (roughly 25–35 MB) because it
uses the phone's built-in WebView.

## How the bundling works

`apps/shared/prepare-web.mjs` is the single bridge between the web core
and the wrappers. It:

1. Copies `index.html`, `css/`, `js/`, `icons/` and
   `manifest.webmanifest` into the wrapper's `web/` folder (generated,
   never committed — the repo root stays the only source of truth).
2. Downloads the pinned Tesseract.js, Tesseract core (LSTM builds),
   pdf.js (with cmaps and standard fonts) and the ben/eng/ara
   `*.traineddata.gz` language data into `web/vendor/`
   (about 30 MB total; language data alone is about 13 MB,
   mostly the English model — the same files the website downloads).
3. Rewrites the copied files so every CDN URL points at `vendor/`, sets
   the local `workerPath`/`corePath`/`langPath`, and disables the
   service worker (an installed app is already offline).

If the web core's CDN URLs ever change, the script fails loudly instead
of silently shipping an online-only app.

## Build in GitHub Actions (recommended)

`.github/workflows/apps.yml` builds everything on free GitHub-hosted
runners:

- **Actions tab → "Build apps" → Run workflow** builds all installers
  and stores them as workflow artifacts (downloadable from the run page
  for 90 days).
- **Pushing a version tag** (`v*`) does the same and also attaches the
  installers to a GitHub Release.

No secrets or certificates are needed.

## Build locally

You need Node.js 22+ for both wrappers.

### Desktop (Windows / macOS / Linux)

```bash
cd apps/desktop
npm install
npm start        # run the app in development
npm run dist     # build the installer for your current OS into dist/
```

`npm run dist` builds only for the OS you run it on (a Windows `.exe`
must be built on Windows, a `.dmg` on macOS). Use the Actions workflow
to build all three.

### Android

You need JDK 17 and the Android SDK (Android Studio provides both).

```bash
cd apps/android
npm install
npm run prepare-web
npx cap add android        # generates the android/ project (not committed)
npm run apk                # syncs, applies ABI splits, builds debug APKs
```

The APKs land in
`android/app/build/outputs/apk/debug/`:

- `app-arm64-v8a-debug.apk` — 64-bit, for most modern phones
- `app-armeabi-v7a-debug.apk` — 32-bit, for older phones
- `app-universal-debug.apk` — both, if you are unsure

Which one does a phone need? Almost every Android phone sold since
about 2017 is 64-bit (`arm64-v8a`). Older or very low-end phones may be
32-bit only (`armeabi-v7a`). If unsure, install the universal APK. The
app is a web-core app with almost no native code, so the three APKs are
nearly identical in size; the split exists so each phone gets an APK it
can actually install.

## Signing — honest limits

Everything here is free and unsigned, by design:

- **Android:** the APK is a *debug* build. It installs directly on a
  phone (allow "install unknown apps" for your browser/file manager),
  but it cannot be published to Google Play. For a Play release you
  need your own keystore: create one with Android Studio
  (**Build → Generate Signed App Bundle**), keep the `.jks` file and
  its passwords somewhere safe and private — never commit them — and
  build a release AAB. Losing the keystore means you can never update
  the Play listing again.
- **Windows:** the installer is unsigned, so SmartScreen may show
  "Windows protected your PC" — choose **More info → Run anyway**.
  Removing that warning requires a paid code-signing certificate.
- **macOS:** the app is unsigned and not notarized, so Gatekeeper may
  refuse the first open — right-click the app and choose **Open**, or
  allow it under **System Settings → Privacy & Security**. Removing
  that step requires a paid Apple Developer account.
- **Linux:** the AppImage needs `chmod +x` before first run; the `.deb`
  installs with the usual package tools.

None of this affects OCR quality — signing only affects install-time
warnings.

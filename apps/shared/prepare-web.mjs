// Prepare the bundled web app for the desktop (Electron) and Android
// (Capacitor) wrappers.
//
// Single source of truth: the wrappers ship the exact same web core as
// the GitHub Pages site (index.html + css/ + js/ + icons/). Nothing is
// duplicated in git; this script copies the core into the wrapper's web
// directory and makes it fully offline:
//
//   1. Copies index.html, css/, js/, icons/, manifest.webmanifest.
//   2. Downloads the pinned Tesseract.js / pdf.js libraries (the same
//      versions the website loads from the CDN) via `npm pack`, plus the
//      ben/eng/ara language data, into vendor/.
//   3. Rewrites the copied files so every CDN URL points at vendor/.
//      The OCR engine, language data and preprocessing are therefore
//      identical on web, desktop and Android — same quality everywhere,
//      and the installed apps need no internet at all.
//   4. Stamps js/build-info.js in the copy with the platform and the
//      version being built, which the in-app update check compares
//      against the latest GitHub release. Version comes from the
//      LOCALOCR_VERSION environment variable (CI sets it from the
//      release tag) and falls back to the root package.json version —
//      the single source of truth. Platform comes from
//      LOCALOCR_PLATFORM, else is inferred from the target path.
//
// Usage: node apps/shared/prepare-web.mjs <target-web-dir>
// Example: node apps/shared/prepare-web.mjs apps/desktop/web

import { execFileSync } from 'node:child_process';
import {
  cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync,
  readdirSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const target = resolve(process.argv[2] ?? join(root, 'apps', 'desktop', 'web'));

// Pinned to the exact versions the website uses (see index.html/js/app.js).
const PACKAGES = {
  'tesseract.js': '5.1.1',
  'tesseract.js-core': '5.1.1',
  'pdfjs-dist': '4.2.67',
};
const LANGUAGES = ['ben', 'eng', 'ara'];
const TESSDATA_BASE = 'https://tessdata.projectnaptha.com/4.0.0';

function fail(message) {
  console.error(`prepare-web: ${message}`);
  process.exit(1);
}

function replaceOrFail(text, from, to, label) {
  if (!text.includes(from)) {
    fail(`expected text not found in ${label}: ${from}\n` +
      'The web core changed; update apps/shared/prepare-web.mjs to match.');
  }
  return text.split(from).join(to);
}

// --- 1. Copy the web core -------------------------------------------------
rmSync(target, { recursive: true, force: true });
mkdirSync(target, { recursive: true });
for (const entry of ['index.html', 'css', 'js', 'icons', 'manifest.webmanifest']) {
  const src = join(root, entry);
  if (!existsSync(src)) fail(`missing web core entry: ${entry}`);
  cpSync(src, join(target, entry), { recursive: true });
}

// --- 2. Download pinned libraries and language data -----------------------
const work = mkdtempSync(join(tmpdir(), 'localocr-vendor-'));
const vendor = join(target, 'vendor');
mkdirSync(join(vendor, 'tesseract-core'), { recursive: true });
mkdirSync(join(vendor, 'tessdata'), { recursive: true });

function unpackPackage(name, version) {
  const spec = `${name}@${version}`;
  console.log(`prepare-web: fetching ${spec}`);
  // Windows: npm is a .cmd shim; Node refuses to spawn it without a shell.
  const out = execFileSync(
    process.platform === 'win32' ? 'npm.cmd' : 'npm',
    ['pack', spec, '--pack-destination', work, '--silent'],
    { encoding: 'utf8', shell: process.platform === 'win32' },
  );
  const tarball = join(work, out.trim().split('\n').pop().trim());
  const dir = join(work, name);
  mkdirSync(dir, { recursive: true });
  // tar is available on Linux, macOS and Windows 10+ runners.
  execFileSync('tar', ['-xzf', tarball, '-C', dir], { stdio: 'inherit' });
  return join(dir, 'package');
}

const tesseract = unpackPackage('tesseract.js', PACKAGES['tesseract.js']);
cpSync(join(tesseract, 'dist', 'tesseract.min.js'), join(vendor, 'tesseract.min.js'));
cpSync(join(tesseract, 'dist', 'worker.min.js'), join(vendor, 'worker.min.js'));

const core = unpackPackage('tesseract.js-core', PACKAGES['tesseract.js-core']);
// The app creates the worker with OEM 1 (LSTM only), so only the LSTM
// core builds are needed: SIMD where available, plain as fallback.
for (const file of [
  'tesseract-core-simd-lstm.wasm.js', 'tesseract-core-simd-lstm.wasm',
  'tesseract-core-lstm.wasm.js', 'tesseract-core-lstm.wasm',
]) {
  cpSync(join(core, file), join(vendor, 'tesseract-core', file));
}

const pdfjs = unpackPackage('pdfjs-dist', PACKAGES['pdfjs-dist']);
cpSync(join(pdfjs, 'build', 'pdf.min.mjs'), join(vendor, 'pdf.min.mjs'));
cpSync(join(pdfjs, 'build', 'pdf.worker.min.mjs'), join(vendor, 'pdf.worker.min.mjs'));
cpSync(join(pdfjs, 'cmaps'), join(vendor, 'cmaps'), { recursive: true });
cpSync(join(pdfjs, 'standard_fonts'), join(vendor, 'standard_fonts'), { recursive: true });

for (const lang of LANGUAGES) {
  const url = `${TESSDATA_BASE}/${lang}.traineddata.gz`;
  console.log(`prepare-web: fetching ${url}`);
  const res = await fetch(url);
  if (!res.ok) fail(`download failed (${res.status}): ${url}`);
  writeFileSync(join(vendor, 'tessdata', `${lang}.traineddata.gz`),
    Buffer.from(await res.arrayBuffer()));
}
rmSync(work, { recursive: true, force: true });

// --- 3. Point the copied core at the bundled vendor/ files ----------------
const indexPath = join(target, 'index.html');
let index = readFileSync(indexPath, 'utf8');
index = replaceOrFail(index,
  'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js',
  'vendor/tesseract.min.js', 'index.html');
writeFileSync(indexPath, index);

const appPath = join(target, 'js', 'app.js');
let app = readFileSync(appPath, 'utf8');
app = replaceOrFail(app,
  'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.2.67/build/pdf.min.mjs',
  '../vendor/pdf.min.mjs', 'js/app.js');
app = replaceOrFail(app,
  'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.2.67/build/pdf.worker.min.mjs',
  '../vendor/pdf.worker.min.mjs', 'js/app.js');
app = replaceOrFail(app,
  'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.2.67/cmaps/',
  '../vendor/cmaps/', 'js/app.js');
app = replaceOrFail(app,
  'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.2.67/standard_fonts/',
  '../vendor/standard_fonts/', 'js/app.js');
// Local OCR engine paths. workerPath is resolved against the page, but
// corePath and langPath are resolved inside the worker script, which
// lives in vendor/ — hence no vendor/ prefix on those two.
app = replaceOrFail(app,
  "cacheMethod: 'write',",
  "cacheMethod: 'none', // language data is bundled; nothing to cache\n" +
  "    workerPath: 'vendor/worker.min.js',\n" +
  "    corePath: 'tesseract-core',\n" +
  "    langPath: 'tessdata',",
  'js/app.js');
// The installed app is already offline; a service worker would only risk
// serving a stale shell after an update.
app = replaceOrFail(app,
  "navigator.serviceWorker.register('sw.js')",
  "Promise.reject(new Error('service worker disabled in bundled app'))",
  'js/app.js');
writeFileSync(appPath, app);

// --- 4. Stamp build identity for the in-app update check ------------------
const rootPkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const buildVersion = (process.env.LOCALOCR_VERSION ?? rootPkg.version)
  .replace(/^v/, '');
if (!/^\d+\.\d+\.\d+$/.test(buildVersion)) {
  fail(`invalid build version "${buildVersion}" ` +
    '(expected X.Y.Z, from LOCALOCR_VERSION or root package.json)');
}
const buildPlatform = process.env.LOCALOCR_PLATFORM ??
  (target.includes(`${join('apps', 'android')}`) ? 'android' : 'desktop');
if (!['android', 'desktop'].includes(buildPlatform)) {
  fail(`invalid LOCALOCR_PLATFORM "${buildPlatform}" (android|desktop)`);
}
writeFileSync(join(target, 'js', 'build-info.js'),
  '// Generated by apps/shared/prepare-web.mjs — do not edit.\n' +
  '// Stamped build identity for the in-app update check.\n' +
  `export const BUILD_INFO = { version: '${buildVersion}', ` +
  `platform: '${buildPlatform}' };\n`);
console.log(`prepare-web: stamped ${buildPlatform} build ${buildVersion}`);

function dirSize(dir) {
  let total = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    total += entry.isDirectory() ? dirSize(path) : statSync(path).size;
  }
  return total;
}
console.log(`prepare-web: bundled web app ready in ${target} ` +
  `(${(dirSize(target) / 1024 / 1024).toFixed(1)} MB, fully offline)`);

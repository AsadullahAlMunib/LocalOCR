// Pure helpers for the in-app update check (Android APK + desktop).
//
// The installed apps ask the GitHub Releases API for the latest release
// of this repo, compare its tag with the version stamped into the app
// at build time (see js/build-info.js and apps/shared/prepare-web.mjs),
// and — on Android — offer the APK asset that matches the phone's CPU
// architecture. Everything here is pure and unit-tested; the fetch and
// the banner live in app.js. The website never checks: it is always
// the latest deploy already.

export const RELEASES_API_URL =
  'https://api.github.com/repos/AsadullahAlMunib/LocalOCR/releases/latest';
export const RELEASES_PAGE_URL =
  'https://github.com/AsadullahAlMunib/LocalOCR/releases/latest';

/**
 * Parse a version string like "v1.3.0", "1.3" or "1.3.0-beta.1" into
 * [major, minor, patch] numbers, or null when it is not a version.
 * Any pre-release/build suffix is ignored: releases here are plain
 * vX.Y.Z tags, and the stamped app version is the same shape.
 */
export function parseVersion(value) {
  if (typeof value !== 'string') return null;
  const match = value.trim().match(/^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:[-+].*)?$/);
  if (!match) return null;
  return [Number(match[1]), Number(match[2] ?? 0), Number(match[3] ?? 0)];
}

/** Compare two versions: -1, 0 or 1; null when either is unparseable. */
export function compareVersions(a, b) {
  const va = parseVersion(a);
  const vb = parseVersion(b);
  if (!va || !vb) return null;
  for (let i = 0; i < 3; i++) {
    if (va[i] !== vb[i]) return va[i] < vb[i] ? -1 : 1;
  }
  return 0;
}

/** True only when `latest` is a strictly newer version than `current`. */
export function isUpdateAvailable(current, latest) {
  return compareVersions(latest, current) === 1;
}

/**
 * Guess the phone's ABI from what the WebView exposes. Capacitor's
 * device info would need an extra plugin; the user agent plus
 * navigator.userAgentData usually carry enough: 64-bit Android
 * WebViews report "arm64"/"aarch64", 32-bit ones "armeabi"/"armv7".
 * Returns 'arm64-v8a', 'armeabi-v7a', or null when unsure — the
 * universal APK is the safe fallback then.
 */
export function detectAbi(userAgent = '', platform = '') {
  const hint = `${userAgent} ${platform}`.toLowerCase();
  if (/arm64|aarch64/.test(hint)) return 'arm64-v8a';
  if (/armeabi|armv7|armv8l/.test(hint)) return 'armeabi-v7a';
  return null;
}

/**
 * Pick the APK download URL from a GitHub release's asset list:
 * the asset matching the phone's ABI, else the universal APK, else
 * any APK, else null. Assets are { name, browser_download_url }.
 */
export function pickApkAsset(assets, abi) {
  const apks = (assets ?? []).filter((a) =>
    typeof a?.name === 'string' && a.name.toLowerCase().endsWith('.apk') &&
    typeof a?.browser_download_url === 'string');
  if (!apks.length) return null;
  const byHint = (hint) => apks.find((a) => a.name.includes(hint));
  const chosen = (abi && byHint(abi)) || byHint('universal') || apks[0];
  return chosen.browser_download_url;
}

/**
 * Decide what an update check should do, given the stamped build info
 * and the parsed GitHub "latest release" JSON. Returns one of:
 *   { state: 'update', version, url }  — newer release, download here
 *   { state: 'current' }               — already the latest
 *   { state: 'unknown' }               — cannot tell (bad data)
 * On Android the URL is the matching APK asset; on desktop it is the
 * release page, where the installers for every OS are listed.
 */
export function evaluateRelease(buildInfo, release, abiHint = null) {
  const current = buildInfo?.version;
  if (release?.draft || release?.prerelease) return { state: 'unknown' };
  const latest = release?.tag_name;
  const cmp = compareVersions(latest, current);
  if (cmp === null) return { state: 'unknown' };
  if (cmp <= 0) return { state: 'current' };
  const url = buildInfo?.platform === 'android'
    ? (pickApkAsset(release.assets, abiHint) ?? release.html_url ?? RELEASES_PAGE_URL)
    : (release.html_url ?? RELEASES_PAGE_URL);
  return { state: 'update', version: String(latest).replace(/^v/, ''), url };
}

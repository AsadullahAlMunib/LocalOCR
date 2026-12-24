// Build identity of this copy of the app, used by the update check.
//
// On the website this file ships as-is: platform "web", no version —
// the site is always the latest deploy, so it never checks for
// updates. When the Android/desktop wrappers bundle the web core,
// apps/shared/prepare-web.mjs overwrites this file in the bundled copy
// with the real platform ("android" / "desktop") and the version being
// built (the release tag in CI, else the root package.json version).
// That stamped version is the single source the update check compares
// against the latest GitHub release.

export const BUILD_INFO = { version: '0.0.0', platform: 'web' };

// Stamp the Android versionCode/versionName into the generated
// Capacitor project, so a newer APK installs over an older one
// (Android refuses a lower-or-equal versionCode as an "update").
//
// Values come from the environment, set by .github/workflows/apps.yml:
//   LOCALOCR_VERSION       e.g. 1.3.0 (from the v* release tag, else
//                          the root package.json version)
//   LOCALOCR_VERSION_CODE  a strictly increasing integer (CI derives
//                          it from the version: major*10000 +
//                          minor*100 + patch, plus the run number for
//                          manual builds so they also increase)
//
// Without the env vars this is a no-op with a warning, so local debug
// builds keep working. Safe to run repeatedly.

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const version = process.env.LOCALOCR_VERSION?.replace(/^v/, '');
const versionCode = process.env.LOCALOCR_VERSION_CODE;
if (!version || !versionCode) {
  console.log('patch-version: LOCALOCR_VERSION / LOCALOCR_VERSION_CODE ' +
    'not set; leaving the template version as-is.');
  process.exit(0);
}
if (!/^\d+\.\d+\.\d+$/.test(version) || !/^\d+$/.test(versionCode)) {
  console.error(`patch-version: invalid version "${version}" / ` +
    `versionCode "${versionCode}" (expected X.Y.Z and an integer).`);
  process.exit(1);
}

const gradlePath = join(
  dirname(fileURLToPath(import.meta.url)), 'android', 'app', 'build.gradle',
);
if (!existsSync(gradlePath)) {
  console.error('patch-version: android/app/build.gradle not found. ' +
    'Run `npx cap add android` first.');
  process.exit(1);
}

let gradle = readFileSync(gradlePath, 'utf8');
const before = gradle;
gradle = gradle
  .replace(/versionCode\s+\d+/, `versionCode ${versionCode}`)
  .replace(/versionName\s+"[^"]*"/, `versionName "${version}"`);
if (gradle === before &&
    !gradle.includes(`versionCode ${versionCode}`)) {
  console.error('patch-version: versionCode/versionName not found in ' +
    'build.gradle; the Capacitor template may have changed.');
  process.exit(1);
}
writeFileSync(gradlePath, gradle);
console.log(`patch-version: versionName ${version}, ` +
  `versionCode ${versionCode}`);

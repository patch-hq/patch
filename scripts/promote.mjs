#!/usr/bin/env node
// Checks that a development build can be stable, and adds the website's downloads to it.
//
//   node scripts/promote.mjs manifest <assets-dir> <version>   prints the manifest to sign
//   node scripts/promote.mjs downloads <assets-dir>            adds the fixed-name copies
//
// Run by promote.yml over the release's checked files: before the approval, and once signed.
//
// A stable release carries each download under a name that never changes too
// (`stableAliases`), so the website can link to
// https://github.com/patch-hq/patch/releases/latest/download/<name> and always
// hand out the newest stable build. The versioned files stay: the update
// feeds (latest-mac.yml, latest-linux.yml, android-latest.json) name those.
// The fixed-name copies are not in release.json; a server never mirrors them
// (STABLE_ALIAS_ASSETS in packages/server/src/release-mirror.ts skips them by name).

import { copyFileSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { isMain } from './lib/is-main.mjs';

/**
 * The fixed-name copies a stable release publishes, from the release's own file
 * names. Required ones must each match exactly one file, or the promotion stops:
 * a website link that 404s, or serves the wrong build, is not a release.
 */
export const STABLE_ALIASES = [
  { alias: 'Patch-mac-arm64.zip', from: /^Patch-[\d.]+-arm64-mac\.zip$/, required: true },
  { alias: 'Patch-linux-x86_64.AppImage', from: /^Patch-[\d.]+-x86_64\.AppImage$/, required: true },
  { alias: 'Patch-android.apk', from: /^patch-[\d.]+\.apk$/, required: true },
  // The server installer already has a fixed name; it must be there.
  { alias: 'install.sh', from: /^install\.sh$/, required: true },
  // The .deb is newer than the AppImage; a release built before it has none.
  { alias: 'Patch-linux-amd64.deb', from: /^Patch-[\d.]+-amd64\.deb$/, required: false },
  // The disk image is newer than the zip; a release built before it has none.
  { alias: 'Patch-mac-arm64.dmg', from: /^Patch-[\d.]+-arm64\.dmg$/, required: false },
];

/** `[{ from, to }]` copies to make; `to === from` means the file already has its fixed name. */
export function stableAliases(names) {
  const out = [];
  for (const { alias, from, required } of STABLE_ALIASES) {
    const hits = names.filter((n) => from.test(n));
    if (hits.length > 1)
      throw new Error(`more than one file could be ${alias}: ${hits.join(', ')}`);
    if (hits.length === 0) {
      if (required) throw new Error(`the release has no file for ${alias} (wanted ${from})`);
      continue;
    }
    out.push({ from: hits[0], to: alias });
  }
  return out;
}

/** A dev release carries the last Mac app until its own lands (mac-app.yml); stable must not. */
export function checkMacApp(version, feed) {
  if (feed.release !== version) {
    throw new Error(
      `the Mac app in dev-${version} is the one for ${feed.release}: wait for mac-app.yml to finish`,
    );
  }
}

/** A development build's release.json, called stable; nothing else it says changes. */
export function stableManifest(body) {
  const stable = body.replace(/^ {2}"version": .*\n/m, '$&  "channel": "stable",\n');
  const { channel, ...rest } = JSON.parse(stable);
  if (channel !== 'stable' || !isDeepStrictEqual(rest, JSON.parse(body)))
    throw new Error('release.json is not a development build as sign-release.mjs writes one');
  return stable;
}

if (isMain(import.meta.url)) {
  const [step, dir, version] = process.argv.slice(2);
  const read = (name) => readFileSync(join(dir, name), 'utf8');
  const names = readdirSync(dir);
  const lost = Object.keys(JSON.parse(read('release.json')).files).filter(
    (n) => !names.includes(n),
  );
  if (lost.length > 0) throw new Error(`the release has lost ${lost.join(', ')}`);
  const copies = stableAliases(names);
  if (step === 'manifest') {
    checkMacApp(version, JSON.parse(read('desktop-latest.json')));
    process.stdout.write(stableManifest(read('release.json')));
  } else if (step === 'downloads') {
    for (const { from, to } of copies) {
      if (from !== to) copyFileSync(join(dir, from), join(dir, to));
      console.log(`promote: ${to} ← ${from}`);
    }
  } else throw new Error(`unknown step: ${step}`);
}

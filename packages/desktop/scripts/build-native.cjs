#!/usr/bin/env node
// Build the native helpers into build/native/. macOS only. The packaged app carries each as
// Contents/Resources/bin/<name> (electron-builder.yml extraResources):
//   patch-audio  native/patch-audio: a Core Audio tap (14.4+)
//   patch-check  native/patch-check: the device check's Secure Enclave key (13+)
//
// NO FALLBACK: no Swift toolchain, or a compile error, stops the build here.
//
//   node scripts/build-native.cjs

const { execFileSync } = require('node:child_process');
const { mkdirSync } = require('node:fs');
const path = require('node:path');

const DESKTOP_DIR = path.resolve(__dirname, '..');

const HELPERS = { 'patch-audio': '14.4', 'patch-check': '13.0' };

function buildHelper(
  name,
  { desktopDir = DESKTOP_DIR, outDir = path.join(desktopDir, 'build', 'native') } = {},
) {
  if (process.platform !== 'darwin') {
    throw new Error(`The ${name} helper is macOS only; build it on a Mac.`);
  }
  mkdirSync(outDir, { recursive: true });
  const binary = path.join(outDir, name);
  execFileSync(
    'swiftc',
    [
      '-O',
      '-target',
      `arm64-apple-macos${HELPERS[name]}`,
      path.join(desktopDir, 'native', name, 'main.swift'),
      '-o',
      binary,
    ],
    { stdio: 'inherit' },
  );
  return binary;
}

function buildNative(options) {
  return Object.keys(HELPERS).map((name) => buildHelper(name, options));
}

if (require.main === module) {
  console.log(`[build-native] ${buildNative().join(', ')}`);
}

module.exports = { buildNative, buildHelper };

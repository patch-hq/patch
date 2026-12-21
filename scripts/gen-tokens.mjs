#!/usr/bin/env node
// Writes the three token outputs from tokens.json (scripts/lib/tokens.mjs).
//   node scripts/gen-tokens.mjs          write them
//   node scripts/gen-tokens.mjs --check  fail if any is stale

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generate, readTokens } from './lib/tokens.mjs';
import { isMain } from './lib/is-main.mjs';

const ROOT = join(fileURLToPath(import.meta.url), '..', '..');

export function staleOutputs(root = ROOT) {
  return Object.entries(generate(readTokens(root))).filter(([path, text]) => {
    try {
      return readFileSync(join(root, path), 'utf8') !== text;
    } catch {
      return true;
    }
  });
}

if (isMain(import.meta.url)) {
  if (process.argv.includes('--check')) {
    const stale = staleOutputs();
    if (stale.length) {
      console.error(`stale (run node scripts/gen-tokens.mjs): ${stale.map(([p]) => p).join(', ')}`);
      process.exit(1);
    }
  } else {
    for (const [path, text] of Object.entries(generate(readTokens(ROOT)))) {
      writeFileSync(join(ROOT, path), text);
    }
  }
}

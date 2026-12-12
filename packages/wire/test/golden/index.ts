// Reads the golden prompts: the exact text Patch sent to a model before the catalogue existed.
// A part that moves prompt text asserts its rendered output against `goldenPrompt(key)`.
//
//   import { goldenPrompt } from './golden/index.js';
//   expect(render(entry, slots)).toBe(goldenPrompt('goal.judge.core.full'));

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = dirname(fileURLToPath(import.meta.url));

/** key -> sha256 of the golden text, as recorded when the goldens were captured. */
export function goldenManifest(): Record<string, string> {
  return JSON.parse(readFileSync(join(DIR, 'manifest.json'), 'utf8')) as Record<string, string>;
}

/** Every golden key, sorted. */
export function goldenKeys(): string[] {
  return Object.keys(goldenManifest()).sort();
}

/** The golden text for `key`. Throws for an unknown key, so a typo cannot pass as "no prompt". */
export function goldenPrompt(key: string): string {
  if (!(key in goldenManifest())) throw new Error(`no golden prompt called ${key}`);
  return readFileSync(join(DIR, 'prompts', `${key}.txt`), 'utf8');
}

/** The hash recorded for `key`, for a test that only needs to prove the text did not move. */
export function goldenHash(key: string): string {
  return createHash('sha256').update(goldenPrompt(key)).digest('hex');
}

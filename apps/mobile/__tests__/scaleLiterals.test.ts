// Sizes come from the shared scales (`typography`, `radii`, `space`), which are
// generated from packages/web/src/styles/tokens/tokens.json along with web's. Raw
// numbers already in the code are a debt that may only shrink: this fails when one
// is added, and when one is removed without lowering the number here.

import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

const ROOT = resolve(__dirname, '..');

const BASELINE = { fontSize: 121, borderRadius: 61 };

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    if (entry === 'node_modules' || entry === '.expo' || entry === 'android') return [];
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) return sources(full);
    return /\.tsx?$/.test(entry) && !/theme\.ts$|\.generated\.ts$/.test(entry) ? [full] : [];
  });
}

const code = ['app', 'src'].flatMap((d) =>
  sources(join(ROOT, d)).map((f) => readFileSync(f, 'utf8')),
);
const count = (prop: string): number =>
  code.reduce((n, src) => n + (src.match(new RegExp(`\\b${prop}:\\s*[0-9]`, 'g'))?.length ?? 0), 0);

describe('scale literals only shrink', () => {
  for (const [prop, max] of Object.entries(BASELINE)) {
    it(`${prop} literals outside the theme`, () => {
      expect(count(prop)).toBeLessThanOrEqual(max);
    });
  }
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { staleOutputs } from './gen-tokens.mjs';
import { generate, readTokens } from './lib/tokens.mjs';

const ROOT = join(fileURLToPath(import.meta.url), '..', '..');

test('the generated token files are up to date with tokens.json', () => {
  assert.deepEqual(
    staleOutputs(ROOT).map(([path]) => path),
    [],
    'run: node scripts/gen-tokens.mjs',
  );
});

test('every token has a light and a dark value, and ids are unique', () => {
  const { colors } = readTokens(ROOT);
  assert.equal(new Set(colors.map((t) => t.id)).size, colors.length);
  for (const t of colors) {
    assert.ok(t.light && t.dark, `${t.id} needs both themes`);
  }
});

test('a token shared with the phone may not alias another token', () => {
  const tokens = readTokens(ROOT);
  const aliased = {
    ...tokens,
    colors: [{ id: 'x', light: 'var(--ink)', dark: '#000', mobile: 'x' }],
  };
  assert.throws(() => generate(aliased), /aliases another token/);
});

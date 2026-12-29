import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { BROWSER_SHARDS } from './ci-plan.mjs';
import { LOAD_TARGETS, browserShare, browserSpecs } from './lib/browser-share.mjs';

const E2E = fileURLToPath(new URL('../packages/web/e2e', import.meta.url));
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const shares = (files, n) => Array.from({ length: n }, (_, i) => browserShare(files, i + 1, n));

test('every browser spec is in exactly one share, however many there are', () => {
  const specs = browserSpecs(E2E);
  assert.ok(specs.length > 200);
  for (const n of [1, 2, BROWSER_SHARDS, 7]) {
    assert.deepEqual(shares(specs, n).flat().sort(), specs);
  }
});

test('slow files go to different runners, and the first takes fewer for the load targets', () => {
  const slow = ['bad-link.spec.ts', 'dictation-bad-link.spec.ts', 'sensitive-actions.spec.ts'];
  const files = Array.from({ length: 100 }, (_, i) => `${i}`);
  const [first, ...rest] = shares(files, 4).map((s) => s.length);
  assert.ok(Math.max(...rest) - Math.min(...rest) <= 1);
  assert.ok(first <= Math.min(...rest) - 10);
  const split = shares([...files, ...slow], 4);
  assert.equal(new Set(slow.map((file) => split.findIndex((s) => s.includes(file)))).size, 3);
  assert.throws(() => browserShare(files, 5, 4), /no browser share 5 of 4/);
});

test('the specs are the ones Playwright finds, and the load targets run on their own', () => {
  const config = read('packages/web/playwright.config.ts');
  assert.match(config, /testDir: '\.\/e2e'/);
  assert.deepEqual(config.match(/testMatch: .*/g), ['testMatch: /load-targets\\.spec\\.ts/,']);
  assert.ok(!browserSpecs(E2E).includes(LOAD_TARGETS));
  assert.match(read('scripts/verify.mjs'), /'--project=load-targets'/);
});

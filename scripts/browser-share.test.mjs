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

test('neighbours go to different runners, and the first takes fewer for the load targets', () => {
  const files = Array.from({ length: 100 }, (_, i) => `${i}`);
  const split = shares(files, 4);
  assert.deepEqual(
    split.map((s) => s.length),
    [16, 28, 28, 28],
  );
  const runner = (file) => split.findIndex((s) => s.includes(file));
  for (let i = 1; i < files.length; i++) assert.notEqual(runner(files[i]), runner(files[i - 1]));
  assert.throws(() => browserShare(files, 5, 4), /no browser share 5 of 4/);
});

test('the specs are the ones Playwright finds, and the load targets run on their own', () => {
  const config = read('packages/web/playwright.config.ts');
  assert.match(config, /testDir: '\.\/e2e'/);
  assert.deepEqual(config.match(/testMatch: .*/g), ['testMatch: /load-targets\\.spec\\.ts/,']);
  assert.ok(!browserSpecs(E2E).includes(LOAD_TARGETS));
  assert.match(read('scripts/verify.mjs'), /'--project=load-targets'/);
});

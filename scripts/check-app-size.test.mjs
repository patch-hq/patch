import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BUDGET_MB, checkSize } from './check-app-size.mjs';

function app() {
  const dir = mkdtempSync(join(tmpdir(), 'patch-size-'));
  mkdirSync(join(dir, 'Resources', 'host'), { recursive: true });
  writeFileSync(join(dir, 'Resources', 'host', 'big.bin'), Buffer.alloc(3 * 1024 * 1024));
  writeFileSync(join(dir, 'small'), 'x');
  return dir;
}

test('passes under budget', () => {
  const r = checkSize(app(), 5);
  assert.equal(r.ok, true);
});

test('fails over budget and names the largest item', () => {
  const r = checkSize(app(), 2);
  assert.equal(r.ok, false);
  assert.match(r.report, /Resources\/host\/big\.bin/);
});

test('lists the largest items even when under budget', () => {
  const r = checkSize(app(), 50);
  assert.equal(r.ok, true);
  assert.match(r.report, /Resources\/host\/big\.bin/);
});

test('each app is checked against its own budget, which is written in one place', () => {
  const root = new URL('../', import.meta.url);
  const used = ['.github/workflows/mac-app.yml', 'scripts/build-linux-app.sh'].map((file) => {
    const text = readFileSync(new URL(file, root), 'utf8');
    return /check-app-size\.mjs \S+ (\S+)/.exec(text)[1];
  });
  assert.deepEqual(used, ['mac', 'linux']);
  for (const platform of used) assert.ok(BUDGET_MB[platform] > 0);
});

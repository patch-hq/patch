import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { RIPGREP, TARGETS, assertNodePinMatchesNvmrc } from './fetch-vendor.mjs';
import { NODE_PIN, NODE_SHA256 } from './lib/shipped-node.mjs';

test('every target has a Node checksum of our own, and none is read from nodejs.org', () => {
  assert.deepEqual(Object.keys(NODE_SHA256).sort(), Object.keys(TARGETS).sort());
  for (const sum of Object.values(NODE_SHA256)) assert.match(sum, /^[0-9a-f]{64}$/);
  const source = readFileSync(new URL('./fetch-vendor.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /SHASUMS/);
});

test('the pinned Node must stay on the major line .nvmrc names', () => {
  assert.doesNotThrow(() => assertNodePinMatchesNvmrc(NODE_PIN, '22\n'));
  assert.doesNotThrow(() => assertNodePinMatchesNvmrc('22.4.0', 'v22'));
  assert.throws(() => assertNodePinMatchesNvmrc(NODE_PIN, '24\n'), /\.nvmrc/);
});

test('ripgrep is pinned to the @vscode/ripgrep the host depends on, with a checksum for every target', () => {
  const host = JSON.parse(
    readFileSync(new URL('../packages/host/package.json', import.meta.url), 'utf8'),
  );
  assert.equal(
    host.dependencies['@vscode/ripgrep'].replace(/^\^/, '').split('.')[0],
    RIPGREP.version.split('.')[0],
  );
  assert.deepEqual(Object.keys(RIPGREP.integrity).sort(), Object.keys(TARGETS).sort());
  for (const sum of Object.values(RIPGREP.integrity))
    assert.match(sum, /^sha512-[A-Za-z0-9+/]+=*$/);
});

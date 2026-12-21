// The will-attach-webview guard (spec/14 § Links and web tabs): a web tab can never carry a
// preload or Node, only loads http(s), and always lands in the shared session.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { guardWebview, type WebviewParams, type WebviewPreferences } from './webview-policy';

const PARTITION = 'persist:test-profile';

test('strips preloads and Node, and forces the shared session', () => {
  const prefs: WebviewPreferences = {
    preload: '/evil.js',
    preloadURL: 'file:///evil.js',
    nodeIntegration: true,
    contextIsolation: false,
  };
  const params: WebviewParams = { src: 'https://example.com/', partition: 'persist:other' };
  assert.equal(guardWebview(prefs, params, PARTITION), true);
  assert.deepEqual(prefs, { nodeIntegration: false, contextIsolation: true });
  assert.equal(params['partition'], PARTITION);
});

test('a webview with no partition of its own gets the shared one', () => {
  const params: WebviewParams = { src: 'http://example.com/' };
  assert.equal(guardWebview({}, params, PARTITION), true);
  assert.equal(params['partition'], PARTITION);
});

test('only http(s) may attach', () => {
  for (const src of ['file:///etc/passwd', 'javascript:alert(1)', 'about:blank', 'nonsense', '']) {
    assert.equal(guardWebview({}, { src }, PARTITION), false, src);
  }
});

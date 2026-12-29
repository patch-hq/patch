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
    sandbox: false,
    webSecurity: false,
    allowRunningInsecureContent: true,
  };
  const params: WebviewParams = { src: 'https://example.com/', partition: 'persist:other' };
  assert.equal(guardWebview(prefs, params, PARTITION), true);
  assert.deepEqual(prefs, {
    nodeIntegration: false,
    contextIsolation: true,
    sandbox: true,
    webSecurity: true,
    allowRunningInsecureContent: false,
    partition: PARTITION,
  });
});

test('an element that asks for preferences of its own does not attach', () => {
  const src = 'https://example.com/';
  assert.equal(
    guardWebview({}, { src, webpreferences: 'enableBlinkFeatures=X' }, PARTITION),
    false,
  );
  assert.equal(guardWebview({}, { src, webpreferences: '' }, PARTITION), true);
});

test('only http(s) may attach', () => {
  for (const src of ['file:///etc/passwd', 'javascript:alert(1)', 'about:blank', 'nonsense', '']) {
    assert.equal(guardWebview({}, { src }, PARTITION), false, src);
  }
});

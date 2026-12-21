// Unit tests for the link policy — spec/14 § "Links and web tabs".
//
// The renderer routes every external link; this is the shell's safety net. The Patch window
// may only navigate within its own origin, and a new-window request goes to the real browser.
// Neither may follow a non-http(s) scheme.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { routeLink, routeWindowOpen } from './link-policy';

const APP = 'http://localhost:3000';

test('a same-origin URL is an ordinary in-app SPA navigation', () => {
  assert.deepEqual(routeLink('http://localhost:3000/app/chats/abc', APP), { kind: 'spa' });
});

test('anything outside the app origin is blocked, whatever its scheme', () => {
  for (const url of [
    'https://example.com/thing',
    'http://localhost:4000/app',
    'file:///etc/passwd',
    'javascript:alert(1)',
    'mailto:a@b.com',
    'about:blank',
    'not a url',
    '',
  ]) {
    assert.deepEqual(routeLink(url, APP), { kind: 'block' }, url);
  }
});

test('a target=_blank / modified click on ANY http(s) URL opens the real browser', () => {
  // A served attachment is same-origin and still leaves this way.
  assert.deepEqual(routeWindowOpen('http://localhost:3000/files/x.pdf'), {
    kind: 'external',
    url: 'http://localhost:3000/files/x.pdf',
  });
  assert.deepEqual(routeWindowOpen('https://example.com/x'), {
    kind: 'external',
    url: 'https://example.com/x',
  });
});

test('routeWindowOpen blocks non-http(s) and unparseable URLs', () => {
  assert.deepEqual(routeWindowOpen('file:///etc/passwd'), { kind: 'block' });
  assert.deepEqual(routeWindowOpen('javascript:alert(1)'), { kind: 'block' });
  assert.deepEqual(routeWindowOpen('nonsense'), { kind: 'block' });
});

test('on the fixed app origin a link inside it is the SPA, one outside it is not', () => {
  const APP_PATCH = 'patch://app/app/';
  assert.deepEqual(routeLink('patch://app/app/chats/x', APP_PATCH), { kind: 'spa' });
  assert.deepEqual(routeLink('patch://other/app/', APP_PATCH), { kind: 'block' });
  assert.deepEqual(routeLink('https://example.com/', APP_PATCH), { kind: 'block' });
});

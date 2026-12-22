// The post-install open check (packages/server/release/open-check.mjs): which
// entrances it loads, and — in a real headless browser — that it tells a page
// that mounts from one that stays blank.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  entrances,
  checkEntrances,
  CREDENTIAL_KEY,
} from '../packages/server/release/open-check.mjs';

test('entrances: the public URL first, then the extras, deduplicated', () => {
  assert.deepEqual(
    entrances({
      PATCH_PUBLIC_URL: 'https://a.example/',
      PATCH_OPEN_CHECK_URLS: 'http://100.1.1.1:8443, https://a.example',
    }),
    ['https://a.example', 'http://100.1.1.1:8443'],
  );
  assert.deepEqual(entrances({}), []);
  assert.throws(() => entrances({ PATCH_OPEN_CHECK_URLS: 'tailnet-host' }), /not an http\(s\) URL/);
});

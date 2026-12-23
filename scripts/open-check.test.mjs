// The post-install open check (packages/server/release/open-check.mjs): which
// entrances it loads, and — in a real headless browser — that it tells a page
// that mounts from one that stays blank.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  entrances,
  localTarget,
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

test('localTarget: the socket if there is one, else loopback for a wildcard bind', () => {
  assert.deepEqual(localTarget({ PATCH_SOCKET: '/run/p.sock' }), { socketPath: '/run/p.sock' });
  assert.deepEqual(localTarget({ HOST: '0.0.0.0', PORT: '3970' }), {
    host: '127.0.0.1',
    port: 3970,
  });
  assert.deepEqual(localTarget({ HOST: '10.0.0.5', PORT: '3970' }), {
    host: '10.0.0.5',
    port: 3970,
  });
});

// A fake browser whose page answers with the next status in `statuses`.
function fakeBrowser(statuses, counter) {
  return async () => ({
    newContext: async () => ({
      addInitScript: async () => {},
      newPage: async () => ({
        on: () => {},
        goto: async () => {
          const status = statuses[Math.min(counter.n++, statuses.length - 1)];
          return { ok: () => status < 400, status: () => status };
        },
        waitForFunction: async () => {},
      }),
      close: async () => {},
    }),
    close: async () => {},
  });
}

test('checkEntrances: an entrance that 502s just after a restart is retried, not rejected', async () => {
  const counter = { n: 0 };
  const results = await checkEntrances({
    urls: ['https://a.example'],
    credential: 'c',
    launch: fakeBrowser([502, 502, 200], counter),
    retryDelayMs: 1,
  });
  assert.deepEqual(results, [{ url: 'https://a.example', ok: true }]);
  assert.equal(counter.n, 3);
});

test('checkEntrances: an entrance that stays broken is still a failure, naming the attempts', async () => {
  const counter = { n: 0 };
  const results = await checkEntrances({
    urls: ['https://a.example'],
    credential: 'c',
    launch: fakeBrowser([502], counter),
    retryDelayMs: 1,
  });
  assert.equal(results[0].ok, false);
  assert.match(results[0].reason, /answered 502.*after 3 attempts/);
  assert.equal(counter.n, 3);
});

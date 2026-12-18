// The post-install open check (packages/server/release/open-check.mjs): which
// entrances it loads, and — in a real headless browser — that it tells a page
// that mounts from one that stays blank.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  entrances,
  localTarget,
  checkEntrances,
  waitUntilServing,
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

const migrating = (chatsDone, tick, phase = 'importing') => ({
  ok: true,
  migrating: { phase, chatsDone, chatsTotal: 10, tick },
});

test('waitUntilServing: keeps waiting while progress advances, returns once serving', async () => {
  const answers = [migrating(1, 1), migrating(2, 2), migrating(2, 3, 'verifying'), { ok: true }];
  let t = 0;
  let asked = 0;
  await waitUntilServing(
    {},
    {
      health: async () => answers[asked++],
      now: () => t,
      sleep: async (ms) => {
        // Far longer than the stall bound in total, but each step advances.
        t += ms * 400;
      },
      stallMs: 100_000,
      log: () => {},
    },
  );
  assert.equal(asked, 4);
});

test('waitUntilServing: fails only when progress stands still for the bound', async () => {
  let t = 0;
  await assert.rejects(
    waitUntilServing(
      {},
      {
        health: async () => migrating(5, 9),
        now: () => t,
        sleep: async (ms) => {
          t += ms;
        },
        stallMs: 30_000,
        log: () => {},
      },
    ),
    /no progress for 30s/,
  );
  assert.ok(t >= 30_000 && t < 40_000);
});

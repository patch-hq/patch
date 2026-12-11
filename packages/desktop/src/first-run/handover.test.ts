import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateServerIdentity, toBase64Url, channelFor } from '@patch/relay';
import type { SavedConnection } from './connection.js';
import { handedOver, repointAfterHandover, watchHandover } from './handover.js';

const marker = (state: string, role = 'source') => JSON.stringify({ role, state, moveId: 'm' });
const dataDir = () => mkdtempSync(join(tmpdir(), 'patch-handover-'));
const local: SavedConnection = {
  credential: 'cred',
  connection: { mode: 'local', port: 4000 },
} as SavedConnection;

test('only a source marker that says handed-over counts', () => {
  const d = dataDir();
  assert.equal(handedOver(d), false);
  writeFileSync(join(d, 'server-move.json'), marker('frozen'));
  assert.equal(handedOver(d), false);
  writeFileSync(join(d, 'server-move.json'), marker('arrived', 'target'));
  assert.equal(handedOver(d), false);
  writeFileSync(join(d, 'server-move.json'), marker('handed-over'));
  assert.equal(handedOver(d), true);
});

test('after a hand-over the agent is turned off and the connection becomes a relay one with the same credential', async () => {
  const d = dataDir();
  const id = generateServerIdentity();
  writeFileSync(join(d, 'relay.key'), toBase64Url(id.secretKey));
  writeFileSync(join(d, 'server-move.json'), marker('handed-over'));
  const calls: string[] = [];
  let saved: SavedConnection | undefined;
  const moved = await repointAfterHandover(local, {
    dataDir: d,
    relayUrl: 'wss://relay.example',
    freePort: async () => 5555,
    turnOff: async () => void calls.push('off'),
    save: (s) => (saved = s),
  });
  assert.deepEqual(calls, ['off']);
  assert.equal(moved?.credential, 'cred');
  assert.deepEqual(moved?.connection, {
    mode: 'relay',
    relay: {
      url: 'wss://relay.example',
      channel: channelFor(id.publicKey),
      serverKey: toBase64Url(id.publicKey),
    },
    port: 5555,
  });
  assert.equal(saved, moved);
});

test('a Mac whose server has not handed over is left alone', async () => {
  const d = dataDir();
  const moved = await repointAfterHandover(local, {
    dataDir: d,
    relayUrl: 'wss://relay.example',
    freePort: async () => 1,
    turnOff: async () => assert.fail('must not turn the agent off'),
    save: () => assert.fail('must not save'),
  });
  assert.equal(moved, null);
});

test('watching fires once when the marker appears, and at once if it is already there', async () => {
  const d = dataDir();
  let n = 0;
  const arrived = new Promise<void>((resolve) =>
    watchHandover(d, () => {
      n += 1;
      resolve();
    }),
  );
  writeFileSync(join(d, 'server-move.json'), marker('frozen'));
  writeFileSync(join(d, 'server-move.json'), marker('handed-over'));
  await arrived;
  assert.equal(n, 1);
  mkdirSync(join(d, 'x'));
  let again = 0;
  watchHandover(d, () => (again += 1));
  assert.equal(again, 1);
});

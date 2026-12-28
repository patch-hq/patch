// An update of the host an agent asked for and a person approved: the restart it brings neither loses it
// nor asks again.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import type * as Auth from '@patch/auth';
import { TEST_KEY, releaseFiles } from '../../../host/test/update/helpers.js';
import { until } from './harness.js';
import { startWhole, type Whole } from './whole-host.js';

const running = vi.hoisted(() => ({ version: '99.0.1' }));
vi.mock('../../../host/src/version.js', () => ({
  get VERSION() {
    return running.version;
  },
  GIT_SHA: 'e2e',
  BUILT_AT: new Date(0).toISOString(),
  BUILD_TARGET: 'linux-x64',
}));
// A host trusts one signer, the project. Here that is the one this test signs with.
vi.mock('@patch/auth', async (importOriginal) => {
  const actual = await importOriginal<typeof Auth>();
  return {
    ...actual,
    verifyRelease: (manifest: Buffer, signature: string) =>
      actual.verifyRelease(manifest, signature, TEST_KEY.publicKey),
  };
});

const NEXT = '99.0.2';
let w: Whole;
let scratch: string;
beforeAll(async () => {
  scratch = mkdtempSync(join(tmpdir(), 'pw-release-'));
  w = await startWhole();
  // An installed host keeps the version it runs, to go back to.
  mkdirSync(join(w.home, 'versions', running.version), { recursive: true });
  await w.app.settings({ autoUpdateHosts: false });
  for (const [name, bytes] of Object.entries(releaseFiles(scratch, NEXT))) {
    writeFileSync(join(w.downloads, name), bytes);
  }
}, 60_000);
afterAll(async () => {
  await w.close();
  rmSync(scratch, { recursive: true, force: true });
});

it('is approved once, installed, and reported to the chat by the host it brings', async () => {
  const agent = await w.app.chat('Agent');
  const update = () => w.call(agent, '/update').answer;
  const told = () =>
    w.app.seen.filter(
      (e) =>
        e.type === 'chat.message' &&
        e.chatId === agent &&
        e.role === 'user' &&
        JSON.stringify(e).includes('update of Patch you asked for'),
    ).length;

  const asked = update();
  const card = await w.app.answers('approve');
  expect(card.request.sensitive).toMatchObject({ actionId: 'computer.update', area: 'computers' });
  expect(await asked).toMatchObject({ status: 200, body: { ok: true } });
  expect(told()).toBe(0);

  running.version = NEXT;
  await w.restartHost();
  await until(() => told() === 1, 10_000, 'the chat is told it is done');

  // Another restart has nothing left to say, and another update is another question.
  await w.restartHost();
  const again = update();
  await w.app.answers('deny');
  expect((await again).body['error']).toBe('approval_denied');
  expect(told()).toBe(1);
}, 60_000);

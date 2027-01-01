// An answer that comes after the asking process's credential has run out (a request can wait overnight) must not
// let its turn carry on into a 401: the call is taken as gone, the process ended, and the host runs the request.
// Runs the real session over a scripted `claude`.

import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import pino from 'pino';
import { LateRuns } from '../src/permission/late.js';
import type { WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { createMetaStore } from '../src/meta.js';
import { resetDurableTurnsForTest } from '../src/durableTurn.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';
import { fakeClaudeSessions } from './support/sessionBackend.js';

const here = dirname(fileURLToPath(import.meta.url));
const tsx = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;
const silent = pino({ level: 'silent' });
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function until(pred: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 400; i++) {
    if (pred()) return;
    await sleep(25);
  }
  throw new Error(`timed out waiting for ${what}`);
}

afterEach(() => resetDurableTurnsForTest());

const clock = { now: Date.now(), expires: 0 };

function make() {
  const home = mkdtempSync(join('/tmp', 'sd-'));
  const folder = realpathSync(mkdtempSync(join('/tmp', 'sdf-')));
  const events: WireEvent[] = [];
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore: createMetaStore(home),
    sdkBackend: fakeClaudeSessions(),
    ...withAvailability(
      fakeAccountService({
        resolveCredential: async () => ({ ok: true, accessToken: 'tok', expiresAt: clock.expires }),
      }),
    ),
    durableTurns: {
      turnsDir: join(home, 'turns'),
      secret: Buffer.from('a test secret'),
      runner: {
        command: process.execPath,
        args: ['--import', tsx, resolve(here, '../src/bin/turn-runner.ts')],
      },
    },
    emit: (e: WireEvent) => void events.push(e),
    logger: silent,
    now: () => clock.now,
    generateChatId: () => 'chat-1',
  });
  return { daemon, folder, events };
}

describe('an answer after the credential has lapsed', () => {
  const card = { title: 'Do it', summary: 's' } as never;
  const run = { method: 'POST', path: '/x', body: {}, restricted: false };

  async function asked(expiresIn: number) {
    clock.now = Date.now();
    clock.expires = clock.now + expiresIn;
    const { daemon, folder } = make();
    const told: string[] = [];
    const ran: string[] = [];
    daemon.permissions.setLate(
      new LateRuns({
        inject: async () => {
          ran.push('run');
          return { status: 200, body: 'ok' };
        },
        record: (_c, localId) => void told.push(localId),
        render: (id) => id,
        restrictedNow: () => false,
        cancel: () => undefined,
      }),
    );
    const chatId = await daemon.spawner.spawn({ folder });
    void daemon.intake.sendInput({ chatId, message: 'hello', localId: 'D1', fromUser: true });
    await until(() => daemon.chatState.get(chatId)?.activity === 'running', 'the turn to start');
    const left = new AbortController();
    const call = daemon.permissions.ask(chatId, 'ap-1', { card, run }, left.signal);
    return { daemon, chatId, told, ran, call };
  }

  it('ends the process and runs the request at once, its call gone', async () => {
    const { daemon, chatId, told, ran, call } = await asked(60_000);
    // Overnight: the credential ran out while the request waited.
    clock.now += 3_600_000;
    daemon.permissions.respond({ requestId: 'ap-1', decision: 'approve', fromApp: true });
    await until(() => told.length > 0, 'the host to run it');
    expect(ran).toEqual(['run']);
    expect(told).toEqual(['permission:ap-1']);
    expect(daemon.permissions.hasPending(chatId)).toBe(false);
    // The process that would have met the 401 is gone, and its turn with it.
    await until(() => daemon.chatState.get(chatId)?.activity === 'idle', 'the turn to end');
    void call;
    await daemon.sessionTurns.close(chatId, 'archive');
  }, 30_000);

  it('hands the answer to the waiting call while the credential holds', async () => {
    const { daemon, chatId, told, ran, call } = await asked(3_600_000);
    daemon.permissions.respond({ requestId: 'ap-1', decision: 'approve', fromApp: true });
    expect(await call).toMatchObject({ approve: true });
    expect(ran).toEqual([]);
    expect(told).toEqual([]);
    await daemon.sessionTurns.close(chatId, 'archive');
  }, 30_000);
});

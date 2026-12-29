// A chat nobody talks in (a job's, a patch_agent child's) closes its agent process as soon as it
// settles; a chat a person talks in keeps it for the idle period. Runs the real session over a scripted `claude`.

import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import pino from 'pino';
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

function make() {
  const home = mkdtempSync(join('/tmp', 'sc-'));
  const folder = realpathSync(mkdtempSync(join('/tmp', 'scf-')));
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore: createMetaStore(home),
    sdkBackend: fakeClaudeSessions(),
    ...withAvailability(fakeAccountService()),
    durableTurns: {
      turnsDir: join(home, 'turns'),
      secret: Buffer.from('a test secret'),
      runner: {
        command: process.execPath,
        args: ['--import', tsx, resolve(here, '../src/bin/turn-runner.ts')],
      },
    },
    emit: (_e: WireEvent) => undefined,
    logger: silent,
    now: () => Date.now(),
    generateChatId: () => 'chat-1',
  });
  writeFileSync(join(folder, 'release-first'), '');
  writeFileSync(join(folder, 'release-An'), '');
  return { daemon, folder };
}

type D = ReturnType<typeof make>['daemon'];

async function settled(daemon: D, chatId: string): Promise<void> {
  await until(() => daemon.chatState.get(chatId)?.activity === 'idle', 'the chat to settle');
  await sleep(300);
}

describe('an agent process once its chat settles', () => {
  it('closes at once for a job chat', async () => {
    const { daemon, folder } = make();
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.intake.sendInput({
      chatId,
      message: 'first job run',
      localId: 'J1',
      jobTrigger: true,
      source: { kind: 'job' },
    } as never);
    await settled(daemon, chatId);
    expect(daemon.sessionTurns.isOpen(chatId)).toBe(false);
  }, 30_000);

  it('closes at once for an agent child', async () => {
    const { daemon, folder } = make();
    const chatId = await daemon.spawner.spawn({
      folder,
      subagent: { parentChatId: 'parent', label: 'child' },
    } as never);
    await daemon.intake.sendInput({
      chatId,
      message: 'first do it',
      localId: 'A1',
      origin: 'machine',
    });
    await settled(daemon, chatId);
    expect(daemon.sessionTurns.isOpen(chatId)).toBe(false);
  }, 30_000);

  it('stays warm for a chat a person talks in', async () => {
    const { daemon, folder } = make();
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.intake.sendInput({
      chatId,
      message: 'first hello',
      localId: 'P1',
      fromUser: true,
    });
    await settled(daemon, chatId);
    expect(daemon.sessionTurns.isOpen(chatId)).toBe(true);
    await daemon.sessionTurns.close(chatId, 'archive');
  }, 30_000);

  it('stays warm once a person messages a machine chat', async () => {
    const { daemon, folder } = make();
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.intake.sendInput({
      chatId,
      message: 'first job run',
      localId: 'M1',
      origin: 'machine',
    });
    await settled(daemon, chatId);
    expect(daemon.sessionTurns.isOpen(chatId)).toBe(false);
    await sleep(5);
    await daemon.intake.sendInput({ chatId, message: 'first hi', localId: 'M2', fromUser: true });
    await settled(daemon, chatId);
    expect(daemon.sessionTurns.isOpen(chatId)).toBe(true);
    await daemon.sessionTurns.close(chatId, 'archive');
  }, 30_000);
});

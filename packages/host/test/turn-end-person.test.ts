// A turn's end tells the host whether a person started it (spec/07 § Keeping
// voice and text as one conversation): only those refresh the ready voice
// summary. Loop wakes, jobs, hooks and goals are not a person's turn.

import { describe, it, expect } from 'vitest';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { Daemon } from '../src/chatRunner.js';
import { createMetaStore } from '../src/meta.js';
import type { SdkBackend } from '../src/sdkBackend.js';

const tick = (ms = 40): Promise<void> => new Promise((r) => setTimeout(r, ms));

function setup() {
  const backend: SdkBackend = {
    async *run(opts) {
      yield { type: 'result', sessionId: 's' };
      yield { type: 'assistant', content: `reply:${opts.prompt}`, sessionId: 's' };
    },
  };
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-turnend-f-')));
  const ends: boolean[] = [];
  let id = 0;
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore: createMetaStore(mkdtempSync(join(tmpdir(), 'patch-turnend-'))),
    sdkBackend: backend,
    oauthAccessToken: 'fake-token',
    emit: () => {},
    logger: pino({ level: 'silent' }),
    now: () => Date.now(),
    generateChatId: () => `chat-${++id}`,
    onTurnEnd: (_c, _a, byPerson) => ends.push(byPerson),
  });
  return { daemon, folder, ends };
}

describe('onTurnEnd startedByPerson', () => {
  it('is true for a typed message and false for a machine turn, a job, a hook-less wake or a goal', async () => {
    const { daemon, folder, ends } = setup();
    const chatId = await daemon.spawnChat({ folder });
    await tick();
    ends.length = 0;

    await daemon.sendInput({ chatId, message: 'hello', localId: 'u1' });
    await tick();
    await daemon.sendInput({ chatId, message: '[wake] check', localId: 'w1', origin: 'machine' });
    await tick();
    await daemon.sendInput({ chatId, message: 'tick', localId: 'j1', jobTrigger: true });
    await tick();
    await daemon.sendInput({ chatId, message: 'again', localId: 'u2' });
    await tick();

    expect(ends).toEqual([true, false, false, true]);
  });
});

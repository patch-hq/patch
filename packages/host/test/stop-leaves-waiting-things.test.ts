// spec/04 § Stopping — a stop ends this chat's turn and the calls in flight in
// it, and nothing else. Whatever the chat or another chat is merely waiting on
// keeps waiting, each with its own stop.

import { describe, it, expect } from 'vitest';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { Daemon } from '../src/chatRunner.js';
import { createMetaStore } from '../src/meta.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';
import { withSessions } from './support/sessions.js';

const settle = (ms = 100) => new Promise((r) => setTimeout(r, ms));

function setup() {
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore: createMetaStore(mkdtempSync(join(tmpdir(), 'patch-stopwait-'))),
    sdkBackend: withSessions({
      run: async function* (opts) {
        await new Promise<void>((resolve) => {
          if (opts.abortController.signal.aborted) resolve();
          opts.abortController.signal.addEventListener('abort', () => resolve(), { once: true });
        });
      },
    }),
    ...withAvailability(fakeAccountService()),
    emit: () => {},
    logger: pino({ level: 'silent' }),
    now: () => 1_700_000_000_000,
    generateChatId: (() => {
      let n = 0;
      return () => `chat-${++n}`;
    })(),
  });
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-stopwait-f-')));
  return { daemon, folder };
}

describe('a user Stop', () => {
  it('leaves the chat\u2019s pending wake and running watch, and another chat\u2019s turn, alone', async () => {
    const { daemon, folder } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    const other = await daemon.spawner.spawn({ folder });
    daemon.wakes.schedule(chatId, { in: '1h', message: 'check again' });
    await daemon.watches
      .prepare(chatId, { command: 'sleep 30', description: 'slow', timeoutSec: 600 })
      .run();
    const turn = daemon.intake.sendInput({ chatId, message: 'work', localId: 'A' });
    const otherTurn = daemon.intake.sendInput({ chatId: other, message: 'work', localId: 'B' });
    await settle();

    await daemon.stopChat(chatId, 'user');
    await turn;

    expect(daemon.wake.peek(chatId)).not.toBeNull();
    expect(daemon.watches.list(chatId).filter((w) => w.status === 'running')).toHaveLength(1);
    expect(daemon.chatState.get(other)?.activity).toBe('running');

    await daemon.stopChat(other, 'user');
    await otherTurn;
    daemon.shutdown();
  });
});

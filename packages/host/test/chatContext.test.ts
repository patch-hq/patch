// Every chat module is handed the Daemon as its context and reads its siblings only when called.
// A module that reads one while it is being constructed finds it not yet built and throws, so the
// Daemon failing to build is how that mistake shows.

import { describe, expect, it } from 'vitest';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { Daemon } from '../src/chatRunner.js';
import { createMetaStore } from '../src/meta.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';
import { withSessions } from './support/sessions.js';

describe('the Daemon as the chat modules’ context', () => {
  it('builds with every module in place and runs a chat through them', async () => {
    const daemon = new Daemon({
      hostId: 'd1',
      metaStore: createMetaStore(mkdtempSync(join(tmpdir(), 'patch-ctx-h-'))),
      sdkBackend: withSessions({
        run: async function* () {
          yield { type: 'result', sessionId: 's', content: '', raw: {} };
        },
      }),
      ...withAvailability(
        fakeAccountService({
          resolveCredential: async () => ({
            ok: true as const,
            accessToken: 'tok',
            accountId: 'a1',
          }),
        }),
      ),
      emit: () => undefined,
      logger: pino({ level: 'silent' }),
    });
    const chatId = await daemon.spawner.spawn({
      folder: realpathSync(mkdtempSync(join(tmpdir(), 'patch-ctx-f-'))),
    });
    await daemon.intake.sendInput({ chatId, message: 'hi', localId: 'l1' });
    expect(daemon.chatState.require(chatId).activity).toBe('idle');
    daemon.shutdown();
  });
});

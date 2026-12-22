import { describe, it, expect } from 'vitest';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { createMetaStore } from '../src/meta.js';
import { createMockSdkBackend } from '../src/providers/claude/mock.js';
import { type SdkBackend } from '../src/sdkBackend.js';
import { asServerSees } from './serverView.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';
import { withSessions } from './support/sessions.js';

describe('a finished reply settles the chat', () => {
  it('goes idle when the result lands, without waiting for the SDK stream to close', async () => {
    const home = mkdtempSync(join(tmpdir(), 'patch-settle-'));
    const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-settle-folder-')));
    const events: WireEvent[] = [];
    const sdk: SdkBackend = {
      ...createMockSdkBackend(),
      // The result lands, then the stream stays open (a lingering SDK process).
      async *run(opts) {
        yield { type: 'assistant', content: 'done', sessionId: 's1' };
        yield { type: 'result', sessionId: 's1' };
        await new Promise<void>((resolve) =>
          opts.abortController.signal.addEventListener('abort', () => resolve()),
        );
      },
    };
    let id = 0;
    const daemon = new Daemon({
      hostId: 'd1',
      metaStore: createMetaStore(home),
      sdkBackend: withSessions(sdk),
      ...withAvailability(fakeAccountService()),
      emit: (e) => events.push(e),
      logger: pino({ level: 'silent' }),
      now: () => 1_700_000_000_000,
      generateChatId: () => `chat-${++id}`,
      discoverClaudeMcpServers: () => [],
    });
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.intake.sendInput({ chatId, message: 'hi', localId: 'L1' });
    const idle = () =>
      asServerSees(events).some(
        (e) =>
          e.type === 'chat.state' &&
          (e as { chatId: string }).chatId === chatId &&
          (e as { activity?: string }).activity === 'idle',
      );
    const start = Date.now();
    while (!idle() && Date.now() - start < 2000) await new Promise((r) => setTimeout(r, 10));
    expect(idle()).toBe(true);
    await daemon.stopChat(chatId, 'user');
  });
});

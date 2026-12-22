import { describe, it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { createMetaStore } from '../src/meta.js';
import { createMockSdkBackend } from '../src/providers/claude/mock.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';

function makeHost() {
  const home = mkdtempSync(join(tmpdir(), 'patch-chatevents-'));
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-chatevents-folder-')));
  mkdirSync(folder, { recursive: true });
  const lines: string[] = [];
  const events: WireEvent[] = [];
  let id = 0;
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore: createMetaStore(home),
    sdkBackend: createMockSdkBackend(),
    ...withAvailability(fakeAccountService()),
    emit: (e) => events.push(e),
    logger: pino({ level: 'warn' }, { write: (l: string) => void lines.push(l) }),
    now: () => Date.now(),
    generateChatId: () => `chat-${++id}`,
  });
  return { daemon, folder, events, lines };
}

describe('ChatEvents.backgroundFailure', () => {
  it('shows the failure on the chat as an error with its own seq, sets lastError and logs it', async () => {
    const { daemon, folder, events, lines } = makeHost();
    const chatId = await daemon.spawner.spawn({ folder });
    const before = events.length;

    daemon['events'].backgroundFailure(
      chatId,
      'goal impossible: declareStatus failed',
      new Error('boom'),
    );

    const shown = events
      .slice(before)
      .find((e): e is Extract<WireEvent, { type: 'chat.error' }> => e.type === 'chat.error');
    expect(shown?.chatId).toBe(chatId);
    expect(shown?.error.message).toBe('goal impossible: declareStatus failed: boom');
    expect(shown?.seq).toBeGreaterThanOrEqual(0);
    expect(daemon.chatState.get(chatId)?.lastError?.message).toBe(shown?.error.message);
    expect(lines.some((l) => l.includes('declareStatus failed'))).toBe(true);
    daemon.shutdown();
  });

  it('only logs for a chat that no longer exists', () => {
    const { daemon, events, lines } = makeHost();
    daemon['events'].backgroundFailure('gone', 'resume failed', new Error('x'));
    expect(events.filter((e) => e.type === 'chat.error')).toHaveLength(0);
    expect(lines.some((l) => l.includes('resume failed'))).toBe(true);
    daemon.shutdown();
  });
});

describe('ChatEvents seqs', () => {
  it('allocErrorSeq is monotonic for a known chat and absent for an unknown one', async () => {
    const { daemon, folder } = makeHost();
    const chatId = await daemon.spawner.spawn({ folder });
    const a = daemon.events.allocErrorSeq(chatId);
    const b = daemon.events.allocErrorSeq(chatId);
    expect(b).toBe(a! + 1);
    expect(daemon.events.allocErrorSeq('nobody')).toBeUndefined();
    daemon.shutdown();
  });
});

describe('ending a turn', () => {
  it('records the end in the log before the chat state that follows it', async () => {
    const { daemon, folder, events } = makeHost();
    const chatId = await daemon.spawner.spawn({ folder, prompt: 'hello' });
    await new Promise((r) => setTimeout(r, 150));

    const ended = events.findIndex((e) => e.type === 'chat.turn_ended');
    const stateAfter = events.findIndex((e, i) => i > ended && e.type === 'chat.state');
    expect(ended).toBeGreaterThan(-1);
    expect(stateAfter).toBeGreaterThan(ended);
    expect(events.every((e) => e.type !== 'chat.state' || e.chatId === chatId)).toBe(true);
    daemon.shutdown();
  });
});

// C1: session-ID capture + rotation (spec/02-host.md "Session ID capture").
//
// The SDK emits session_id early in the stream; the host captures it to
// meta.json. On /clear or /compact the SDK rotates session_id mid-session;
// the host updates meta.json to the new id.

import { describe, it, expect } from 'vitest';
import { mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { Daemon } from '../src/chatRunner.js';
import { createMetaStore } from '../src/meta.js';
import { createMockSdkBackend } from '../src/providers/claude/mock.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';
import { withSessions } from './support/sessions.js';

const silent = pino({ level: 'silent' });

function setup(sdk = createMockSdkBackend()) {
  const home = mkdtempSync(join(tmpdir(), 'patch-sess-'));
  const folder = mkdtempSync(join(tmpdir(), 'patch-sess-folder-'));
  mkdirSync(folder, { recursive: true });
  const metaStore = createMetaStore(home);
  let id = 0;
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore,
    sdkBackend: withSessions(sdk),
    ...withAvailability(fakeAccountService()),
    emit: () => undefined,
    logger: silent,
    now: () => 1_700_000_000_000,
    generateChatId: () => `chat-${++id}`,
  });
  return { daemon, sdk, metaStore, folder };
}

describe('C1 session-ID capture', () => {
  it('captures session_id from the early result message into meta.json', async () => {
    const { daemon, sdk, metaStore, folder } = setup();
    sdk.enqueue([
      { type: 'assistant', content: 'hi', sessionId: 'sess-initial' },
      { type: 'result', sessionId: 'sess-initial' },
    ]);
    const chatId = await daemon.spawner.spawn({ folder, prompt: 'go' });
    await new Promise((r) => setTimeout(r, 20));
    expect(metaStore.read(chatId)?.sessionId).toBe('sess-initial');
    expect(daemon.chatState.get(chatId)?.sessionId).toBe('sess-initial');
  });

  it('updates meta.json when the SDK rotates session_id (/clear or /compact)', async () => {
    const { daemon, sdk, metaStore, folder } = setup();
    // First turn establishes sess-A.
    sdk.enqueue([{ type: 'result', sessionId: 'sess-A' }]);
    const chatId = await daemon.spawner.spawn({ folder, prompt: 'go' });
    await new Promise((r) => setTimeout(r, 20));
    expect(metaStore.read(chatId)?.sessionId).toBe('sess-A');

    // Next turn rotates to sess-B (post /clear).
    sdk.enqueue([
      { type: 'assistant', content: 'fresh context', sessionId: 'sess-B' },
      { type: 'result', sessionId: 'sess-B' },
    ]);
    await daemon.intake.sendInput({ chatId, message: '/clear', localId: 'L2' });
    expect(metaStore.read(chatId)?.sessionId).toBe('sess-B');
    expect(daemon.chatState.get(chatId)?.sessionId).toBe('sess-B');
  });
});

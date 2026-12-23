// A turn whose start throws (after the user's message is recorded and before
// the provider is asked) must fail in the chat and leave it able to run again.
// It used to leave the chat's abort handle registered, so every later message
// was refused as "already running" until the host restarted.

import { afterEach, describe, it, expect } from 'vitest';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { setMcpOAuthCredentials } from './helpers/mcpCredentials.js';
import { createMetaStore } from '../src/meta.js';
import { createMockSdkBackend } from '../src/providers/claude/mock.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';
import { withSessions } from './support/sessions.js';

const silent = pino({ level: 'silent' });
const REMOTE_URL = 'https://mcp.example.test/mcp';
const signIn = (expiresAt: number) =>
  setMcpOAuthCredentials({
    [REMOTE_URL]: {
      authorizationServerUrl: 'https://auth.example.test',
      clientId: 'c',
      accessToken: 'tok',
      expiresAt,
    },
  });
const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));

function setup() {
  const home = mkdtempSync(join(tmpdir(), 'patch-turnstart-'));
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-folder-')));
  const events: WireEvent[] = [];
  const sdk = createMockSdkBackend();
  // A remote MCP server signed in to by OAuth, read when a turn starts.
  // While the sign-in has expired, starting a turn throws.
  let id = 0;
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore: createMetaStore(home),
    sdkBackend: withSessions(sdk),
    ...withAvailability(fakeAccountService()),
    emit: (e) => events.push(e),
    logger: silent,
    now: () => 1_700_000_000_000,
    generateChatId: () => `chat-${++id}`,
    discoverMcpServers: () => [
      { name: 'remote', url: REMOTE_URL, enabled: true, voice: true, voiceOff: [] },
    ],
  });
  return { daemon, sdk, events, folder };
}

describe('a turn that throws while starting', () => {
  afterEach(() => setMcpOAuthCredentials({}));

  it('fails in the chat and leaves it able to run the next message', async () => {
    const { daemon, sdk, events, folder } = setup();
    signIn(Date.now() - 1000);
    const chatId = await daemon.spawner.spawn({ folder });

    await daemon.intake.sendInput({ chatId, message: 'first', localId: 'L1' });
    await tick();

    // The failure is said in the chat, not only in the host's log, and the
    // turn is recorded as one that failed rather than one still open.
    const errors = events.filter((e) => e.type === 'chat.error') as Array<{
      error: { code: string; message: string };
    }>;
    expect(errors).toHaveLength(1);
    expect(errors[0]!.error.message).toMatch(/sign-in has expired/);
    expect(daemon.chatState.get(chatId)?.activity).not.toBe('running');

    // The cause is put right; the next message runs.
    signIn(Date.now() + 3_600_000);
    sdk.enqueue([
      { type: 'assistant', content: 'second reply', sessionId: 's1' },
      { type: 'result', sessionId: 's1' },
    ]);
    await daemon.intake.sendInput({ chatId, message: 'second', localId: 'L2' });
    await tick();

    const replies = events.filter((e) => e.type === 'chat.message' && e.role === 'assistant');
    expect(replies).toHaveLength(1);
    expect(replies[0]).toMatchObject({ content: 'second reply' });
    expect(daemon.chatState.get(chatId)?.activity).toBe('idle');
  });
});

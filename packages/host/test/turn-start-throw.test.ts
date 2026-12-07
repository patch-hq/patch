// A turn whose start throws (after the user's message is recorded and before
// the provider is asked) must fail in the chat and leave it able to run again.
// It used to leave the chat's abort handle registered, so every later message
// was refused as "already running" until the host restarted.

import { describe, it, expect } from 'vitest';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { createMetaStore } from '../src/meta.js';
import { createMockSdkBackend } from '../src/sdkBackend.js';
import { fakeAccountService } from '../src/testingAccountService.js';

const silent = pino({ level: 'silent' });
const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));

function setup() {
  const home = mkdtempSync(join(tmpdir(), 'patch-turnstart-'));
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-folder-')));
  const events: WireEvent[] = [];
  const sdk = createMockSdkBackend();
  // A remote MCP server whose token is read from Secrets when a turn starts.
  // While the secret is missing, starting a turn throws.
  let secret: string | undefined;
  let id = 0;
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore: createMetaStore(home),
    sdkBackend: sdk,
    accountService: fakeAccountService(),
    emit: (e) => events.push(e),
    logger: silent,
    now: () => 1_700_000_000_000,
    generateChatId: () => `chat-${++id}`,
    discoverMcpServers: () => [
      { name: 'remote', url: 'https://mcp.example.test/mcp', tokenSecret: 'REMOTE_TOKEN' },
    ],
    secrets: (key: string) => (key === 'REMOTE_TOKEN' ? secret : undefined),
  });
  return { daemon, sdk, events, folder, setSecret: (v: string | undefined) => (secret = v) };
}

describe('a turn that throws while starting', () => {
  it('fails in the chat and leaves it able to run the next message', async () => {
    const { daemon, sdk, events, folder, setSecret } = setup();
    const chatId = await daemon.spawner.spawn({ folder });

    await expect(
      daemon.pump.sendInput({ chatId, message: 'first', localId: 'L1' }),
    ).rejects.toThrow(/REMOTE_TOKEN/);
    await tick();

    // The failure is said in the chat, not only in the host's log, and the
    // turn is recorded as one that failed rather than one still open.
    const errors = events.filter((e) => e.type === 'chat.error') as Array<{
      error: { code: string; message: string };
    }>;
    expect(errors).toHaveLength(1);
    expect(errors[0]!.error.message).toMatch(/could not be started.*REMOTE_TOKEN/);
    expect(daemon.chatState.get(chatId)?.activity).not.toBe('running');

    // The cause is put right; the next message runs.
    setSecret('tok');
    sdk.enqueue([
      { type: 'assistant', content: 'second reply', sessionId: 's1' },
      { type: 'result', sessionId: 's1' },
    ]);
    await daemon.pump.sendInput({ chatId, message: 'second', localId: 'L2' });
    await tick();

    const replies = events.filter((e) => e.type === 'chat.message' && e.role === 'assistant');
    expect(replies).toHaveLength(1);
    expect(replies[0]).toMatchObject({ content: 'second reply' });
    expect(daemon.chatState.get(chatId)?.activity).toBe('idle');
  });
});

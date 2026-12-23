// Trusting a chat's folder over the server link (spec/04 § Folder trust).

import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { describe, expect, it } from 'vitest';
import type { WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { createMetaStore } from '../src/meta.js';
import { handleServerEvent } from './helpers/handleServerEvent.js';
import { createMockSdkBackend } from '../src/providers/claude/mock.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';
import { withSessions } from './support/sessions.js';

const silent = pino({ level: 'silent' });

async function setup() {
  const home = mkdtempSync(join(tmpdir(), 'patch-trust-home-'));
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-trust-folder-')));
  const events: WireEvent[] = [];
  let id = 0;
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore: createMetaStore(home),
    sdkBackend: withSessions(createMockSdkBackend()),
    ...withAvailability(fakeAccountService()),
    emit: (e) => events.push(e),
    logger: silent,
    generateChatId: () => `chat-${++id}`,
    discoverMcpServers: () => [],
  });
  const chatId = await daemon.spawner.spawn({ folder });
  const said = () =>
    events.flatMap((e) => (e.type === 'chat.state' ? [e.folderUntrusted] : [])).at(-1);
  const sent: WireEvent[] = [];
  const trust = (target: string) =>
    handleServerEvent(
      { type: 'chat.trust_folder_request', chatId: target },
      daemon,
      (e) => sent.push(e),
      silent,
    );
  return { daemon, folder, chatId, said, sent, trust };
}

describe('chat.trust_folder_request', () => {
  it('trusts the folder of the chat and says so in its state', async () => {
    const { daemon, chatId, said, sent, trust } = await setup();
    daemon.emitState(chatId);
    expect(said()).toBe(true);
    await trust(chatId);
    expect(said()).toBe(false);
    expect(daemon.folderUntrusted(chatId)).toBe(false);
    expect(sent).toEqual([]);
  });

  it('answers with a chat error when the folder cannot be trusted', async () => {
    const { folder, chatId, sent, trust } = await setup();
    rmSync(folder, { recursive: true });
    await trust(chatId);
    expect(sent).toMatchObject([
      { type: 'chat.error', chatId, error: { code: 'folder_trust_failed' } },
    ]);
  });
});

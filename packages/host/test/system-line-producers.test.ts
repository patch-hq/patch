// Each system line the host writes carries its typed `line` beside the legacy fields
// (spec/03 § System lines), so a surface draws it without reading the words.

import { describe, it, expect } from 'vitest';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { ChatMessageEvent, WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { createMetaStore } from '../src/meta.js';
import { createMockSdkBackend } from '../src/providers/claude/mock.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';

function setup() {
  const home = mkdtempSync(join(tmpdir(), 'patch-lines-'));
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-lines-folder-')));
  const events: WireEvent[] = [];
  let id = 0;
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore: createMetaStore(home),
    sdkBackend: createMockSdkBackend(),
    ...withAvailability(fakeAccountService()),
    emit: (e) => events.push(e),
    logger: pino({ level: 'silent' }),
    now: () => 1_700_000_000_000,
    generateChatId: () => `chat-${++id}`,
  });
  return { daemon, events, folder };
}

const messages = (events: WireEvent[]): ChatMessageEvent[] =>
  events.filter((e): e is ChatMessageEvent => e.type === 'chat.message');

describe('system lines the host writes', () => {
  it('a span the host was offline is a host_offline line', async () => {
    const { daemon, events, folder } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    events.length = 0;
    daemon.chatEvents.hostOffline(chatId, 'studio', 1_000, 2_000);
    expect(messages(events).map((m) => m.line)).toEqual([
      { type: 'host_offline', hostName: 'studio', from: 1_000, to: 2_000 },
    ]);
  });

  it('a notice with no further structure is a notice line carrying its words', async () => {
    const { daemon, events, folder } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    events.length = 0;
    daemon.chatEvents.reapRefused(chatId, 'kill failed');
    const [line] = messages(events).map((m) => m.line);
    expect(line).toMatchObject({ type: 'notice' });
    expect((line as { text: string }).text).toContain('kill failed');
  });
});

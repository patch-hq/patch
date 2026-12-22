// A redelivered chat.spawn_request carries the same chatId; spawnChat must
// answer with the existing chat instead of throwing "already exists".

import { describe, it, expect } from 'vitest';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { Daemon } from '../src/chatRunner.js';
import { createMetaStore } from '../src/meta.js';
import { createMockSdkBackend } from '../src/providers/claude/mock.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';

const emitted: { type: string; chatId?: string }[] = [];

function setup() {
  emitted.length = 0;
  const home = mkdtempSync(join(tmpdir(), 'patch-dupid-'));
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-dupid-f-')));
  const other = realpathSync(mkdtempSync(join(tmpdir(), 'patch-dupid-o-')));
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore: createMetaStore(home),
    sdkBackend: createMockSdkBackend(),
    ...withAvailability(fakeAccountService()),
    emit: (e) => void emitted.push(e as (typeof emitted)[number]),
    logger: pino({ level: 'silent' }),
    now: () => 1_700_000_000_000,
    generateChatId: () => 'gen-1',
  });
  return { daemon, folder, other };
}

describe('spawnChat with a repeated chatId', () => {
  it('returns the existing chat for the same folder', async () => {
    const { daemon, folder } = setup();
    const a = await daemon.spawner.spawn({ folder, chatId: 'CHAT1' });
    const b = await daemon.spawner.spawn({ folder, chatId: 'CHAT1' });
    expect(a).toBe('CHAT1');
    expect(b).toBe('CHAT1');
  });

  it('still refuses the same chatId for a different folder', async () => {
    const { daemon, folder, other } = setup();
    await daemon.spawner.spawn({ folder, chatId: 'CHAT1' });
    await expect(daemon.spawner.spawn({ folder: other, chatId: 'CHAT1' })).rejects.toThrow(
      /already exists/,
    );
  });
});

describe('spawnChat with a repeated localId', () => {
  it('confirms the chat again so the server hears of it', async () => {
    const { daemon, folder } = setup();
    const a = await daemon.spawner.spawn({ folder, chatId: 'CHAT1', localId: 'L1' });
    emitted.length = 0;
    const b = await daemon.spawner.spawn({ folder, chatId: 'CHAT1', localId: 'L1' });
    expect(b).toBe(a);
    expect(emitted.filter((e) => e.type === 'chat.spawned' && e.chatId === 'CHAT1')).toHaveLength(
      1,
    );
    expect(emitted.some((e) => e.type === 'chat.state' && e.chatId === 'CHAT1')).toBe(true);
  });
});

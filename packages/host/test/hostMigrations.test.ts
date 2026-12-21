import { describe, it, expect } from 'vitest';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { Daemon } from '../src/chatRunner.js';
import { HostStateStore } from '../src/hostState.js';
import { runHostMigrations } from '../src/hostMigrations.js';
import { createMetaStore } from '../src/meta.js';
import { createMockSdkBackend } from '../src/providers/claude/mock.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';

const account = (id: string, auto: boolean) => ({ id, label: id, connected: true, auto });

async function setup() {
  const home = mkdtempSync(join(tmpdir(), 'patch-migrate-'));
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-migrate-folder-')));
  let id = 0;
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore: createMetaStore(home),
    sdkBackend: createMockSdkBackend(),
    ...withAvailability(fakeAccountService()),
    emit: () => {},
    logger: pino({ level: 'silent' }),
    now: () => 1_700_000_000_000,
    generateChatId: () => `chat-${++id}`,
  });
  const store = new HostStateStore(home);
  const pins = () => daemon.metaStore.list().map((m) => [m.chatId, m.preferredAccountId]);
  return { daemon, store, folder, pins };
}

describe('the pin-clearing migration', () => {
  it('clears pins to accounts in the order, keeps pins to accounts outside it, and runs once', async () => {
    const { daemon, store, folder, pins } = await setup();
    const a = await daemon.spawner.spawn({ folder, preferredAccountId: 'work' });
    const b = await daemon.spawner.spawn({ folder, preferredAccountId: 'aws' });
    const c = await daemon.spawner.spawn({ folder });
    const secrets = { claude: [account('work', true), account('aws', false)], codex: [] };

    runHostMigrations(store, { daemon, secrets });

    expect(Object.fromEntries(pins())).toEqual({ [a]: undefined, [b]: 'aws', [c]: undefined });
    expect(store.get().migrations).toBe(1);

    daemon.settings.setPreferredAccount(a, 'work');
    runHostMigrations(store, { daemon, secrets });
    expect(Object.fromEntries(pins())[a]).toBe('work');
  });
});

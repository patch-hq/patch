import { describe, it, expect } from 'vitest';
import { existsSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { Daemon } from '../src/chatRunner.js';
import { HostStateStore } from '../src/hostState.js';
import { runHostMigrations } from '../src/hostMigrations.js';
import { chatDirOf, createMetaStore, type ChatMeta } from '../src/meta.js';
import { rootBranch, rootBranchId, type WireEvent } from '@patch/wire';
import { createMockSdkBackend } from '../src/providers/claude/mock.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';

const account = (id: string, auto: boolean) => ({ id, label: id, connected: true, auto });

async function setup(emitted: WireEvent[] = []) {
  const home = mkdtempSync(join(tmpdir(), 'patch-migrate-'));
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-migrate-folder-')));
  let id = 0;
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore: createMetaStore(home),
    sdkBackend: createMockSdkBackend(),
    ...withAvailability(fakeAccountService()),
    emit: (e) => void emitted.push(e),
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
    expect(store.get().migrations).toBe(2);

    daemon.settings.setPreferredAccount(a, 'work');
    runHostMigrations(store, { daemon, secrets });
    expect(Object.fromEntries(pins())[a]).toBe('work');
  });
});

describe('the pin-clearing migration at scale', () => {
  it('clears many stored pins without loading the chats, and announces only the loaded ones', async () => {
    const emitted: WireEvent[] = [];
    const { daemon, store, folder, pins } = await setup(emitted);
    const meta = (n: number, pin: string | undefined): ChatMeta => ({
      chatId: `old-${n}`,
      activeBranchId: rootBranchId(`old-${n}`),
      branches: [rootBranch(`old-${n}`, 1)],
      folder,
      name: null,
      nextSeq: 0,
      createdAt: 1,
      updatedAt: 1,
      ...(pin === undefined ? {} : { preferredAccountId: pin }),
    });
    const COUNT = 200;
    for (let n = 0; n < COUNT; n++) {
      daemon.metaStore.write(meta(n, n % 100 === 0 ? 'aws' : n % 2 === 0 ? 'work' : undefined));
    }
    const loaded = await daemon.spawner.spawn({ folder, preferredAccountId: 'work' });
    emitted.length = 0;
    const secrets = { claude: [account('work', true), account('aws', false)], codex: [] };

    runHostMigrations(store, { daemon, secrets });

    expect(daemon.chatState.list().map((s) => s.chatId)).toEqual([loaded]);
    const kept = pins().filter(([, pin]) => pin !== undefined);
    expect(kept).toHaveLength(COUNT / 100);
    expect(kept.every(([, pin]) => pin === 'aws')).toBe(true);
    const states = emitted.filter((e) => e.type === 'chat.state');
    expect(states.map((e) => (e as { chatId: string }).chatId)).toEqual([loaded]);
    expect((states[0] as { preferredAccountId?: string | null }).preferredAccountId).toBeNull();
  });
});

it('withdraws the requests an older host kept without their cards', async () => {
  const emitted: WireEvent[] = [];
  const { daemon, store, folder } = await setup(emitted);
  const chatId = await daemon.spawner.spawn({ folder });
  const old = join(chatDirOf(daemon.metaStore, chatId), 'pending-decisions.json');
  writeFileSync(old, JSON.stringify([{ requestId: 'r1', tool: 'Bash', args: {}, createdAt: 1 }]));

  runHostMigrations(store, { daemon, secrets: { claude: [], codex: [] } });

  expect(emitted.filter((e) => e.type === 'chat.permission_response')).toMatchObject([
    { chatId, requestId: 'r1', approve: false, withdrawn: true },
  ]);
  expect(existsSync(old)).toBe(false);
});

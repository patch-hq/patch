// Preferred account on a live chat (spec/10 § Backend credentials).

import { describe, it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { createMetaStore } from '../src/meta.js';
import { createMockSdkBackend } from '../src/providers/claude/mock.js';
import { chatStateFromMeta } from '../src/chatState.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';
import { withSessions } from './support/sessions.js';

const silent = pino({ level: 'silent' });

function setup(
  opts: {
    folderAccount?: (folder: string, model: string | undefined) => string | undefined;
    permissionModeDefault?: 'default' | 'acceptEdits' | 'bypassPermissions' | 'plan' | 'auto';
  } = {},
) {
  const home = mkdtempSync(join(tmpdir(), 'patch-perm-'));
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-perm-folder-')));
  mkdirSync(folder, { recursive: true });
  const metaStore = createMetaStore(home);
  const events: WireEvent[] = [];
  const sdk = createMockSdkBackend();
  let id = 0;
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore,
    sdkBackend: withSessions(sdk),
    ...withAvailability(fakeAccountService()),
    emit: (e) => events.push(e),
    logger: silent,
    now: () => 1_700_000_000_000,
    generateChatId: () => `chat-${++id}`,
    ...(opts.folderAccount !== undefined ? { folderAccount: opts.folderAccount } : {}),
    ...(opts.permissionModeDefault !== undefined
      ? { permissionModeDefault: opts.permissionModeDefault }
      : {}),
  });
  return { daemon, sdk, events, home, folder, metaStore };
}

describe("a folder's account", () => {
  it("locks a spawn naming no account to the folder's, and yields to one that names its own", async () => {
    const { daemon, folder, metaStore } = setup({ folderAccount: () => 'bc' });
    const inFolder = await daemon.spawner.spawn({ folder });
    expect(metaStore.read(inFolder)?.preferredAccountId).toBe('bc');
    const named = await daemon.spawner.spawn({ folder, preferredAccountId: 'a2' });
    expect(metaStore.read(named)?.preferredAccountId).toBe('bc');
  });

  it('locks chats that already exist when the rule is applied', async () => {
    let rule: string | undefined;
    const { daemon, folder, metaStore } = setup({ folderAccount: () => rule });
    const free = await daemon.spawner.spawn({ folder });
    const pinned = await daemon.spawner.spawn({ folder, preferredAccountId: 'a2' });
    rule = 'bc';
    daemon.settings.applyFolderAccounts();
    expect(metaStore.read(free)?.preferredAccountId).toBe('bc');
    expect(metaStore.read(pinned)?.preferredAccountId).toBe('bc');
  });

  it('leaves a spawn Automatic when the folder has no account', async () => {
    const { daemon, folder, metaStore } = setup({ folderAccount: () => undefined });
    const chatId = await daemon.spawner.spawn({ folder });
    expect(metaStore.read(chatId)?.preferredAccountId).toBeUndefined();
  });
});

describe('setChatPreferredAccount', () => {
  it('sets, announces on chat.state, persists to meta, and clears with null', async () => {
    const { daemon, events, folder, metaStore } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    daemon.settings.setPreferredAccount(chatId, 'a2');
    const last = () =>
      [...events].reverse().find((e) => e.type === 'chat.state') as {
        preferredAccountId?: unknown;
      };
    expect(last().preferredAccountId).toBe('a2');
    expect(metaStore.read(chatId)?.preferredAccountId).toBe('a2');
    expect(chatStateFromMeta(metaStore.read(chatId)!).preferredAccountId).toBe('a2');
    daemon.settings.setPreferredAccount(chatId, null);
    expect(last().preferredAccountId).toBeNull();
    expect(metaStore.read(chatId)?.preferredAccountId).toBeUndefined();
  });

  it('refuses a chat it does not hold', () => {
    const { daemon } = setup();
    expect(() => daemon.settings.setPreferredAccount('nope', 'a1')).toThrow();
  });
});

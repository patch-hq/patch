// spec/04 § Name — renaming a chat. The host owns per-chat state, so a rename
// is a persisted meta field that round-trips over `chat.state` (mirrors setGoal /
// setPinned). These tests pin the host half: setName persists to meta.json,
// emits chat.state carrying the name, clears with null, refuses special threads,
// and — the load-bearing one — stops the AI summariser from overwriting a name a
// user chose before the first turn settled.

import { describe, it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import { SPECIAL_THREAD_IDS } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { ChatNotFoundError } from '../src/chat/errors.js';
import { createMetaStore } from '../src/meta.js';
import { createMockSdkBackend } from '../src/providers/claude/mock.js';
import { createClaudeSessionProbe } from '../src/history.js';
import { asServerSees } from './serverView.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';
import { withSessions } from './support/sessions.js';

const silent = pino({ level: 'silent' });

function setup(
  opts: {
    generateTitle?: (input: {
      chatId: string;
      userMessage: string;
      folder: string;
    }) => Promise<string | null>;
  } = {},
) {
  const home = mkdtempSync(join(tmpdir(), 'patch-rename-'));
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-rename-folder-')));
  mkdirSync(folder, { recursive: true });
  const metaStore = createMetaStore(home);
  const events: WireEvent[] = [];
  const sdk = createMockSdkBackend();
  let id = 0;
  const claudeRoot = mkdtempSync(join(tmpdir(), 'patch-rename-claude-'));
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore,
    sdkBackend: withSessions(sdk),
    ...withAvailability(fakeAccountService()),
    emit: (e) => events.push(e),
    logger: silent,
    now: () => 1_700_000_000_000,
    generateChatId: () => `chat-${++id}`,
    sessionProbe: createClaudeSessionProbe({ claudeProjectsRoot: claudeRoot }),
    ...(opts.generateTitle ? { generateTitle: opts.generateTitle } : {}),
  });
  return { daemon, events, folder, metaStore, sdk };
}

describe('Host setName (spec/04 § Name — rename)', () => {
  it('persists the name to meta.json and emits chat.state carrying it', async () => {
    const { daemon, folder, events, metaStore } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    events.length = 0;

    await daemon.lifecycle.setName(chatId, 'Bed Planner Rework');

    const stateEv = asServerSees(events).find((e) => e.type === 'chat.state');
    expect(stateEv).toBeDefined();
    expect(stateEv && 'name' in stateEv && stateEv.name).toBe('Bed Planner Rework');
    expect(metaStore.read(chatId)?.name).toBe('Bed Planner Rework');
  });

  it('clears the name when set to null (surface falls back to the folder basename)', async () => {
    const { daemon, folder, events, metaStore } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.lifecycle.setName(chatId, 'Temporary Label');
    events.length = 0;

    await daemon.lifecycle.setName(chatId, null);

    const stateEv = asServerSees(events).find((e) => e.type === 'chat.state');
    expect(stateEv && 'name' in stateEv && stateEv.name).toBe(null);
    expect(metaStore.read(chatId)?.name ?? null).toBe(null);
  });

  it('trims surrounding whitespace, and treats an all-whitespace name as a clear', async () => {
    const { daemon, folder, metaStore } = setup();
    const chatId = await daemon.spawner.spawn({ folder });

    await daemon.lifecycle.setName(chatId, '  Spaced Out  ');
    expect(metaStore.read(chatId)?.name).toBe('Spaced Out');

    await daemon.lifecycle.setName(chatId, '   ');
    expect(metaStore.read(chatId)?.name ?? null).toBe(null);
  });

  it('survives a fresh state hydrate from disk (persisted, not in-memory only)', async () => {
    const { daemon, folder, metaStore } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.lifecycle.setName(chatId, 'Persisted Name');

    const events: WireEvent[] = [];
    const host2 = new Daemon({
      hostId: 'd1',
      metaStore,
      sdkBackend: createMockSdkBackend(),
      ...withAvailability(fakeAccountService()),
      emit: (e) => events.push(e),
      logger: silent,
      now: () => 1_700_000_000_000,
      sessionProbe: createClaudeSessionProbe({
        sessionStoreRoot: mkdtempSync(join(tmpdir(), 'patch-rename-claude2-')),
      }),
    });
    await host2.resumeChat(chatId);
    const stateEv = asServerSees(events).find((e) => e.type === 'chat.state');
    expect(stateEv && 'name' in stateEv && stateEv.name).toBe('Persisted Name');
  });

  it('is not activity: the chat keeps its place in a list sorted by recency', async () => {
    const { daemon, folder, metaStore } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    const old = 1_600_000_000_000;
    Object.assign(daemon.chatState.get(chatId)!, { lastUpdated: old, lastActivityAt: old });
    metaStore.update(chatId, (m) => ({ ...m, updatedAt: old }));
    await daemon.lifecycle.setName(chatId, 'New Name');
    expect(daemon.chatState.get(chatId)).toMatchObject({
      name: 'New Name',
      lastUpdated: old,
      lastActivityAt: old,
    });
    expect(metaStore.read(chatId)).toMatchObject({ name: 'New Name', updatedAt: old });
  });

  it('throws ChatNotFoundError for an unknown chat', async () => {
    const { daemon } = setup();
    await expect(daemon.lifecycle.setName('nope', 'x')).rejects.toThrow(ChatNotFoundError);
  });

  it('refuses to rename a special thread (its name is fixed)', async () => {
    const { daemon, folder } = setup();
    await daemon.spawner.spawn({ folder, chatId: SPECIAL_THREAD_IDS.manager });
    await expect(
      daemon.lifecycle.setName(SPECIAL_THREAD_IDS.manager, 'Not Manager'),
    ).rejects.toThrow(/special thread/);
  });

  it('a rename made before the first turn stops the AI summariser overwriting it', async () => {
    let generated = 0;
    const { daemon, folder, sdk, metaStore } = setup({
      generateTitle: async () => {
        generated += 1;
        return 'AI Chosen Title';
      },
    });
    const chatId = await daemon.spawner.spawn({ folder });

    await daemon.lifecycle.setName(chatId, 'My Own Name');
    sdk.enqueue([{ type: 'assistant', content: 'hi', sessionId: 's1' }]);
    await daemon.intake.sendInput({ chatId, message: 'go', localId: 'L1' });
    await new Promise((r) => setTimeout(r, 30));

    expect(generated).toBe(0);
    expect(daemon.chatState.get(chatId)?.name).toBe('My Own Name');
    expect(metaStore.read(chatId)?.name).toBe('My Own Name');
  });
});

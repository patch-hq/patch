// patch/todo.md — Reminders: a per-chat reminder (to do / not do something),
// set from the composer and shown at the top of the chat as a banner. The host
// owns per-chat state, so a reminder is a persisted meta field that round-trips
// over `chat.state` (mirrors setGoal / setPinned / setArchived). These tests pin
// the host half: setReminder persists to meta.json, emits chat.state carrying
// the reminder, clears with null, survives a restart, and rejects unknown chats.

import { describe, it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { ChatNotFoundError } from '../src/chat/errors.js';
import { createMetaStore } from '../src/meta.js';
import { createMockSdkBackend } from '../src/providers/claude/mock.js';
import { createClaudeSessionProbe } from '../src/history.js';
import { asServerSees } from './serverView.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';
import { withSessions } from './support/sessions.js';

const silent = pino({ level: 'silent' });

function setup(opts: { now?: () => number } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'patch-reminder-'));
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-reminder-folder-')));
  mkdirSync(folder, { recursive: true });
  const metaStore = createMetaStore(home);
  const events: WireEvent[] = [];
  const sdk = createMockSdkBackend();
  let id = 0;
  const claudeRoot = mkdtempSync(join(tmpdir(), 'patch-reminder-claude-'));
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore,
    sdkBackend: withSessions(sdk),
    ...withAvailability(fakeAccountService()),
    emit: (e) => events.push(e),
    logger: silent,
    now: opts.now ?? (() => 1_700_000_000_000),
    generateChatId: () => `chat-${++id}`,
    sessionProbe: createClaudeSessionProbe({ claudeProjectsRoot: claudeRoot }),
  });
  return { daemon, events, folder, metaStore };
}

describe('Host setReminder (patch/todo.md — Reminders)', () => {
  it('persists the reminder to meta.json and emits chat.state carrying it', async () => {
    const { daemon, folder, events, metaStore } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    events.length = 0;

    await daemon.lifecycle.setReminder(chatId, 'Do not touch the prod database');

    const stateEv = asServerSees(events).find((e) => e.type === 'chat.state');
    expect(stateEv).toBeDefined();
    expect(stateEv && 'reminder' in stateEv && stateEv.reminder).toBe(
      'Do not touch the prod database',
    );
    expect(metaStore.read(chatId)?.reminder).toBe('Do not touch the prod database');
  });

  it('clears the reminder when set to null', async () => {
    const { daemon, folder, events, metaStore } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.lifecycle.setReminder(chatId, 'do the thing');
    events.length = 0;

    await daemon.lifecycle.setReminder(chatId, null);

    const stateEv = asServerSees(events).find((e) => e.type === 'chat.state');
    expect(stateEv && 'reminder' in stateEv && stateEv.reminder).toBe(null);
    expect(metaStore.read(chatId)?.reminder ?? null).toBe(null);
  });

  it('survives a fresh state hydrate from disk (persisted, not in-memory only)', async () => {
    const { daemon, folder, metaStore } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.lifecycle.setReminder(chatId, 'persisted reminder');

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
        sessionStoreRoot: mkdtempSync(join(tmpdir(), 'patch-reminder-claude2-')),
      }),
    });
    await host2.resumeChat(chatId);
    const stateEv = asServerSees(events).find((e) => e.type === 'chat.state');
    expect(stateEv && 'reminder' in stateEv && stateEv.reminder).toBe('persisted reminder');
  });

  it('throws ChatNotFoundError for an unknown chat', async () => {
    const { daemon } = setup();
    await expect(daemon.lifecycle.setReminder('nope', 'x')).rejects.toThrow(ChatNotFoundError);
  });
});

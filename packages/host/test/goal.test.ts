// patch/todo.md — `/goal` feature: a per-chat goal, set from the composer and
// shown at the top of the chat. The host owns per-chat state, so a goal is a
// persisted meta field that round-trips over `chat.state` (mirrors setPinned /
// setArchived). These tests pin the host half: setGoal persists to meta.json,
// emits chat.state carrying the goal, clears with null, and rejects unknown chats.

import { describe, it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { draftGoalFor, sanitizeGoal } from '../src/goalDraft.js';
import { parseLeadingGoal } from '../src/goalCommand.js';
import { ChatNotFoundError } from '../src/chat/errors.js';
import { createMetaStore } from '../src/meta.js';
import { createMockSdkBackend } from '../src/providers/claude/mock.js';
import { createClaudeSessionProbe } from '../src/history.js';
import { asServerSees } from './serverView.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';
import { withSessions } from './support/sessions.js';

const silent = pino({ level: 'silent' });

function setup(opts: { now?: () => number } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'patch-goal-'));
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-goal-folder-')));
  mkdirSync(folder, { recursive: true });
  const metaStore = createMetaStore(home);
  const events: WireEvent[] = [];
  const sdk = createMockSdkBackend();
  let id = 0;
  const claudeRoot = mkdtempSync(join(tmpdir(), 'patch-goal-claude-'));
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

describe('Host setGoal (patch/todo.md — /goal)', () => {
  it('persists the goal to meta.json and emits chat.state carrying it', async () => {
    const { daemon, folder, events, metaStore } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    events.length = 0;

    await daemon.goals.setProse(chatId, 'Ship the release by Friday');

    const stateEv = asServerSees(events).find((e) => e.type === 'chat.state');
    expect(stateEv).toBeDefined();
    expect(stateEv && 'goalSet' in stateEv && stateEv.goalSet?.goals[0]?.title).toBe(
      'Ship the release by Friday',
    );
    expect(metaStore.read(chatId)?.goalSet?.goals[0]?.title).toBe('Ship the release by Friday');
  });

  it('sendInput takes a leading /goal for Patch and never forwards the command to the agent', async () => {
    const { daemon, folder, events, metaStore } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    events.length = 0;

    await daemon.intake.sendInput({ chatId, message: '/goal', localId: 'G0' });
    expect(metaStore.read(chatId)?.goalSet ?? null).toBe(null);

    await daemon.intake.sendInput({ chatId, message: '/goal wipe the device', localId: 'G1' });
    expect(metaStore.read(chatId)?.goalSet?.goals[0]?.title).toBe('wipe the device');
    const sent = events
      .filter((e) => e.type === 'chat.message')
      .map((e) => (e as { content?: string }).content ?? '');
    expect(sent.some((c) => c.includes('/goal'))).toBe(false);
  });

  it('clears the goal when set to null', async () => {
    const { daemon, folder, events, metaStore } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.goals.setProse(chatId, 'do the thing');
    events.length = 0;

    await daemon.goals.setProse(chatId, null);

    const stateEv = asServerSees(events).find((e) => e.type === 'chat.state');
    expect(stateEv && 'goalSet' in stateEv && stateEv.goalSet).toBe(null);
    expect(metaStore.read(chatId)?.goalSet ?? null).toBe(null);
  });

  it('survives a fresh state hydrate from disk (persisted, not in-memory only)', async () => {
    const { daemon, folder, metaStore } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.goals.setProse(chatId, 'persisted goal');

    // A brand-new Host reading the same meta store hydrates the goal.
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
        sessionStoreRoot: mkdtempSync(join(tmpdir(), 'patch-goal-claude2-')),
      }),
    });
    await host2.resumeChat(chatId);
    const stateEv = asServerSees(events).find((e) => e.type === 'chat.state');
    expect(stateEv && 'goalSet' in stateEv && stateEv.goalSet?.goals[0]?.title).toBe(
      'persisted goal',
    );
  });

  it('throws ChatNotFoundError for an unknown chat', async () => {
    const { daemon } = setup();
    await expect(daemon.goals.setProse('nope', 'x')).rejects.toThrow(ChatNotFoundError);
  });
});

describe('sanitizeGoal', () => {
  it('takes the first non-empty line, drops quotes and a Goal: prefix', () => {
    expect(sanitizeGoal('\n"Goal: Get the quote  and decide."\nextra')).toBe(
      'Get the quote and decide.',
    );
  });
  it('is null for an empty reply', () => {
    expect(sanitizeGoal('  \n ')).toBeNull();
  });
  it('rejects a refusal instead of using it as the goal', () => {
    expect(
      sanitizeGoal('I cannot provide a goal because there is no conversation to work from.'),
    ).toBeNull();
    expect(sanitizeGoal("I'm sorry, but I can't write a goal.")).toBeNull();
    expect(sanitizeGoal('Install the fix and tell the user it works')).not.toBeNull();
  });
  it('caps a runaway reply', () => {
    expect(sanitizeGoal('x'.repeat(1000))!.length).toBeLessThanOrEqual(400);
  });
});

describe('draftGoalFor', () => {
  const talk = {
    lastMessages: [{ role: 'user', content: 'refactor it', seq: 1, ts: 0 }],
    folder: '/w',
  };

  it('offers the drafted goal and sets nothing', async () => {
    const draft = async () => 'Finish the refactor';
    await expect(draftGoalFor(draft, 'c1', talk as never)).resolves.toBe('Finish the refactor');
  });

  it('says so when there is no conversation to draft from', async () => {
    const draft = async () => 'x';
    await expect(draftGoalFor(draft, 'c1', { ...talk, lastMessages: [] } as never)).rejects.toThrow(
      /no conversation/,
    );
  });

  it('says so when the draft fails', async () => {
    await expect(draftGoalFor(async () => null, 'c1', talk as never)).rejects.toThrow(
      /could not draft/,
    );
  });
});

describe('parseLeadingGoal', () => {
  it('ignores text that does not start with /goal', () => {
    expect(parseLeadingGoal('set a /goal later')).toBeNull();
    expect(parseLeadingGoal('/goalpost')).toBeNull();
    expect(parseLeadingGoal('hello')).toBeNull();
  });
  it('takes the text after /goal as goal and turn', () => {
    expect(parseLeadingGoal('/goal ship it')).toEqual({ goal: 'ship it', message: 'ship it' });
    expect(parseLeadingGoal('  /GOAL ship\nit ')).toEqual({
      goal: 'ship\nit',
      message: 'ship\nit',
    });
  });
  it('treats a bare /goal as a clear with nothing to send', () => {
    expect(parseLeadingGoal('/goal')).toEqual({ goal: null, message: '' });
  });
});

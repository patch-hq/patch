// spec/04 § Goals — the agent is told when a goal is set or cleared (one-shot
// `<system-reminder>` on its next turn), and the reminder is disclosed in the
// transcript as a labelled system-context item.

import { describe, it, expect } from 'vitest';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { Daemon } from '../src/chatRunner.js';
import { createMetaStore } from '../src/meta.js';
import type { SdkBackend } from '../src/sdkBackend.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';
import { withSessions } from './support/sessions.js';

function setup() {
  const prompts: string[] = [];
  const backend: SdkBackend = withSessions({
    run: async function* (opts) {
      prompts.push(opts.prompt);
      yield { type: 'assistant', content: 'ok', sessionId: 'sess-1' };
      yield { type: 'result', sessionId: 'sess-1' };
    },
  });
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-goalnotice-folder-')));
  let id = 0;
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore: createMetaStore(mkdtempSync(join(tmpdir(), 'patch-goalnotice-'))),
    sdkBackend: withSessions(backend),
    ...withAvailability(fakeAccountService()),
    emit: () => undefined,
    logger: pino({ level: 'silent' }),
    now: () => 1_700_000_000_000,
    generateChatId: () => `chat-${++id}`,
  });
  return { daemon, prompts, folder };
}

const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));

describe('the agent is told its goal was set or cleared', () => {
  it('prefixes the next turn with the goal, once', async () => {
    const { daemon, prompts, folder } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.goals.add(chatId, 'Ship the release');
    await daemon.intake.sendInput({
      chatId,
      message: 'carry on',
      localId: 'L1',
      origin: 'machine',
    });
    await tick();
    expect(prompts[0]).toContain('[Note: ');
    expect(prompts[0]).not.toContain('system-reminder');
    expect(prompts[0]).toContain('Ship the release');
    expect(prompts[0]).toMatch(/goal/i);
    await daemon.intake.sendInput({ chatId, message: 'again', localId: 'L2', origin: 'machine' });
    await tick();
    expect(prompts[1]).not.toContain('Ship the release');
  });

  it('tells a spawned chat its goal on its first turn', async () => {
    const { daemon, prompts, folder } = setup();
    await daemon.spawner.spawnWithGoal({ folder, prompt: 'start' }, 'Ship the release');
    await tick();
    expect(prompts[0]).toContain('[Note: ');
    expect(prompts[0]).toContain('Ship the release');
    expect(prompts[0]).toContain('start');
  });

  it('tells it when the goal is cleared', async () => {
    const { daemon, prompts, folder } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.goals.add(chatId, 'Ship the release');
    await daemon.intake.sendInput({ chatId, message: 'one', localId: 'L1', origin: 'machine' });
    await tick();
    await daemon.goals.set(chatId, null);
    await daemon.intake.sendInput({ chatId, message: 'two', localId: 'L2', origin: 'machine' });
    await tick();
    expect(prompts[1]).toMatch(/goal.*cleared/i);
  });

  it('announces the goal as it stands when it changes twice before the next turn', async () => {
    const { daemon, prompts, folder } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.goals.add(chatId, 'first goal');
    await daemon.goals.add(chatId, 'second goal');
    await daemon.intake.sendInput({ chatId, message: 'go', localId: 'L1', origin: 'machine' });
    await tick();
    expect(prompts[0]).toContain('second goal');
    expect(prompts[0]).toContain('1. first goal');
    expect(prompts[0]!.match(/A goal has been set/g)).toHaveLength(1);
  });

  it('says nothing when the goal is re-set to what it already was', async () => {
    const { daemon, prompts, folder } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.goals.set(chatId, null);
    await daemon.intake.sendInput({ chatId, message: 'go', localId: 'L1', origin: 'machine' });
    await tick();
    expect(prompts[0]).not.toMatch(/goal/i);
  });
});

describe('the goal note is labelled in the record', () => {
  it('labels set and cleared notes', async () => {
    const { extractNotes } = await import('../src/notes.js');
    const { buildGoalNote } = await import('../src/reminders.js');
    expect(extractNotes(buildGoalNote('Ship it') + 'hi')[0]?.label).toBe('Goal set');
    expect(extractNotes(buildGoalNote(null) + 'hi')[0]?.label).toBe('Goal cleared');
  });
});

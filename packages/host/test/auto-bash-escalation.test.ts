// Under `auto`, a Bash call the SDK escalates to canUseTool is denied at once
// (spec/02 § Permission mode) instead of parking the chat on an approval card.

import { describe, it, expect } from 'vitest';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { AUTO_BASH_DENIED_MESSAGE, autoBashDeniedMessage } from '../src/chat/permissionPolicy.js';
import { createMetaStore } from '../src/meta.js';
import { createMockSdkBackend } from '../src/providers/claude/mock.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';

type Gate = (
  chatId: string,
  tool: string,
  args: Record<string, unknown>,
  description: string | undefined,
  branchId?: string,
  decisionReason?: string,
) => Promise<{ approve: boolean; denyMessage?: string }>;

async function setup(mode: 'auto' | 'default' | 'bypassPermissions') {
  const home = mkdtempSync(join(tmpdir(), 'patch-autobash-'));
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-autobash-folder-')));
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
    permissionModeDefault: mode,
  });
  const chatId = await daemon.spawner.spawn({ folder, permissionMode: mode });
  const gate: Gate = (...args) => daemon.permissions.request(...args);
  const state = (daemon as unknown as { chatState: Map<string, { turnOrigin?: string }> })
    .chatState;
  const setOrigin = (o: 'user' | 'machine') => {
    state.get(chatId)!.turnOrigin = o;
  };
  setOrigin('machine');
  const unattended = {
    add: (id: string) =>
      daemon.turnOrigins.begin(id, { chatId: id, message: '', jobTrigger: true }),
  };
  const goalTurns = {
    add: (id: string) =>
      daemon.turnOrigins.begin(id, {
        chatId: id,
        message: '',
        origin: 'machine',
        goalTrigger: { kind: 'continue', reason: 'goal' },
      }),
  };
  const chatStates = state as unknown as Map<string, { hidden?: boolean }>;
  return { chatId, events, gate, setOrigin, unattended, goalTurns, chatStates };
}

describe('a Bash command Claude Code stops in bypass', () => {
  it('goes back to the agent with the reason, and nobody is asked, whoever started the turn', async () => {
    const { chatId, events, gate, setOrigin } = await setup('bypassPermissions');
    for (const origin of ['user', 'machine'] as const) {
      setOrigin(origin);
      const res = await gate(
        chatId,
        'Bash',
        { command: 'rm -r "$W"' },
        'tidy',
        undefined,
        'Dangerous rm operation',
      );
      expect(res.approve).toBe(false);
      expect(res.denyMessage).toContain('Dangerous rm operation');
      expect(res.denyMessage).toContain('Rewrite the command');
    }
    expect(events.some((e) => e.type === 'chat.permission_request')).toBe(false);
  });

  it('leaves the question an agent asks the person', async () => {
    const { chatId, events, gate } = await setup('bypassPermissions');
    void gate(chatId, 'AskUserQuestion', { questions: [] }, undefined);
    expect(events.some((e) => e.type === 'chat.permission_request')).toBe(true);
  });
});

describe('auto-mode Bash escalation', () => {
  it('is denied immediately with no approval card', async () => {
    const { chatId, events, gate } = await setup('auto');
    const res = await gate(chatId, 'Bash', { command: 'pnpm test' }, 'Run tests');
    expect(res).toEqual({
      approve: false,
      denyMessage: AUTO_BASH_DENIED_MESSAGE,
      by: 'cancelled',
    });
    expect(events.some((e) => e.type === 'chat.permission_request')).toBe(false);
  });

  it('shows the classifier response in the denial', async () => {
    const { chatId, gate } = await setup('auto');
    const res = await gate(
      chatId,
      'Bash',
      { command: 'rm -rf x' },
      'rm',
      undefined,
      'Deletes files outside the task',
    );
    expect(res.denyMessage).toBe(autoBashDeniedMessage('Deletes files outside the task'));
    expect(res.denyMessage).toContain('Classifier response: Deletes files outside the task');
  });

  it('asks the user when the turn is theirs, so an advance approval can be honoured', async () => {
    const { chatId, events, gate, setOrigin } = await setup('auto');
    setOrigin('user');
    void gate(chatId, 'Bash', { command: 'rm -rf old' }, 'delete');
    expect(events.some((e) => e.type === 'chat.permission_request')).toBe(true);
  });

  it('denies on a job-fired turn even though its origin is user', async () => {
    const { chatId, events, gate, setOrigin, unattended } = await setup('auto');
    setOrigin('user');
    unattended.add(chatId);
    const res = await gate(chatId, 'Bash', { command: 'curl x' }, 'fetch');
    expect(res.approve).toBe(false);
    expect(events.some((e) => e.type === 'chat.permission_request')).toBe(false);
  });

  it('asks on a goal-fired turn in a visible chat, though its origin is machine', async () => {
    const { chatId, events, gate, goalTurns } = await setup('auto');
    goalTurns.add(chatId);
    void gate(chatId, 'Bash', { command: 'pnpm build' }, 'build');
    expect(events.some((e) => e.type === 'chat.permission_request')).toBe(true);
  });

  it('denies on a goal-fired turn when the chat is hidden', async () => {
    const { chatId, events, gate, goalTurns, chatStates } = await setup('auto');
    goalTurns.add(chatId);
    chatStates.get(chatId)!.hidden = true;
    const res = await gate(chatId, 'Bash', { command: 'pnpm build' }, 'build');
    expect(res.approve).toBe(false);
    expect(events.some((e) => e.type === 'chat.permission_request')).toBe(false);
  });

  it('still asks for a non-Bash safety check under auto', async () => {
    const { chatId, events, gate } = await setup('auto');
    void gate(chatId, 'Write', { file_path: '.claude/settings.json' }, 'sensitive');
    expect(events.some((e) => e.type === 'chat.permission_request')).toBe(true);
  });

  it('still asks for Bash under a blocking mode', async () => {
    const { chatId, events, gate } = await setup('default');
    void gate(chatId, 'Bash', { command: 'ls' }, 'ls');
    expect(events.some((e) => e.type === 'chat.permission_request')).toBe(true);
  });
});

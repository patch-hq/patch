// An edit made in the prompt catalogue reaches what the model is sent: a judge ruling, a note on a
// turn, a voice call and a tool description. A bad edit stops the run with an error that names the
// prompt; it is never swapped for the default.

import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { PromptRenderError } from '@patch/wire';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, describe, expect, it } from 'vitest';
import { managerHostedInstruction } from '../src/audio/managerVoice.js';
import { voiceAgentInstructions, voiceAgentTools } from '../src/audio/voiceAgent.js';
import { withVoiceToolEdits } from '../src/audio/voiceToolEdits.js';
import { Daemon } from '../src/chatRunner.js';
import { makeGoalEvaluator } from '../src/goalEvaluator.js';
import type { GoalEvalInput } from '../src/goalEvalTypes.js';
import { buildPatchToolsServer } from '../src/mcp.js';
import { createMetaStore } from '../src/meta.js';
import { PromptStore, prompts } from '../src/promptStore.js';
import type { SdkBackend, SdkRunOptions } from '../src/sdkBackend.js';
import { fakeAccountService } from '../src/testingAccountService.js';
import { editPrompts, resetPrompts } from './helpers/promptEdits.js';
import { withSessions } from './support/sessions.js';

afterEach(resetPrompts);

const storeWith = (edits: Record<string, string>): PromptStore =>
  new PromptStore({
    overrides: () =>
      Object.fromEntries(
        Object.entries(edits).map(([id, text]) => [id, { text, baseHash: 'test', editedAt: 0 }]),
      ),
    legacy: () => undefined,
  });

const judgeInput: GoalEvalInput = {
  chatId: 'chat-1',
  folder: '/tmp',
  goals: [
    {
      id: 'g1',
      kind: 'prose',
      text: 'Ship the release',
      title: null,
      items: [],
      outcome: null,
    },
  ],
  current: 0,
  background: 'No background tasks or monitors are running or have run.',
  agentStatement: 'Done.',
  mayAsk: false,
  strictness: 'trust',
};

function judgeWith(store: PromptStore, seen: SdkRunOptions[]) {
  const sdkBackend: SdkBackend = withSessions({
    run: async function* (o) {
      seen.push(o);
      yield { type: 'result', sessionId: 's' };
    },
  });
  return makeGoalEvaluator({
    sdkBackend,
    prompts: store,
    resolveOAuth: () => ({ ok: true, accessToken: 'token' }),
  });
}

describe('a goal judge ruling', () => {
  it("is asked with the user's edit of the judge's text", async () => {
    const seen: SdkRunOptions[] = [];
    await judgeWith(
      storeWith({ 'goal.judge.scope': 'Judge only what the goals say. (edited)' }),
      seen,
    )(judgeInput);
    expect(seen[0]!.prompt).toContain('Judge only what the goals say. (edited)');
  });

  it('stops with an error naming the prompt when the edit lost a slot it needs', async () => {
    const seen: SdkRunOptions[] = [];
    const evaluate = judgeWith(storeWith({ 'goal.judge.statement': 'No statement here.' }), seen);
    const err = await evaluate(judgeInput).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PromptRenderError);
    expect((err as Error).message).toMatch(/goal\.judge\.statement/);
    expect(seen).toHaveLength(0);
  });
});

describe('a note on a turn', () => {
  it("carries the user's edit of the note", async () => {
    editPrompts({ 'note.goal-set': 'EDITED: the goal is {goal}.' });
    const turns: string[] = [];
    const backend: SdkBackend = withSessions({
      run: async function* (o) {
        turns.push(o.prompt);
        yield { type: 'assistant', content: 'ok', sessionId: 's' };
        yield { type: 'result', sessionId: 's' };
      },
    });
    const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-override-folder-')));
    let id = 0;
    const daemon = new Daemon({
      hostId: 'd1',
      metaStore: createMetaStore(mkdtempSync(join(tmpdir(), 'patch-override-meta-'))),
      sdkBackend: withSessions(backend),
      accountService: fakeAccountService(),
      emit: () => undefined,
      logger: pino({ level: 'silent' }),
      now: () => 1_700_000_000_000,
      generateChatId: () => `chat-${++id}`,
    });
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.goals.setProse(chatId, 'Ship the release');
    await daemon.pump.sendInput({ chatId, message: 'go', localId: 'L1', origin: 'machine' });
    await new Promise((r) => setTimeout(r, 40));
    expect(turns[0]).toContain(
      '[Note: Goal set]\nEDITED: the goal is Ship the release.\n[End note]',
    );
  });
});

describe('a voice call', () => {
  it("is given the user's edit of the voice rules and of a voice tool's text", () => {
    editPrompts({
      'voice.spoken-reply-rule': 'Speak in short sentences. (edited)',
      'voice.manager.prompt': 'You are the Manager, aloud. (edited)',
      'voice.tool.look_back': 'Search the chat. (edited)',
    });
    expect(voiceAgentInstructions({ instructions: 'Be kind.' })).toBe(
      'Be kind.\n\nSpeak in short sentences. (edited)',
    );
    expect(managerHostedInstruction(prompts.text('voice.manager.prompt'))).toContain(
      'You are the Manager, aloud. (edited)',
    );
    const tools = withVoiceToolEdits(
      voiceAgentTools({ handoff: 'always' as never, lookBack: true, switchChat: false }),
    );
    expect(tools.find((t) => t.name === 'look_back')?.description).toBe(
      'Search the chat. (edited)',
    );
  });
});

describe('a tool description', () => {
  it("lists the user's edit, from the same store the host's tool-prompts route reads", async () => {
    editPrompts({
      'tool.patch_peek': 'Peek. (edited)',
      'tools.server-instructions': 'Use Pads. (edited)',
    });
    const server = buildPatchToolsServer({
      hostSocketPath: '/dev/null',
      chatId: 'c',
      localKey: 'k',
      toolPromptOverrides: prompts.editsWithPrefix('tool.', 'tools.'),
    });
    const [c, s] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'test', version: '0.0.0' });
    await Promise.all([client.connect(c), server.connect(s)]);
    const tools = (await client.listTools()).tools;
    expect(tools.find((t) => t.name === 'patch_peek')?.description).toBe('Peek. (edited)');
    expect(client.getInstructions()).toBe('Use Pads. (edited)');
  });

  it('still reads an edit held in the old toolPromptOverrides setting', () => {
    const legacy = new PromptStore({
      overrides: () => ({}),
      legacy: (field) =>
        field === 'toolPromptOverrides' ? { patch_peek: 'Old edit.' } : undefined,
    });
    expect(legacy.editsWithPrefix('tool.')).toEqual({ 'tool.patch_peek': 'Old edit.' });
  });

  it('stops the turn with an error naming the prompt when the edit is empty', async () => {
    editPrompts({ 'tool.patch_peek': '' });
    const events: Array<{ type: string }> = [];
    let ran = 0;
    const backend: SdkBackend = withSessions({
      run: async function* () {
        ran += 1;
        yield { type: 'assistant', content: 'ok', sessionId: 's' };
        yield { type: 'result', sessionId: 's' };
      },
    });
    const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-override-folder-')));
    const daemon = new Daemon({
      hostId: 'd1',
      metaStore: createMetaStore(mkdtempSync(join(tmpdir(), 'patch-override-meta-'))),
      sdkBackend: withSessions(backend),
      accountService: fakeAccountService(),
      emit: (e) => void events.push(e),
      logger: pino({ level: 'silent' }),
      now: () => 1_700_000_000_000,
      generateChatId: () => 'chat-1',
    });
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.pump.sendInput({ chatId, message: 'go', localId: 'L1', origin: 'machine' });
    const refused = events.find((e) => e.type === 'chat.error') as
      | { error: { message: string } }
      | undefined;
    expect(refused?.error.message).toMatch(/prompt tool\.patch_peek/);
    expect(ran).toBe(0);
  });
});

// The Local voice agent's text model on the account's Claude subscriptions: one
// Claude Code round per model round, through the host's account gate.

import { describe, expect, it } from 'vitest';
import {
  REPLY_AS_YOU,
  claudeSubscriptionModel,
  conversationPrompt,
} from '../src/audio/cascade-claude.js';
import {
  CascadeModelError,
  type ChatMessage,
  type ModelEvent,
} from '../src/audio/cascade-model.js';
import { createMockSdkBackend } from '../src/providers/claude/mock.js';
import type { RunOnAccountWithCredit } from '../src/accounts/oneShots.js';

const gate: RunOnAccountWithCredit = (_label, run) => run('token-1');

const req = (messages: ChatMessage[] = [{ role: 'user', content: 'hi' }]) => ({
  messages,
  tools: [{ name: 'agenda', description: 'd', parameters: { type: 'object', properties: {} } }],
  signal: new AbortController().signal,
});

async function collect(stream: AsyncIterable<ModelEvent>): Promise<ModelEvent[]> {
  const out: ModelEvent[] = [];
  for await (const e of stream) out.push(e);
  return out;
}

const tokens = { input: 120, cacheRead: 30, cacheWrite: 10, output: 8 };

describe('conversationPrompt', () => {
  it('keeps the system text apart and writes tool calls and results into the transcript', () => {
    const { system, parts } = conversationPrompt([
      { role: 'system', content: 'Be brief.' },
      { role: 'user', content: 'what is on' },
      {
        role: 'assistant',
        content: 'Checking.',
        tool_calls: [
          {
            id: 't1',
            type: 'function',
            function: { name: 'agenda', arguments: '{"day":"today"}' },
          },
        ],
      },
      { role: 'tool', tool_call_id: 't1', content: 'nothing' },
    ]);
    expect(system).toBe(`Be brief.\n\n${REPLY_AS_YOU}`);
    expect(parts).toEqual([
      'User: what is on',
      'You: Checking.',
      'You called agenda (t1) with {"day":"today"}',
      'Tool result (t1): nothing',
    ]);
  });

  it("starts each round with the last round's parts, unchanged, so the cache reads them back", () => {
    const first = [
      { role: 'system' as const, content: 'Be brief.' },
      { role: 'user' as const, content: 'hi' },
    ];
    const a = conversationPrompt(first);
    const b = conversationPrompt([
      ...first,
      { role: 'assistant' as const, content: 'Hello.' },
      { role: 'user' as const, content: 'what now' },
    ]);
    expect(b.system).toBe(a.system);
    expect(b.parts.slice(0, a.parts.length)).toEqual(a.parts);
  });
});

describe('claudeSubscriptionModel', () => {
  it('streams the words, then the tokens as subscription usage, on the account the gate chose', async () => {
    const backend = createMockSdkBackend();
    backend.enqueueVoiceTurn([
      { type: 'text', delta: 'Hello ' },
      { type: 'text', delta: 'there.' },
      { type: 'usage', tokens },
    ]);
    const model = claudeSubscriptionModel({
      model: 'claude-haiku-5-5',
      backend,
      runOnAccountWithCredit: gate,
      cwd: '/tmp',
    });
    const events = await collect(model.stream(req()));
    expect(events).toEqual([
      { type: 'text', delta: 'Hello ' },
      { type: 'text', delta: 'there.' },
      {
        type: 'usage',
        tokens: { textIn: 130, audioIn: 0, imageIn: 0, cachedIn: 30, textOut: 8, audioOut: 0 },
      },
    ]);
    const [turn] = backend.voiceTurns();
    expect(turn).toMatchObject({
      model: 'claude-haiku-5-5',
      oauthAccessToken: 'token-1',
      effort: 'low',
      tools: [{ name: 'agenda' }],
    });
  });

  it('hands back the tool calls for the toolbox to run', async () => {
    const backend = createMockSdkBackend();
    backend.enqueueVoiceTurn([
      { type: 'usage', tokens },
      { type: 'tool_calls', calls: [{ id: 'a', name: 'agenda', args: '{}' }] },
    ]);
    const model = claudeSubscriptionModel({
      model: 'claude-sonnet-5-5',
      backend,
      runOnAccountWithCredit: gate,
      cwd: '/tmp',
    });
    const events = await collect(model.stream(req()));
    expect(events.at(-1)).toEqual({
      type: 'tool_calls',
      calls: [{ id: 'a', name: 'agenda', args: '{}' }],
    });
  });

  it('refuses, saying so, when no account can run it', async () => {
    const model = claudeSubscriptionModel({
      model: 'claude-haiku-5-5',
      backend: createMockSdkBackend(),
      runOnAccountWithCredit: () => Promise.resolve(null),
      cwd: '/tmp',
    });
    await expect(collect(model.stream(req()))).rejects.toThrow(
      /No Claude subscription account is available/,
    );
  });

  it('lets the gate switch accounts when the first fails before any words', async () => {
    const backend = createMockSdkBackend();
    backend.enqueueVoiceTurn([new Error("You've hit your session limit")]);
    backend.enqueueVoiceTurn([
      { type: 'text', delta: 'Hi.' },
      { type: 'usage', tokens },
    ]);
    const switching: RunOnAccountWithCredit = async (_l, run) => {
      try {
        return await run('token-1');
      } catch {
        return run('token-2');
      }
    };
    const model = claudeSubscriptionModel({
      model: 'claude-haiku-5-5',
      backend,
      runOnAccountWithCredit: switching,
      cwd: '/tmp',
    });
    const events = await collect(model.stream(req()));
    expect(events[0]).toEqual({ type: 'text', delta: 'Hi.' });
    expect(backend.voiceTurns().map((t) => t.oauthAccessToken)).toEqual(['token-1', 'token-2']);
  });

  it('does not move to another account once words have been spoken', async () => {
    const backend = createMockSdkBackend();
    backend.enqueueVoiceTurn([{ type: 'text', delta: 'Half ' }, new Error('limit')]);
    const switching: RunOnAccountWithCredit = async (_l, run) => {
      try {
        return await run('token-1');
      } catch (err) {
        if (err instanceof CascadeModelError) throw err;
        return run('token-2');
      }
    };
    const model = claudeSubscriptionModel({
      model: 'claude-haiku-5-5',
      backend,
      runOnAccountWithCredit: switching,
      cwd: '/tmp',
    });
    await expect(collect(model.stream(req()))).rejects.toThrow(/part-way through a reply/);
    expect(backend.voiceTurns()).toHaveLength(1);
  });
});

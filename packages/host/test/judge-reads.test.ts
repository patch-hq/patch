// What a goal's judge reads: the working chat through the tools every chat has, within one
// check's allowance, and the host's own facts about it.

import { describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { JUDGE_LIMITS, JUDGE_PATCH_TOOLS } from '../src/chat/judgeLimits.js';
import { buildControl } from '../src/control/app.js';
import { buildPatchToolsServer, parseToolsetArg } from '../src/mcp.js';
import { WebhooksError, type WebhooksClient } from '../src/webhooksRemote.js';
import { chatAuth, testControlDeps } from './helpers/controlDeps.js';
import { goalHarness, until, verdict } from './support/goalHarness.js';

async function judged() {
  const h = goalHarness(() => verdict('waiting', 'On a reply.'));
  const chatId = await h.daemon.spawner.spawn({ folder: h.folder });
  await h.daemon.goals.setProse(chatId, 'ship it');
  await h.daemon.intake.sendInput({ chatId, message: 'go', localId: 'L1' });
  const goal = () => h.daemon.chatState.require(chatId).goalSet!;
  await until(() => goal().lastCheck !== undefined && goal().lastCheck !== null, 'the check');
  return { ...h, chatId, judgeChatId: goal().goals[0]!.judgeChatId! };
}

describe('the host’s facts about the working chat', () => {
  it('say what is running or waiting', async () => {
    const { daemon, chatId } = await judged();
    expect(daemon.goals.reads.status(chatId)).toMatchObject({
      agents: [],
      watches: [],
      wake: null,
      waitingOnUser: [],
    });
  });
});

describe('a check’s allowance', () => {
  const answer = { events: ['x'] };

  it('counts nothing for a chat that is not a judge', async () => {
    const { daemon, chatId } = await judged();
    for (let i = 0; i <= JUDGE_LIMITS.readCalls; i++) {
      expect(daemon.goals.reads.charge(chatId, answer)).toBeNull();
    }
  });

  it('answers up to the call limit, then tells the judge to rule on what it has', async () => {
    const { daemon, judgeChatId } = await judged();
    daemon.goals.reads.begin(judgeChatId);
    for (let i = 0; i < JUDGE_LIMITS.readCalls; i++) {
      expect(daemon.goals.reads.charge(judgeChatId, answer)).toBeNull();
    }
    expect(daemon.goals.reads.charge(judgeChatId, answer)).toMatch(/Rule on what you have/);
  });

  it('refuses an answer that does not fit, and still gives a smaller one', async () => {
    const { daemon, chatId, judgeChatId } = await judged();
    const { reads } = daemon.goals;
    reads.begin(judgeChatId);
    const huge = { events: ['x'.repeat(JUDGE_LIMITS.readBytes)] };
    expect(reads.charge(judgeChatId, huge, chatId)).toMatch(/Rule on what you have/);
    expect(reads.hasReadChat(judgeChatId)).toBe(false);
    expect(reads.charge(judgeChatId, answer, chatId)).toBeNull();
    expect(reads.hasReadChat(judgeChatId)).toBe(true);
  });

  it('is counted per check: a new check starts fresh', async () => {
    const { daemon, judgeChatId } = await judged();
    daemon.goals.reads.begin(judgeChatId);
    for (let i = 0; i <= JUDGE_LIMITS.readCalls; i++)
      daemon.goals.reads.charge(judgeChatId, answer);
    daemon.goals.reads.begin(judgeChatId);
    expect(daemon.goals.reads.charge(judgeChatId, answer)).toBeNull();
    expect(daemon.goals.reads.hasReadChat(judgeChatId)).toBe(false);
  });

  it('refuses a judge’s read with no check running', async () => {
    const { daemon, judgeChatId } = await judged();
    expect(() => daemon.goals.reads.charge(judgeChatId, answer)).toThrow('no check is reading');
  });

  it('is spent by patch_peek, which then refuses with the note', async () => {
    const { daemon, chatId, judgeChatId } = await judged();
    const read = {
      chat_state: {},
      events: [],
      truncated: false,
      pending: [],
    };
    const app = await buildControl(
      testControlDeps({ localKey: 'k', daemon, peekFromServer: async () => read }),
    );
    daemon.goals.reads.begin(judgeChatId);
    const peek = () =>
      app.inject({ url: `/internal/peek/${chatId}`, headers: chatAuth(judgeChatId) });
    expect(daemon.goals.reads.hasReadChat(judgeChatId)).toBe(false);
    for (let i = 0; i < JUDGE_LIMITS.readCalls; i++) expect((await peek()).statusCode).toBe(200);
    expect(daemon.goals.reads.hasReadChat(judgeChatId)).toBe(true);
    const over = await peek();
    await app.close();
    expect(over.statusCode).toBe(429);
    expect(over.json()).toMatchObject({
      error: 'read_allowance_used',
      message: expect.stringContaining('Rule on what you have'),
    });
  });
});

describe('the tools a judge chat is offered', () => {
  it('are the chat-reading tools every chat has, plus judge_status, each allowed without asking', async () => {
    const h = await judged();
    h.daemon.opts.mcpServer = { command: 'node', args: ['tools.js'], env: {} };
    const server = buildPatchToolsServer({
      hostSocketPath: '/nonexistent.sock',
      chatToken: 'k',
      toolset: parseToolsetArg(h.daemon.mcpServerFor(h.judgeChatId, undefined)!.args),
    });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 't', version: '0' });
    await Promise.all([server.connect(st), client.connect(ct)]);
    const offered = (await client.listTools()).tools.map((t) => `mcp__patch__${t.name}`);
    expect(offered).toEqual(JUDGE_PATCH_TOOLS);
    expect(h.judged[0]!.options.allowedTools).toEqual(offered);
    expect(parseToolsetArg(h.daemon.mcpServerFor(h.chatId, undefined)!.args)).toBeUndefined();
  });

  it('refuse to start on a toolset the server does not know', () => {
    expect(() => parseToolsetArg(['--toolset=jugde'])).toThrow('unknown toolset jugde');
  });

  async function status(webhooks: WebhooksClient) {
    const h = await judged();
    const app = await buildControl(testControlDeps({ localKey: 'k', daemon: h.daemon, webhooks }));
    const res = await app.inject({
      url: '/internal/judge/status',
      headers: chatAuth(h.judgeChatId),
    });
    await app.close();
    return { h, res };
  }

  it('show the subscriptions the working chat holds', async () => {
    const asked: unknown[] = [];
    const { h, res } = await status({
      call: async (op, chatId) => {
        asked.push([op, chatId]);
        return { subscriptions: [{ description: 'a reply from the supplier' }] };
      },
    });
    expect(asked).toEqual([['subscriptions', h.chatId]]);
    expect(res.json()).toMatchObject({
      chatId: h.chatId,
      waitingOnUser: [],
      subscriptions: [{ description: 'a reply from the supplier' }],
    });
  });

  it('say so when the subscriptions cannot be read', async () => {
    const { res } = await status({
      call: async () => {
        throw new WebhooksError('offline', 'the server is not reachable');
      },
    });
    expect(res.statusCode).toBe(503);
  });
});

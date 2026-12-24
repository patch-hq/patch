// The judge's record tools: what they return, and the allowance one check has.

import { describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { JUDGE_LIMITS, JUDGE_PATCH_TOOLS } from '../src/chat/judgeLimits.js';
import { buildControl } from '../src/control/app.js';
import { buildPatchToolsServer, parseToolsetArg } from '../src/mcp.js';
import { WebhooksError, type WebhooksClient } from '../src/webhooksRemote.js';
import { testControlDeps } from './helpers/controlDeps.js';
import { goalHarness, until, verdict } from './support/goalHarness.js';

async function chatWith(messages: string[]) {
  const h = goalHarness(() => verdict('complete'));
  const chatId = await h.daemon.spawner.spawn({ folder: h.folder });
  for (const [n, message] of messages.entries()) {
    await h.daemon.intake.sendInput({ chatId, message, localId: `L${n}` });
  }
  return { ...h, chatId, reads: h.daemon.goals.reads };
}

describe('the record tools', () => {
  it('searches the working chat’s record, newest first, with excerpts', async () => {
    const { reads, chatId } = await chatWith([
      'the changelog is done',
      'unrelated',
      'changelog again',
    ]);
    reads.begin('j');
    const found = reads.search('j', chatId, 'CHANGELOG') as { matches: Array<{ text: string }> };
    expect(found.matches.map((m) => m.text)).toEqual([
      expect.stringContaining('changelog again'),
      expect.stringContaining('the changelog is done'),
    ]);
  });

  it('reads a page from a sequence number and says where the next starts', async () => {
    const { reads, chatId } = await chatWith(['one', 'two', 'three']);
    reads.begin('j');
    const page = reads.read('j', chatId, 0, 2) as {
      entries: Array<{ seq: number }>;
      nextFromSeq: number;
    };
    expect(page.entries).toHaveLength(2);
    expect(page.nextFromSeq).toBe(page.entries[1]!.seq + 1);
  });

  it('reports what is running or waiting from the host’s own facts', async () => {
    const { reads, chatId } = await chatWith(['go']);
    expect(reads.status(chatId)).toMatchObject({
      agents: [],
      watches: [],
      wake: null,
      waitingOnUser: [],
    });
  });
});

describe('a check’s allowance', () => {
  it('answers normally up to the call limit, then tells the judge to rule on what it has', async () => {
    const { reads, chatId } = await chatWith(['hello']);
    reads.begin('j');
    for (let i = 0; i < JUDGE_LIMITS.readCalls; i++) {
      expect(reads.search('j', chatId, 'hello')).toHaveProperty('matches');
    }
    expect(reads.search('j', chatId, 'hello')).toHaveProperty('note');
  });

  it('is counted per check: a new check starts fresh', async () => {
    const { reads, chatId } = await chatWith(['hello']);
    reads.begin('j');
    for (let i = 0; i <= JUDGE_LIMITS.readCalls; i++) reads.search('j', chatId, 'hello');
    reads.begin('j');
    expect(reads.search('j', chatId, 'hello')).toHaveProperty('matches');
  });

  it('refuses to read for a judge with no check running', async () => {
    const { reads, chatId } = await chatWith(['hello']);
    expect(() => reads.search('nobody', chatId, 'hello')).toThrow();
  });
});

describe('the tools a judge chat is offered', () => {
  async function judged() {
    const h = goalHarness(() => verdict('waiting', 'On a reply.'));
    const chatId = await h.daemon.spawner.spawn({ folder: h.folder });
    await h.daemon.goals.setProse(chatId, 'ship it');
    await h.daemon.intake.sendInput({ chatId, message: 'go', localId: 'L1' });
    const goal = () => h.daemon.chatState.require(chatId).goalSet!;
    await until(() => goal().lastCheck !== undefined && goal().lastCheck !== null, 'the check');
    return { ...h, chatId, judgeChatId: goal().goals[0]!.judgeChatId! };
  }

  it('are its three record tools and no others, each allowed without asking', async () => {
    const h = await judged();
    h.daemon.opts.mcpServer = { command: 'node', args: ['tools.js'], env: {} };
    const server = buildPatchToolsServer({
      hostSocketPath: '/nonexistent.sock',
      chatId: h.judgeChatId,
      localKey: 'k',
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
      url: `/internal/judge/status?chatId=${h.judgeChatId}`,
      headers: { authorization: 'Bearer k' },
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

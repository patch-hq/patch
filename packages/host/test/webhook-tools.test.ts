// A chat's webhook tools (spec/08 § Webhook tools), end to end on the host:
// the MCP tool, the control socket, and the request to the server it becomes.
// The server's answers are scripted here; its rules are tested on the server.

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { PatchWebhooksOp, WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { buildControl } from '../src/control/app.js';
import { testControlDeps, testChatToken } from './helpers/controlDeps.js';
import { createMetaStore } from '../src/meta.js';
import { buildPatchToolsServer } from '../src/mcp.js';
import { WEBHOOK_TOOL_TEXT } from '../src/mcp/webhookToolText.js';
import { createMockSdkBackend } from '../src/providers/claude/mock.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';
import { RemoteWebhooks, WebhooksError, type WebhooksClient } from '../src/webhooksRemote.js';
import { withSessions } from './support/sessions.js';

const LOCAL_KEY = 'test-local-key';
const silent = pino({ level: 'silent' });

interface Call {
  op: PatchWebhooksOp;
  chatId: string;
  body: Record<string, unknown>;
}

describe('webhook tools', () => {
  const home = mkdtempSync(join(tmpdir(), 'patch-webhook-tools-'));
  const events: WireEvent[] = [];
  const metaStore = createMetaStore(home);
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore,
    sdkBackend: withSessions(createMockSdkBackend()),
    ...withAvailability(fakeAccountService()),
    emit: (e: WireEvent) => events.push(e),
    logger: silent,
  });
  const calls: Call[] = [];
  let answer: (c: Call) => unknown = () => ({ ok: true });
  const webhooks: WebhooksClient = {
    call: async (op, chatId, body) => {
      const c = { op, chatId, body: body as Record<string, unknown> };
      calls.push(c);
      return answer(c);
    },
  };
  const socketPath = join(home, 'host.sock');
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let app: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let client: any;

  beforeAll(async () => {
    app = await buildControl(testControlDeps({ localKey: LOCAL_KEY, daemon, webhooks }));
    await app.listen({ path: socketPath });
    const server = buildPatchToolsServer({
      hostSocketPath: socketPath,
      chatToken: testChatToken('chat-1'),
    });
    const [clientT, serverT] = InMemoryTransport.createLinkedPair();
    client = new Client({ name: 'test', version: '0.0.0' });
    await Promise.all([server.connect(serverT), client.connect(clientT)]);
  });
  afterAll(async () => {
    await client?.close();
    await app?.close();
  });

  const call = async (name: string, args: Record<string, unknown>) => {
    calls.length = 0;
    return (await client.callTool({ name, arguments: args })) as {
      isError?: boolean;
      content: { type: string; text: string }[];
    };
  };

  it('registers every webhook tool with the words from the one text file', async () => {
    const listed = (await client.listTools()).tools as {
      name: string;
      description: string;
      inputSchema: { properties: Record<string, { description?: string }>; required?: string[] };
    }[];
    for (const [name, text] of Object.entries(WEBHOOK_TOOL_TEXT)) {
      const tool = listed.find((t) => t.name === name);
      expect(tool, name).toBeDefined();
      expect(tool?.description, name).toBe(text.description);
      const described = Object.fromEntries(
        Object.entries(tool!.inputSchema.properties ?? {}).map(([k, v]) => [k, v.description]),
      );
      expect(described, name).toEqual(text.params);
    }
    expect(Object.keys(WEBHOOK_TOOL_TEXT)).toHaveLength(19);
  });

  it('the required arguments are the ones the design marks required', async () => {
    const listed = (await client.listTools()).tools as {
      name: string;
      inputSchema: { required?: string[] };
    }[];
    const required = (n: string) =>
      (listed.find((t) => t.name === n)?.inputSchema.required ?? []).sort();
    expect(required('patch_webhooks')).toEqual([]);
    expect(required('patch_webhook_create')).toEqual(['name', 'sender']);
    expect(required('patch_webhook_rotate_secret')).toEqual(['webhook']);
    expect(required('patch_webhook_end_previous_secret')).toEqual(['webhook']);
    expect(required('patch_webhook_requests')).toEqual([]);
    expect(required('patch_subscribe')).toEqual(['description', 'filter']);
    expect(required('patch_subscription_update')).toEqual(['subscription']);
    expect(required('patch_webhook_group_add')).toEqual(['group', 'webhooks']);
  });

  it('relays each tool to the server as its op, with the calling chat and the arguments', async () => {
    const cases: [string, Record<string, unknown>, PatchWebhooksOp, Record<string, unknown>][] = [
      ['patch_webhooks', { group: 'Mine' }, 'list', { group: 'Mine' }],
      ['patch_webhooks', {}, 'list', {}],
      ['patch_webhook_get', { webhook: 'Phone' }, 'get', { webhook: 'Phone' }],
      [
        'patch_webhook_get',
        { webhook: 'Phone', show_secret: true },
        'get',
        { webhook: 'Phone', showSecret: true },
      ],
      [
        'patch_webhook_create',
        { name: 'Phone', sender: 'bearer', groups: ['A'] },
        'create',
        { name: 'Phone', sender: 'bearer', groups: ['A'] },
      ],
      [
        'patch_webhook_create',
        {
          name: 'Mine',
          sender: 'other',
          secret: 's3',
          check: { type: 'token', from: { in: 'header', name: 'x-key' } },
          handshake: { type: 'saveSecret', field: 'secret' },
        },
        'create',
        {
          name: 'Mine',
          sender: 'other',
          secret: 's3',
          check: { type: 'token', from: { in: 'header', name: 'x-key' } },
          handshake: { type: 'saveSecret', field: 'secret' },
        },
      ],
      [
        'patch_webhook_update',
        { webhook: 'Phone', name: 'Mobile' },
        'update',
        { webhook: 'Phone', name: 'Mobile' },
      ],
      [
        'patch_webhook_update',
        { webhook: 'Phone', secret: 'whsec_x', handshake: null },
        'update',
        { webhook: 'Phone', secret: 'whsec_x', handshake: null },
      ],
      [
        'patch_webhook_end_previous_secret',
        { webhook: 'Phone' },
        'end_previous_secret',
        { webhook: 'Phone' },
      ],
      [
        'patch_webhook_rotate_secret',
        { webhook: 'Phone', keep_old_for: '24h' },
        'rotate',
        { webhook: 'Phone', keepOldFor: '24h' },
      ],
      ['patch_webhook_delete', { webhook: 'Phone' }, 'delete', { webhook: 'Phone' }],
      ['patch_webhook_groups', {}, 'groups', {}],
      [
        'patch_webhook_group_create',
        { name: 'Mine', webhooks: ['Phone'] },
        'group_create',
        { name: 'Mine', webhooks: ['Phone'] },
      ],
      [
        'patch_webhook_group_rename',
        { group: 'Mine', name: 'Yours' },
        'group_rename',
        { group: 'Mine', name: 'Yours' },
      ],
      ['patch_webhook_group_delete', { group: 'Mine' }, 'group_delete', { group: 'Mine' }],
      [
        'patch_webhook_group_add',
        { group: 'Mine', webhooks: ['A', 'B'] },
        'group_add',
        { group: 'Mine', webhooks: ['A', 'B'] },
      ],
      [
        'patch_webhook_group_remove',
        { group: 'Mine', webhooks: ['A'] },
        'group_remove',
        { group: 'Mine', webhooks: ['A'] },
      ],
      [
        'patch_webhook_requests',
        { group: 'Mine', filter: 'true', since: '2026-01-01T00:00:00Z', last: 3 },
        'requests',
        { group: 'Mine', filter: 'true', since: '2026-01-01T00:00:00Z', last: 3 },
      ],
      ['patch_webhook_request', { id: 'r_1' }, 'request', { id: 'r_1' }],
      [
        'patch_subscription_update',
        { subscription: 'j_1', filter: 'false' },
        'subscription_update',
        { subscription: 'j_1', filter: 'false' },
      ],
      ['patch_subscriptions', {}, 'subscriptions', {}],
      ['patch_unsubscribe', { subscription: 'j_1' }, 'unsubscribe', { subscription: 'j_1' }],
    ];
    for (const [tool, args, op, body] of cases) {
      answer = () => ({ ok: true });
      const r = await call(tool, args);
      expect(r.isError, tool).toBeFalsy();
      expect(calls, tool).toEqual([{ op, chatId: 'chat-1', body }]);
    }
  });

  it('answers with what the server answered', async () => {
    answer = () => ({ webhooks: [{ id: 'a_1', name: 'Phone' }] });
    const r = await call('patch_webhooks', {});
    expect(JSON.parse(r.content[0]!.text)).toEqual({ webhooks: [{ id: 'a_1', name: 'Phone' }] });
  });

  it('tells the chat why a call was refused, in the server’s words', async () => {
    answer = () => {
      throw new WebhooksError('forbidden', 'This chat is not allowed. Allow it in Chat access.');
    };
    const r = await call('patch_webhook_create', { name: 'x', sender: 'bearer' });
    expect(r.isError).toBe(true);
    expect(r.content[0]!.text).toMatch(/Allow it in Chat access/);
    answer = () => {
      throw new WebhooksError('not_found', 'no webhook "Nope"');
    };
    expect((await call('patch_webhook_get', { webhook: 'Nope' })).content[0]!.text).toMatch(
      /no webhook/,
    );
    answer = () => {
      throw new WebhooksError('offline', 'the link to the server is offline');
    };
    expect((await call('patch_webhooks', {})).isError).toBe(true);
  });

  it('a subscribe that waits for the user puts the Allow card in the chat', async () => {
    metaStore.write({
      chatId: 'chat-1',
      folder: home,
      name: null,
      nextSeq: 0,
      createdAt: 0,
      updatedAt: 0,
    });
    events.length = 0;
    answer = () => ({
      pending: true,
      subscription: { id: 'j_9', description: 'Parcel delivered' },
      target: { id: 'a_1', name: 'Royal Mail' },
      targetKind: 'webhook',
    });
    const r = await call('patch_subscribe', {
      webhook: 'Royal Mail',
      filter: 'true',
      description: 'Parcel delivered',
    });
    expect(r.isError).toBeFalsy();
    const card = events.find((e) => e.type === 'chat.message' && e.role === 'system') as
      | { chatId: string; content: string; line: unknown }
      | undefined;
    expect(card?.chatId).toBe('chat-1');
    expect(card?.line).toEqual({
      type: 'webhook_subscription',
      jobId: 'j_9',
      name: 'Parcel delivered',
      target: 'Royal Mail',
      targetKind: 'webhook',
    });
    // Older clients ignore the line and show this.
    expect(card?.content).toMatch(/Royal Mail/);
    // A subscription that is already on shows no card.
    events.length = 0;
    answer = () => ({ pending: false, subscription: { id: 'j_9' } });
    await call('patch_subscribe', { group: 'G', filter: 'true', description: 'x' });
    expect(events.filter((e) => e.type === 'chat.message')).toEqual([]);
  });

  it('the `chatId` of a tool is the caller’s, never one the model supplies', async () => {
    answer = () => ({ ok: true });
    await call('patch_webhooks', { chatId: 'someone-else' }).catch(() => undefined);
    expect(calls.every((c) => c.chatId === 'chat-1')).toBe(true);
  });
});

describe('RemoteWebhooks', () => {
  const make = (online = true) => {
    const sent: WireEvent[] = [];
    const remote = new RemoteWebhooks({
      emit: (e: WireEvent) => sent.push(e),
      isLinkOnline: () => online,
      timeoutMs: 30,
      idGen: (() => {
        let n = 0;
        return () => `id-${++n}`;
      })(),
    } as never);
    return { sent, remote };
  };

  it('sends a request and settles on the response that carries its id', async () => {
    const { sent, remote } = make();
    const p = remote.call('get', 'chat-1', { webhook: 'Phone' });
    expect(sent[0]).toEqual({
      type: 'patch.webhooks.request',
      requestId: 'id-1',
      chatId: 'chat-1',
      op: 'get',
      body: { webhook: 'Phone' },
    });
    expect(
      remote.handleResponse({
        type: 'patch.webhooks.response',
        requestId: 'id-1',
        ok: true,
        result: { id: 'a_1' },
      }),
    ).toBe(true);
    await expect(p).resolves.toEqual({ id: 'a_1' });
  });

  it('turns a refusal into an error carrying its code', async () => {
    const { remote } = make();
    const p = remote.call('create', 'chat-1', {});
    remote.handleResponse({
      type: 'patch.webhooks.response',
      requestId: 'id-1',
      ok: false,
      error: { code: 'forbidden', message: 'no' },
    });
    await expect(p).rejects.toMatchObject({
      name: 'WebhooksError',
      code: 'forbidden',
      message: 'no',
    });
  });

  it('says so when the link is down or the server does not answer; ignores other events', async () => {
    await expect(make(false).remote.call('list', 'c', {})).rejects.toMatchObject({
      code: 'offline',
    });
    await expect(make().remote.call('list', 'c', {})).rejects.toThrow(/timed out/);
    expect(make().remote.handleResponse({ type: 'chat.note' } as never)).toBe(false);
  });
});

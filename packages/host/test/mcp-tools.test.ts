// MCP integration: connect a real Client to buildPatchToolsServer over an
// in-memory transport pair, list tools, invoke each, assert the response
// shape. Uses Fastify's `.inject()`-driven UDS shim by mocking the host
// socket — we monkey-patch httpRequest by listening on a real UDS for the
// fastify app, since the MCP tool handlers go through the actual UDS path.

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Daemon } from '../src/chatRunner.js';
import { buildControl } from '../src/control/app.js';
import { testControlDeps } from './helpers/controlDeps.js';
import { MemoryJobsStore } from '../src/jobs-interface.js';
import { createMetaStore } from '../src/meta.js';
import { buildPatchToolsServer } from '../src/mcp.js';
import { createMockSdkBackend } from '../src/providers/claude/mock.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';
import { withSessions } from './support/sessions.js';

// The socket is gated as a whole (spec/02 § Control IPC); the MCP child
// presents the host's local key as a Bearer on every call.
const LOCAL_KEY = 'test-local-key';

const silent = pino({ level: 'silent' });

describe('patch-tools MCP server — full client round-trip', () => {
  const home = mkdtempSync(join(tmpdir(), 'patch-mcp-int-'));
  const folder = mkdtempSync(join(tmpdir(), 'patch-mcp-folder-'));
  mkdirSync(folder, { recursive: true });
  const sdk = createMockSdkBackend();
  const metaStore = createMetaStore(home);
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore,
    sdkBackend: withSessions(sdk),
    ...withAvailability(fakeAccountService()),
    emit: () => undefined,
    logger: silent,
  });
  const jobs = new MemoryJobsStore();
  const socketPath = join(home, 'host.sock');

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let app: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let client: any;

  beforeAll(async () => {
    app = await buildControl(
      testControlDeps({
        localKey: LOCAL_KEY,
        daemon,
        jobs,
        // patch_peek reads the server's record; stand in for the server here.
        peekFromServer: async (req) => ({
          chat_state: { chatId: req.targetChatId, chatStatus: { state: 'idle' } },
          events: [],
          truncated: false,
          pending: [],
        }),
        historyFromServer: async () => ({ events: [], pending: [] }),
        // patch_list_chats lists the server's account-wide list; stand in for it.
        listAccountChats: async () =>
          daemon
            .listAll()
            .filter((c) => !c.subagent)
            .map((c) => ({ chatId: c.chatId, hostId: 'd1', name: c.name, folder: c.folder })),
      }),
    );
    await app.listen({ path: socketPath });

    const server = buildPatchToolsServer({
      hostSocketPath: socketPath,
      chatId: 'caller-1',
      localKey: LOCAL_KEY,
    });
    const [clientT, serverT] = InMemoryTransport.createLinkedPair();
    client = new Client({ name: 'test', version: '0.0.0' });
    await Promise.all([server.connect(serverT), client.connect(clientT)]);
  });

  afterAll(async () => {
    await client?.close();
    await app?.close();
  });

  it('follows a rotated host key when localKey is a function (host restart)', async () => {
    let current = 'stale-key';
    const server = buildPatchToolsServer({
      hostSocketPath: socketPath,
      chatId: 'caller-1',
      localKey: () => current,
    });
    const [clientT, serverT] = InMemoryTransport.createLinkedPair();
    const c = new Client({ name: 'test', version: '0.0.0' });
    await Promise.all([server.connect(serverT), c.connect(clientT)]);
    try {
      const stale = (await c.callTool({ name: 'patch_list_chats', arguments: {} })) as {
        isError?: boolean;
      };
      expect(stale.isError).toBe(true);
      current = LOCAL_KEY;
      const fresh = (await c.callTool({ name: 'patch_list_chats', arguments: {} })) as {
        isError?: boolean;
      };
      expect(fresh.isError).toBeFalsy();
    } finally {
      await c.close();
    }
  });

  it('sends the one-sentence Pad instruction at initialize', () => {
    expect(client.getInstructions()).toBe(
      'To show a design or UI for the user to react to, use a Pad (patch_pad_create) instead of describing it.',
    );
  });

  it('refuses an argument a tool does not take, naming the ones it does', async () => {
    const res = (await client.callTool({
      name: 'patch_update_timer',
      arguments: { label: 'pasta', action: 'pause' },
    })) as { isError?: boolean; content: { text: string }[] };
    expect(res.isError).toBe(true);
    const text = res.content[0]!.text;
    expect(text).toContain('"action"');
    expect(text).toContain('paused');
    expect(text).toContain('addSeconds');
  });

  it('describes goals as judged when the chat stops, not after each turn', async () => {
    const list = (await client.listTools()) as {
      tools: {
        name: string;
        description?: string;
        inputSchema: { properties: Record<string, { description?: string }> };
      }[];
    };
    const tool = (name: string) => list.tools.find((t) => t.name === name)!;
    for (const name of ['patch_send_to', 'patch_spawn']) {
      const goal = tool(name).inputSchema.properties['goal']!.description!;
      expect(goal).toContain('when it stops');
      expect(goal).not.toContain('after each of its turns');
    }
    const ask = tool('patch_ask_human').description!;
    expect(ask).toContain('goes to needs-you');
    expect(ask).toContain('goal-owned wake');
    expect(ask).not.toContain('is held');
    expect(tool('patch_goal_get').description).toContain('or it was cleared');
    for (const name of ['patch_wake_me', 'patch_loop', 'patch_watch']) {
      const prop = tool(name).inputSchema.properties['belongsToGoal']!;
      expect(prop.description).toContain("belongs to the chat's goal");
    }
  });

  it('listTools returns the full tool catalogue', async () => {
    const list = (await client.listTools()) as { tools: { name: string }[] };
    const names = list.tools.map((t) => t.name).sort();
    expect(names).toEqual(
      [
        'patch_activity',
        'patch_artifact',
        'patch_artifact_archive',
        'patch_artifact_list',
        'patch_ask_human',
        'patch_browser_open',
        'patch_screen_status',
        'patch_call',
        'patch_capture_screen',
        'patch_cancel_timer',
        'patch_cancel_wake',
        'patch_decide',
        'patch_decisions',
        'patch_dismiss_card',
        'patch_list_cards',
        'patch_list_screens',
        'patch_list_timers',
        'patch_offer_feature',
        'patch_remove_from_screen',
        'patch_report',
        'patch_set_timer',
        'patch_show_card',
        'patch_show_on_screen',
        'patch_update_screen',
        'patch_update_timer',
        'patch_tv_control',
        'patch_tv_limits',
        'patch_tv_open',
        'patch_tv_show',
        'patch_tv_status',
        'patch_wake_status',
        'patch_doc_comment',
        'patch_end_call',
        'patch_experimental_list',
        'patch_experimental_set',
        'patch_hosts',
        'patch_manager',
        'patch_switch_call',
        'patch_play_audio',
        'patch_doc_convert',
        'patch_doc_export',
        'patch_doc_reply',
        'patch_doc_suggest',
        'patch_goal_get',
        'patch_goal_appeal',
        'patch_goal_set',
        'patch_history',
        'patch_host_log',
        'patch_agent',
        'patch_agent_list',
        'patch_agent_send',
        'patch_agent_stop',
        'patch_list_accounts',
        'patch_list_chats',
        'patch_list_open_chats',
        'patch_loop',
        'patch_meeting_notes',
        'patch_notify',
        'patch_pad_collect',
        'patch_pad_create',
        'patch_pad_list',
        'patch_pad_reply',
        'patch_pad_update',
        'patch_peek',
        'patch_phone',
        'patch_search_chats',
        'patch_send_back',
        'patch_send_to',
        'patch_snooze',
        'patch_speak',
        'patch_spawn',
        'patch_stop',
        'patch_view_patch',
        'patch_view_read',
        'patch_view_set',
        'patch_wake_me',
        'patch_watch',
        'patch_watch_list',
        'patch_watch_output',
        'patch_watch_stop',
        'patch_watch_webhook',
        'patch_watch_webhook_cancel',
        'patch_webhooks',
        'patch_webhook_get',
        'patch_webhook_create',
        'patch_webhook_update',
        'patch_webhook_rotate_secret',
        'patch_webhook_end_previous_secret',
        'patch_webhook_delete',
        'patch_webhook_groups',
        'patch_webhook_group_create',
        'patch_webhook_group_rename',
        'patch_webhook_group_delete',
        'patch_webhook_group_add',
        'patch_webhook_group_remove',
        'patch_webhook_requests',
        'patch_webhook_request',
        'patch_subscribe',
        'patch_subscription_update',
        'patch_subscriptions',
        'patch_unsubscribe',
        'patch_watch_webhook_list',
        'link_file',
        'view_file',
      ].sort(),
    );
  });

  it('patch_wake_me → patch_cancel_wake round-trips through the UDS endpoint', async () => {
    // Seed the calling chat (caller-1 is baked into the MCP server) so the
    // self-wake has a chat to target.
    metaStore.write({
      chatId: 'caller-1',
      folder,
      name: null,
      nextSeq: 0,
      createdAt: 0,
      updatedAt: 0,
    });
    const set = (await client.callTool({
      name: 'patch_wake_me',
      arguments: { message: 'go to bed', in: '1h', belongsToGoal: false },
    })) as { content: { text: string }[] };
    const setRes = JSON.parse(set.content[0]!.text) as { ok: boolean; fireAt: number };
    expect(setRes.ok).toBe(true);
    expect(typeof setRes.fireAt).toBe('number');
    expect(daemon.wake.peek('caller-1')?.message).toBe('go to bed');

    const cancel = (await client.callTool({
      name: 'patch_cancel_wake',
      arguments: {},
    })) as { content: { text: string }[] };
    const cancelRes = JSON.parse(cancel.content[0]!.text) as { ok: boolean; cancelled: boolean };
    expect(cancelRes).toEqual({ ok: true, cancelled: true });
    expect(daemon.wake.peek('caller-1')).toBeNull();
  });

  it('patch_loop arms a recurring wake that patch_cancel_wake stops (same underlying timer)', async () => {
    metaStore.write({
      chatId: 'caller-1',
      folder,
      name: null,
      nextSeq: 0,
      createdAt: 0,
      updatedAt: 0,
    });
    const set = (await client.callTool({
      name: 'patch_loop',
      arguments: { message: 'check on the build', every: '5m', belongsToGoal: false },
    })) as { content: { text: string }[] };
    const setRes = JSON.parse(set.content[0]!.text) as { ok: boolean; fireAt: number };
    expect(setRes.ok).toBe(true);
    const rec = daemon.wake.peek('caller-1');
    expect(rec?.message).toBe('check on the build');
    expect(rec?.every).toBe(5 * 60_000);

    // Stopping a loop reuses patch_cancel_wake — no separate stop tool.
    const cancel = (await client.callTool({
      name: 'patch_cancel_wake',
      arguments: {},
    })) as { content: { text: string }[] };
    const cancelRes = JSON.parse(cancel.content[0]!.text) as { ok: boolean; cancelled: boolean };
    expect(cancelRes).toEqual({ ok: true, cancelled: true });
    expect(daemon.wake.peek('caller-1')).toBeNull();
  });

  it('re-arming an identical loop keeps the schedule; a different one reports the replacement; patch_wake_status reads it', async () => {
    metaStore.write({
      chatId: 'caller-1',
      folder,
      name: null,
      nextSeq: 0,
      createdAt: 0,
      updatedAt: 0,
    });
    const call = async (name: string, args: Record<string, unknown>) =>
      JSON.parse(
        ((await client.callTool({ name, arguments: args })) as { content: { text: string }[] })
          .content[0]!.text,
      ) as Record<string, unknown>;
    const first = await call('patch_loop', { message: 'poll', every: '5m', belongsToGoal: false });
    expect(first['replaced']).toBeUndefined();
    const again = await call('patch_loop', { message: 'poll', every: '5m', belongsToGoal: false });
    expect(again['unchanged']).toBe(true);
    expect(again['fireAt']).toBe(first['fireAt']);
    const status = await call('patch_wake_status', {});
    expect((status['pending'] as { fireAt: number }).fireAt).toBe(first['fireAt']);
    const changed = await call('patch_loop', {
      message: 'poll',
      every: '10m',
      belongsToGoal: false,
    });
    expect(changed['unchanged']).toBeUndefined();
    expect(String(changed['note'])).toContain('Replaced a pending loop');
    await call('patch_cancel_wake', {});
    expect((await call('patch_wake_status', {}))['pending']).toBeNull();
  });

  // patch_goal_set/get need a REAL chatId in `daemon.chatState`, so each builds a freshly
  // spawned chat and its own MCP server rather than reusing the never-spawned `caller-1`.
  it('patch_goal_set carries goals, items and both cadences, and patch_goal_get reads them back', async () => {
    const id = await daemon.spawner.spawn({ folder });
    const server = buildPatchToolsServer({
      hostSocketPath: socketPath,
      chatId: id,
      localKey: LOCAL_KEY,
    });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const c: any = new Client({ name: 'testSeq', version: '0.0.0' });
    await Promise.all([server.connect(st), c.connect(ct)]);
    try {
      await c.callTool({
        name: 'patch_goal_set',
        arguments: {
          goals: [{ text: 'Ship it', items: ['Tests pass'] }, { text: 'Write notes' }],
          strictness: 'full',
          remindEvery: { unit: 'turns', n: 3 },
          checkInEvery: { unit: 'minutes', n: 15 },
        },
      });
      const set = daemon.chatState.get(id)?.goalSet;
      expect(set?.goals.map((g) => g.text)).toEqual(['Ship it', 'Write notes']);
      expect(set?.goals[0]?.items.map((i) => i.text)).toEqual(['Tests pass']);
      expect(set).toMatchObject({
        strictness: 'full',
        remindEvery: { unit: 'turns', n: 3 },
        checkInEvery: { unit: 'minutes', n: 15 },
      });
      const get = (await c.callTool({ name: 'patch_goal_get', arguments: {} })) as {
        content: { text: string }[];
      };
      expect(JSON.parse(get.content[0]!.text).goalSet).toMatchObject({
        phase: 'working',
        current: 0,
        checkInEvery: { unit: 'minutes', n: 15 },
      });
      await c.callTool({ name: 'patch_goal_set', arguments: { goals: [{ text: 'Different' }] } });
      expect(daemon.chatState.get(id)?.goalSet?.goals.map((g) => g.text)).toEqual(['Different']);
      expect(daemon.chatState.get(id)?.goalSet?.checkInEvery).toBeNull();
    } finally {
      await c.close();
    }
  });

  it('the tools that start background work say whether the goal waits on it', async () => {
    for (const name of ['patch_wake_me', 'patch_loop', 'patch_watch']) {
      const res = (await client.callTool({
        name,
        arguments: { message: 'x', in: '1h', every: '5m', command: 'true', description: 'x' },
      })) as { isError?: boolean; content: { text: string }[] };
      expect(res.isError, name).toBe(true);
      expect(res.content[0]!.text, name).toContain('belongsToGoal');
    }
  });

  it('patch_wake_me rejects a missing in/at (400)', async () => {
    metaStore.write({
      chatId: 'caller-1',
      folder,
      name: null,
      nextSeq: 0,
      createdAt: 0,
      updatedAt: 0,
    });
    const res = (await client.callTool({
      name: 'patch_wake_me',
      arguments: { message: 'no delay given' },
    })) as { content: { text: string }[]; isError?: boolean };
    // The tool surfaces the host's 400 as an error result.
    const text = res.content[0]!.text;
    expect(text).toMatch(/exactly one|invalid_input|error/i);
  });

  it('patch_spawn → patch_peek → patch_send_to → patch_stop end-to-end', async () => {
    const spawn = (await client.callTool({
      name: 'patch_spawn',
      arguments: { folder },
    })) as { content: { text: string }[] };
    const spawned = JSON.parse(spawn.content[0]!.text) as { chatId: string };
    expect(typeof spawned.chatId).toBe('string');

    const peek = (await client.callTool({
      name: 'patch_peek',
      arguments: { chatId: spawned.chatId },
    })) as { content: { text: string }[] };
    const peeked = JSON.parse(peek.content[0]!.text) as {
      chat_state: { chatId: string; chatStatus: { state: string } };
      events: unknown[];
      truncated: boolean;
    };
    expect(peeked.chat_state.chatId).toBe(spawned.chatId);
    expect(peeked.chat_state.chatStatus.state).toBe('idle');
    expect(Array.isArray(peeked.events)).toBe(true);
    expect(typeof peeked.truncated).toBe('boolean');

    const sent = (await client.callTool({
      name: 'patch_send_to',
      arguments: { chatId: spawned.chatId, message: 'hi' },
    })) as { content: { text: string }[] };
    expect(JSON.parse(sent.content[0]!.text)).toEqual({ ok: true, queued: false });

    const stop = (await client.callTool({
      name: 'patch_stop',
      arguments: { chatId: spawned.chatId },
    })) as { content: { text: string }[] };
    expect(JSON.parse(stop.content[0]!.text)).toEqual({ ok: true });
  });

  it('patch_spawn and patch_send_to can arm a goal on the other chat', async () => {
    const spawn = (await client.callTool({
      name: 'patch_spawn',
      arguments: { folder, goal: 'spawned goal' },
    })) as { content: { text: string }[] };
    const { chatId } = JSON.parse(spawn.content[0]!.text) as { chatId: string };
    const read = (): string | null => daemon.chatState.get(chatId)?.goalSet?.goals[0]?.text ?? null;
    expect(read()).toBe('spawned goal');

    await client.callTool({
      name: 'patch_send_to',
      arguments: { chatId, message: 'hi', goal: 'sent goal' },
    });
    expect(read()).toBe('sent goal');
  });

  it('patch_list_chats + patch_history return shape', async () => {
    const listed = (await client.callTool({
      name: 'patch_list_chats',
      arguments: {},
    })) as { content: { text: string }[] };
    const chats = JSON.parse(listed.content[0]!.text) as {
      chats: { chatId: string }[];
    };
    expect(Array.isArray(chats.chats)).toBe(true);
    expect(chats.chats.length).toBeGreaterThan(0);

    const hist = (await client.callTool({
      name: 'patch_history',
      arguments: { chatId: chats.chats[0]!.chatId },
    })) as { content: { text: string }[] };
    const parsed = JSON.parse(hist.content[0]!.text) as { events: unknown[] };
    expect(Array.isArray(parsed.events)).toBe(true);
  });

  // Every tool above was exercised with its OPTIONAL fields at their default
  // (omitted) — this test flips every one of those `!== undefined` spreads to
  // its TRUE side in one pass, so each tool's mcp.ts wrapper gets both branch
  // arms covered.
  it('every optional tool argument, set: limit/fromSeq/archived/voicePrefix/localId/name/prompt/at/notAfter/filter/at/notAfter', async () => {
    const peeked = (await client.callTool({
      name: 'patch_peek',
      arguments: { chatId: 'caller-1', limit: 5 },
    })) as { content: { text: string }[]; isError?: boolean };
    // We only care that the `limit` query-param branch in mcp.ts's patch_peek
    // wrapper was taken.
    expect(peeked.content[0]!.text).toContain('"chatId":"caller-1"');

    const spawned = (await client.callTool({
      name: 'patch_spawn',
      arguments: { folder, name: 'a named spawn', prompt: 'get going' },
    })) as { content: { text: string }[] };
    const { chatId: namedChatId } = JSON.parse(spawned.content[0]!.text) as { chatId: string };
    expect(typeof namedChatId).toBe('string');

    const sent = (await client.callTool({
      name: 'patch_send_to',
      arguments: {
        chatId: namedChatId,
        message: 'hi',
        voicePrefix: '[voice] ',
        localId: 'send-to-loc-1',
      },
    })) as { content: { text: string }[] };
    expect(JSON.parse(sent.content[0]!.text)).toEqual({
      ok: true,
      queued: false,
      targetChatName: 'a named spawn',
    });

    const hist = (await client.callTool({
      name: 'patch_history',
      arguments: { chatId: namedChatId, fromSeq: 0, limit: 10 },
    })) as { content: { text: string }[] };
    expect(Array.isArray((JSON.parse(hist.content[0]!.text) as { events: unknown[] }).events)).toBe(
      true,
    );

    const listed = (await client.callTool({
      name: 'patch_list_chats',
      arguments: { scope: 'all' },
    })) as { content: { text: string }[] };
    expect(Array.isArray((JSON.parse(listed.content[0]!.text) as { chats: unknown[] }).chats)).toBe(
      true,
    );

    // patch_wake_me with `at` (not `in`) AND `notAfter` both set.
    const farFuture = new Date(Date.now() + 3_600_000).toISOString();
    const wellPast = new Date(Date.now() - 3_600_000).toISOString();
    const wakeSet = (await client.callTool({
      name: 'patch_wake_me',
      arguments: {
        message: 'wake at a fixed time',
        at: farFuture,
        notAfter: wellPast,
        belongsToGoal: false,
      },
    })) as { content: { text: string }[]; isError?: boolean };
    // `notAfter` in the past voids the wake — the host-side response shape
    // isn't the point here, only that mcp.ts forwarded both optional fields.
    expect(wakeSet.content[0]!.text.length).toBeGreaterThan(0);
  });

  it("patch_agent carries the SDK's tool-use id from the call's _meta onto the agent", async () => {
    const parentId = await daemon.spawner.spawn({ folder });
    const server4 = buildPatchToolsServer({
      hostSocketPath: socketPath,
      chatId: parentId,
      localKey: LOCAL_KEY,
    });
    const [ct4, st4] = InMemoryTransport.createLinkedPair();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const c4: any = new Client({ name: 'test4', version: '0.0.0' });
    await Promise.all([server4.connect(st4), c4.connect(ct4)]);
    try {
      sdk.enqueue([{ type: 'assistant', content: 'ok' }, { type: 'result' }]);
      const res = (await c4.callTool({
        name: 'patch_agent',
        arguments: { prompt: 'work', title: 'Worker', background: true },
        _meta: { 'claudecode/toolUseId': 'toolu_mcp1' },
      })) as { content: { text: string }[] };
      const { id } = JSON.parse(res.content[0]!.text) as { id: string };
      expect(metaStore.read(id)?.subagent?.callId).toBe('toolu_mcp1');
    } finally {
      await c4.close();
    }
  });

  // patch_notify / patch_call — untouched by every test above. Both need a
  // REAL chatId in `daemon.chatState` as the caller (the shared `caller-1`
  // server was never spawned into chatState, only used for tools that don't
  // check chat existence), so this test spawns a fresh chat and builds a
  // second MCP server bound to it.
  it('patch_notify (with and without optional fields) and patch_call (with and without optional fields)', async () => {
    const notifyCallerId = await daemon.spawner.spawn({ folder });
    const server3 = buildPatchToolsServer({
      hostSocketPath: socketPath,
      chatId: notifyCallerId,
      localKey: LOCAL_KEY,
    });
    const [ct3, st3] = InMemoryTransport.createLinkedPair();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const c3: any = new Client({ name: 'test3', version: '0.0.0' });
    await Promise.all([server3.connect(st3), c3.connect(ct3)]);
    try {
      // importance + deepLink BOTH set. The agent no longer picks a channel:
      // it says what and how much, and the server routes it.
      const notifyFull = (await c3.callTool({
        name: 'patch_notify',
        arguments: {
          message: 'urgent ping',
          importance: 'urgent',
          deepLink: 'https://todoist.com/showTask?id=1',
        },
      })) as { content: { text: string }[]; isError?: boolean };
      expect(JSON.parse(notifyFull.content[0]!.text)).toEqual({ ok: true });

      // No deepLink (the FALSE side of that spread).
      const notifyBare = (await c3.callTool({
        name: 'patch_notify',
        arguments: { message: 'a plain ping', importance: 'silent' },
      })) as { content: { text: string }[] };
      expect(JSON.parse(notifyBare.content[0]!.text)).toEqual({ ok: true });

      // spec/06 § `patch_notify` — quickReplies (≤2) round-trips through the
      // UDS endpoint.
      const notifyQuick = (await c3.callTool({
        name: 'patch_notify',
        arguments: {
          message: 'build failed, retry?',
          importance: 'normal',
          quickReplies: ['Yes', 'Snooze 10 min'],
        },
      })) as { content: { text: string }[]; isError?: boolean };
      expect(JSON.parse(notifyQuick.content[0]!.text)).toEqual({ ok: true });

      // More than 2 quickReplies is rejected by the tool's own input schema —
      // the MCP SDK reports this as an error result, not a thrown call.
      const notifyTooMany = (await c3.callTool({
        name: 'patch_notify',
        arguments: { message: 'x', importance: 'normal', quickReplies: ['a', 'b', 'c'] },
      })) as { content: { text: string }[]; isError?: boolean };
      expect(notifyTooMany.isError).toBeTruthy();

      // patch_speak names an act rather than choosing a delivery, so it is the
      // one place a channel is still pinned — to the speakers.
      const speak = (await c3.callTool({
        name: 'patch_speak',
        arguments: { message: 'the oven is done', deviceId: 'kitchen' },
      })) as { content: { text: string }[] };
      expect(JSON.parse(speak.content[0]!.text)).toEqual({ ok: true });

      // chatId + message BOTH set (rings a DIFFERENT chat than the caller).
      const otherChatId = await daemon.spawner.spawn({ folder });
      const callFull = (await c3.callTool({
        name: 'patch_call',
        arguments: { chatId: otherChatId, message: 'pick up' },
      })) as { content: { text: string }[]; isError?: boolean };
      expect(callFull.isError).toBeFalsy();

      // Neither chatId nor message set (rings the caller itself, no message).
      const callBare = (await c3.callTool({ name: 'patch_call', arguments: {} })) as {
        content: { text: string }[];
        isError?: boolean;
      };
      expect(callBare.isError).toBeFalsy();
    } finally {
      await c3.close();
    }
  });
});

describe('patch_activity — full MCP round-trip with a configured getActivity', () => {
  const home = mkdtempSync(join(tmpdir(), 'patch-mcp-activity-'));
  const sdk = createMockSdkBackend();
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore: createMetaStore(home),
    sdkBackend: withSessions(sdk),
    ...withAvailability(fakeAccountService()),
    emit: () => undefined,
    logger: silent,
  });
  const jobs = new MemoryJobsStore();
  const socketPath = join(home, 'host.sock');

  const calls: unknown[] = [];
  const sessionCalls: unknown[] = [];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let app: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let client: any;

  beforeAll(async () => {
    app = await buildControl(
      testControlDeps({
        localKey: LOCAL_KEY,
        daemon,
        jobs,
        getActivity: async (
          callerChatId,
          since,
          until,
          messagesCursor,
          limit,
          includeSessions,
          sessionsCursor,
        ) => {
          calls.push({ callerChatId, since, until, messagesCursor, limit });
          sessionCalls.push({ includeSessions, sessionsCursor });
          return {
            ...(includeSessions || sessionsCursor !== undefined
              ? {
                  chatSessions: [
                    {
                      chatId: 'c2',
                      chatName: 'bus watch',
                      hostId: 'd1',
                      folder: '/tmp/bus',
                      start: 1_000,
                      end: 2_000,
                      durationMs: 1_000,
                    },
                  ],
                  sessionsTruncated: true,
                  nextSessionsCursor: 1_001,
                }
              : {}),
            messages: [
              {
                chatId: 'c2',
                chatName: 'bus watch',
                hostId: 'd1',
                folder: '/tmp/bus',
                text: 'is it late',
                ts: 1_500,
              },
            ],
            messagesTruncated: false,
          };
        },
      }),
    );
    await app.listen({ path: socketPath });

    const server = buildPatchToolsServer({
      hostSocketPath: socketPath,
      chatId: 'caller-activity-1',
      localKey: LOCAL_KEY,
    });
    const [clientT, serverT] = InMemoryTransport.createLinkedPair();
    client = new Client({ name: 'test', version: '0.0.0' });
    await Promise.all([server.connect(serverT), client.connect(clientT)]);
  });

  afterAll(async () => {
    await client?.close();
    await app?.close();
  });

  it('forwards since/until/cursors/limit and returns the enriched shape', async () => {
    const res = (await client.callTool({
      name: 'patch_activity',
      arguments: {
        since: 1_000,
        until: 5_000,
        messagesCursor: 1_200,
        limit: 50,
      },
    })) as { content: { text: string }[]; isError?: boolean };
    expect(res.isError).toBeFalsy();
    const parsed = JSON.parse(res.content[0]!.text) as {
      messages: { chatId: string; text: string }[];
      messagesTruncated: boolean;
    };
    expect((parsed as Record<string, unknown>).chatSessions).toBeUndefined();
    expect(parsed.messages).toMatchObject([
      {
        chatId: 'c2',
        chatName: 'bus watch',
        hostId: 'd1',
        folder: '/tmp/bus',
        text: 'is it late',
        ts: 1_500,
      },
    ]);
    expect(parsed.messagesTruncated).toBe(false);
    expect(calls).toEqual([
      {
        callerChatId: 'caller-activity-1',
        since: 1_000,
        until: 5_000,
        messagesCursor: 1_200,
        limit: 50,
      },
    ]);
  });

  it('omits optional cursors/limit from the request when not given', async () => {
    calls.length = 0;
    await client.callTool({ name: 'patch_activity', arguments: { since: 0, until: 100 } });
    expect(calls).toEqual([
      {
        callerChatId: 'caller-activity-1',
        since: 0,
        until: 100,
        messagesCursor: undefined,
        limit: undefined,
      },
    ]);
  });

  it('forwards includeSessions/sessionsCursor and returns the session fields', async () => {
    calls.length = 0;
    sessionCalls.length = 0;
    const res = (await client.callTool({
      name: 'patch_activity',
      arguments: { since: 0, until: 5_000, includeSessions: true, sessionsCursor: 900 },
    })) as { content: { text: string }[]; isError?: boolean };
    expect(res.isError).toBeFalsy();
    const parsed = JSON.parse(res.content[0]!.text) as Record<string, unknown>;
    expect(parsed.chatSessions).toMatchObject([
      {
        chatId: 'c2',
        chatName: 'bus watch',
        hostId: 'd1',
        folder: '/tmp/bus',
        start: 1_000,
        end: 2_000,
        durationMs: 1_000,
      },
    ]);
    expect(parsed.sessionsTruncated).toBe(true);
    expect(parsed.nextSessionsCursor).toBe(1_001);
    expect(sessionCalls).toEqual([{ includeSessions: true, sessionsCursor: 900 }]);
  });

  it('asks for no sessions unless told to', async () => {
    sessionCalls.length = 0;
    await client.callTool({ name: 'patch_activity', arguments: { since: 0, until: 100 } });
    expect(sessionCalls).toEqual([{ includeSessions: undefined, sessionsCursor: undefined }]);
  });
});

describe('patch_search_chats — full MCP round-trip with a configured searchAccountChats', () => {
  const home = mkdtempSync(join(tmpdir(), 'patch-mcp-search-'));
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore: createMetaStore(home),
    sdkBackend: createMockSdkBackend(),
    ...withAvailability(fakeAccountService()),
    emit: () => undefined,
    logger: silent,
  });
  const socketPath = join(home, 'host.sock');
  const calls: unknown[] = [];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let app: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let client: any;

  beforeAll(async () => {
    app = await buildControl(
      testControlDeps({
        localKey: LOCAL_KEY,
        daemon,
        jobs: new MemoryJobsStore(),
        searchAccountChats: async (callerChatId, query, limit) => {
          calls.push({ callerChatId, query, limit });
          return {
            results: [{ chatId: 'c9', hostId: 'other-host', name: 'Garden', matchedIn: ['name'] }],
            truncated: false,
            chatsWithoutLog: 2,
          };
        },
      }),
    );
    await app.listen({ path: socketPath });
    const server = buildPatchToolsServer({
      hostSocketPath: socketPath,
      chatId: 'caller-search-1',
      localKey: LOCAL_KEY,
    });
    const [clientT, serverT] = InMemoryTransport.createLinkedPair();
    client = new Client({ name: 'test', version: '0.0.0' });
    await Promise.all([server.connect(serverT), client.connect(clientT)]);
  });

  afterAll(async () => {
    await client?.close();
    await app?.close();
  });

  it('forwards the query and returns the server answer', async () => {
    const res = (await client.callTool({
      name: 'patch_search_chats',
      arguments: { query: 'garden', limit: 5 },
    })) as { content: { text: string }[]; isError?: boolean };
    expect(res.isError).toBeFalsy();
    const body = JSON.parse(res.content[0]!.text) as { results: Array<Record<string, unknown>> };
    expect(body).toMatchObject({ results: [{ chatId: 'c9' }], chatsWithoutLog: 2 });
    expect(body.results[0]).not.toHaveProperty('hostId');
    expect(calls).toEqual([{ callerChatId: 'caller-search-1', query: 'garden', limit: 5 }]);
  });

  it('surfaces a server failure as an error, never an empty result', async () => {
    const bare = await buildControl(
      testControlDeps({
        localKey: LOCAL_KEY,
        daemon,
        jobs: new MemoryJobsStore(),
        searchAccountChats: async () => {
          throw new Error('server unreachable');
        },
      }),
    );
    const r = await bare.inject({
      method: 'GET',
      url: '/internal/search-chats?callerChatId=c&query=x',
      headers: { authorization: `Bearer ${LOCAL_KEY}` },
    });
    expect(r.statusCode).toBe(502);
    expect(r.json().error).toBe('search_unavailable');
    await bare.close();
  });
});

describe('timer tools — full MCP round-trip through the shared timers request', () => {
  const home = mkdtempSync(join(tmpdir(), 'patch-mcp-timer-'));
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore: createMetaStore(home),
    sdkBackend: createMockSdkBackend(),
    ...withAvailability(fakeAccountService()),
    emit: () => undefined,
    logger: silent,
  });
  const socketPath = join(home, 'host.sock');
  const asked: unknown[] = [];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let app: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let client: any;

  beforeAll(async () => {
    app = await buildControl(
      testControlDeps({
        localKey: LOCAL_KEY,
        daemon,
        jobs: new MemoryJobsStore(),
        timers: async (req) => {
          asked.push(req);
          if (req.timer === 'nope') throw new Error('No timer matches "nope".');
          return 'done';
        },
      }),
    );
    await app.listen({ path: socketPath });
    const server = buildPatchToolsServer({
      hostSocketPath: socketPath,
      chatId: 'caller-timer-1',
      localKey: LOCAL_KEY,
    });
    const [clientT, serverT] = InMemoryTransport.createLinkedPair();
    client = new Client({ name: 'test', version: '0.0.0' });
    await Promise.all([server.connect(serverT), client.connect(clientT)]);
  });

  afterAll(async () => {
    await client?.close();
    await app?.close();
  });

  const call = async (name: string, args: Record<string, unknown>) =>
    (await client.callTool({ name, arguments: args })) as {
      content: { text: string }[];
      isError?: boolean;
    };

  it('set, update, cancel and list pass the same request the voice sends', async () => {
    await call('patch_set_timer', { seconds: 600, label: 'pasta' });
    await call('patch_set_timer', { at: '2026-12-01T07:00:00Z' });
    await call('patch_update_timer', {
      timer: 'pasta',
      paused: true,
      addSeconds: 30,
      label: 'rice',
    });
    await call('patch_cancel_timer', { timer: 'rice' });
    const listed = await call('patch_list_timers', {});
    expect(JSON.parse(listed.content[0]!.text)).toEqual({ message: 'done' });
    expect(asked).toEqual([
      { action: 'set', seconds: 600, label: 'pasta' },
      { action: 'set', at: Date.parse('2026-12-01T07:00:00Z') },
      { action: 'update', timer: 'pasta', paused: true, addSeconds: 30, label: 'rice' },
      { action: 'cancel', timer: 'rice' },
      { action: 'list' },
    ]);
  });

  it('a refusal is the tool error, with the reason', async () => {
    const res = await call('patch_cancel_timer', { timer: 'nope' });
    expect(res.isError).toBe(true);
    expect(res.content[0]!.text).toContain('No timer matches');
  });

  it('a time that is not a time fails before anything is asked', async () => {
    asked.length = 0;
    const res = await call('patch_set_timer', { at: 'tea time' });
    expect(res.isError).toBe(true);
    expect(asked).toEqual([]);
  });
});

describe('screen tools — full MCP round-trip through the shared screens request', () => {
  const home = mkdtempSync(join(tmpdir(), 'patch-mcp-screen-'));
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore: createMetaStore(home),
    sdkBackend: createMockSdkBackend(),
    ...withAvailability(fakeAccountService()),
    emit: () => undefined,
    logger: silent,
  });
  const socketPath = join(home, 'host.sock');
  const asked: unknown[] = [];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let app: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let client: any;

  beforeAll(async () => {
    app = await buildControl(
      testControlDeps({
        localKey: LOCAL_KEY,
        daemon,
        jobs: new MemoryJobsStore(),
        screens: async (req) => {
          asked.push(req);
          if (req.page === 'nope') throw new Error('No page matches "nope".');
          return 'done';
        },
      }),
    );
    await app.listen({ path: socketPath });
    const server = buildPatchToolsServer({
      hostSocketPath: socketPath,
      chatId: 'caller-screen-1',
      localKey: LOCAL_KEY,
    });
    const [clientT, serverT] = InMemoryTransport.createLinkedPair();
    client = new Client({ name: 'test', version: '0.0.0' });
    await Promise.all([server.connect(serverT), client.connect(clientT)]);
  });

  afterAll(async () => {
    await client?.close();
    await app?.close();
  });

  const call = async (name: string, args: Record<string, unknown>) =>
    (await client.callTool({ name, arguments: args })) as {
      content: { text: string }[];
      isError?: boolean;
    };

  it('the TV tools pass the same tv_* request the voice sends', async () => {
    asked.length = 0;
    await call('patch_tv_status', {});
    await call('patch_tv_open', { target: 'https://youtu.be/abc' });
    await call('patch_tv_control', { command: 'seek', value: 90, tv: 'Lounge' });
    await call('patch_tv_show', { note: 'Dinner' });
    await call('patch_tv_limits', { bedtimeStart: '21:30' });
    expect(asked).toEqual([
      { action: 'tv_status' },
      { action: 'tv_open', target: 'https://youtu.be/abc' },
      { action: 'tv_control', command: 'seek', value: 90, screen: 'Lounge' },
      { action: 'tv_show', note: 'Dinner' },
      { action: 'tv_limits', bedtimeStart: '21:30' },
    ]);
    asked.length = 0; // the next test reads the list from empty
  });

  it('list, show, update and remove pass the same request the voice sends', async () => {
    await call('patch_show_on_screen', {
      screen: 'Kitchen',
      title: 'Carbonara',
      html: '<h1>Carbonara</h1>',
      fullscreen: true,
    });
    await call('patch_update_screen', { page: 'Carbonara', html: '<h1>v2</h1>' });
    await call('patch_remove_from_screen', { page: 'Carbonara' });
    const listed = await call('patch_list_screens', {});
    expect(JSON.parse(listed.content[0]!.text)).toEqual({ message: 'done' });
    expect(asked).toEqual([
      {
        action: 'show',
        screen: 'Kitchen',
        title: 'Carbonara',
        html: '<h1>Carbonara</h1>',
        fullscreen: true,
      },
      { action: 'update', page: 'Carbonara', html: '<h1>v2</h1>' },
      { action: 'remove', page: 'Carbonara' },
      { action: 'list' },
    ]);
  });

  it('card tools send the show_card, list_cards and dismiss_card requests', async () => {
    asked.length = 0;
    await call('patch_show_card', {
      text: 'Bins out tonight',
      until: '2026-12-04T22:00:00+00:00',
      screens: ['Kitchen'],
    });
    await call('patch_list_cards', {});
    await call('patch_dismiss_card', { card: 'Bins out tonight' });
    expect(asked).toEqual([
      {
        action: 'show_card',
        text: 'Bins out tonight',
        until: Date.parse('2026-12-04T22:00:00+00:00'),
        screens: ['Kitchen'],
      },
      { action: 'list_cards' },
      { action: 'dismiss_card', card: 'Bins out tonight' },
    ]);
    const bad = await call('patch_show_card', { text: 'x', until: 'bin day' });
    expect(bad.isError).toBe(true);
  });

  it('a refusal is the tool error, with the reason', async () => {
    const res = await call('patch_remove_from_screen', { page: 'nope' });
    expect(res.isError).toBe(true);
    expect(res.content[0]!.text).toContain('No page matches');
  });
});

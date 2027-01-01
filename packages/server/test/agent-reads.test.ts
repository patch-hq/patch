// `patch_peek` / `patch_history` answered by the server (spec/03 § Cross-chat
// tools): from its own record and chat status, for a chat on any host, online
// or not. No host is ever asked.

import { describe, it, expect, vi } from 'vitest';
import pino from 'pino';
import { openStore } from './records/fixture.js';
import type { WireEvent } from '@patch/wire';
import { chatHistory, peekChat, trimForAgent } from '../src/agent-reads.js';
import type { ChatSummary } from '@patch/wire';
import { registerCrossHostBridge } from '../src/cross-host.js';
import type { HostLink } from '../src/host-link.js';
import type { Registry } from '../src/registry.js';
import type { ActivityReader } from '../src/activity.js';
import { permissionsRig } from './helpers/permissions-rig.js';

const logger = pino({ level: 'silent' });
const appItems = { waitingPosts: () => [] };

const row = {
  chatId: 'c1',
  hostId: 'host-b',
  folder: '/work/c1',
  name: null,
  status: 'active',
  branches: [
    { branchId: 'c1-b0', parentBranchId: null, forkFromSeq: null, label: 'main', createdAt: 0 },
  ],
  activeBranchId: 'c1-b0',
  chatStatus: { state: 'idle' },
  statusItems: [],
  goalSet: null,
  pendingWake: null,
  backgroundTasks: null,
  runningAgents: null,
  todos: [],
  pinned: false,
  pinnedAt: null,
  snoozedUntil: null,
  lastUpdated: 0,
} as unknown as ChatSummary;

async function world(messages = 5) {
  const { store: records } = await openStore();
  const chatState = { open: async (id: string) => (id === 'c1' ? row : undefined) };
  await records.append(
    Array.from({ length: messages }, (_, seq) => ({
      type: 'chat.message',
      chatId: 'c1',
      seq,
      role: seq % 2 === 0 ? 'user' : 'assistant',
      content: `m${seq}`,
      createdAt: 1000 + seq,
    })) as WireEvent[],
  );
  return {
    records,
    chatState,
    online: new Set<string>(),
    deps: { chatState, records, appItems, subscriptions: { ofChat: () => [] } },
  };
}

describe('a patch_agent subagent', () => {
  it('is read like any chat, and says whose it is', async () => {
    const w = await world();
    const kid = { ...row, chatId: 'kid', subagentOf: 'c1' } as ChatSummary;
    const chatState = { open: async (id: string) => (id === 'kid' ? kid : undefined) };
    await w.records.append([
      {
        type: 'chat.message',
        chatId: 'kid',
        seq: 0,
        role: 'assistant',
        content: 'ok',
        createdAt: 2000,
      } as WireEvent,
    ]);
    const deps = { ...w.deps, chatState };
    const peek = await peekChat(deps, 'kid');
    expect(peek.ok && peek.result.chat_state).toMatchObject({
      chatId: 'kid',
      subagentOf: 'c1',
      lastMessage: 'ok',
    });
    expect((await chatHistory(deps, 'kid')).ok).toBe(true);
  });
});

describe('peekChat', () => {
  it('returns the server status and the latest entries for a chat whose host is offline', async () => {
    const w = await world();
    const out = await peekChat(w.deps, 'c1', 2);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.result.chat_state).toMatchObject({
      chatId: 'c1',
      folder: '/work/c1',
      status: 'active',
      lastMessage: 'm3',
      eventCount: 5,
    });
    expect(out.result.chat_state.chatStatus).toMatchObject({ state: 'idle' });
    expect(out.result.chat_state.inFlight).toMatchObject({ wake: null, goal: null });
    // The latest messages from the whole track, not just the returned slice.
    expect(out.result.chat_state.lastMessages).toEqual([
      { role: 'user', sender: { kind: 'person' }, content: 'm0', seq: 0, ts: 1000 },
      { role: 'assistant', sender: { kind: 'agent' }, content: 'm1', seq: 1, ts: 1001 },
      { role: 'user', sender: { kind: 'person' }, content: 'm2', seq: 2, ts: 1002 },
      { role: 'assistant', sender: { kind: 'agent' }, content: 'm3', seq: 3, ts: 1003 },
      { role: 'user', sender: { kind: 'person' }, content: 'm4', seq: 4, ts: 1004 },
    ]);
    expect('activity' in out.result.chat_state).toBe(false);
    expect(out.result.events.map((e) => (e as { content: string }).content)).toEqual(['m3', 'm4']);
    expect(out.result.truncated).toBe(true);
  });

  it('keeps only the latest 20 messages', async () => {
    const w = await world(30);
    const out = await peekChat(w.deps, 'c1', 1);
    const last = out.ok ? (out.result.chat_state.lastMessages as { seq: number }[]) : [];
    expect(last).toHaveLength(20);
    expect(last[0]!.seq).toBe(10);
    expect(last.at(-1)!.seq).toBe(29);
  });

  it('says not truncated when the whole record fits', async () => {
    const w = await world(3);
    const out = await peekChat(w.deps, 'c1');
    expect(out.ok && out.result.truncated).toBe(false);
  });

  it('refuses a chat the server does not know', async () => {
    const w = await world();
    expect(await peekChat(w.deps, 'nope')).toEqual({
      ok: false,
      error: { code: 'chat_not_found', message: 'no such chat: nope' },
    });
  });
});

describe('who said each message', () => {
  it('is on every message of a peek and a history page, and on nothing else', async () => {
    const w = await world(1);
    const from = { chatId: 'c2', title: 'Release notes' };
    const line = { type: 'trigger', source: 'watch', detail: 'CI passed', body: 'x' };
    const user = { type: 'chat.message', chatId: 'c1', role: 'user', origin: 'machine' };
    await w.records.append([
      { ...user, seq: 1, content: 'ready', from },
      { ...user, seq: 2, content: '[watch] CI passed', line },
      { type: 'chat.note', chatId: 'c1', seq: 3, label: 'Goal set', text: 'x' },
    ] as WireEvent[]);
    const senders = [
      { kind: 'person' },
      { kind: 'chat', ...from },
      { kind: 'patch', source: 'watch', detail: 'CI passed' },
    ];
    const said = (list: unknown[]) => list.map((e) => (e as { sender?: unknown }).sender);
    const peek = await peekChat(w.deps, 'c1');
    const page = await chatHistory(w.deps, 'c1');
    if (!peek.ok || !page.ok) throw new Error('refused');
    expect(said(peek.result.chat_state.lastMessages as unknown[])).toEqual(senders);
    expect(said(peek.result.events)).toEqual([...senders, undefined]);
    expect(said(page.result.events)).toEqual([...senders, undefined]);
  });
});

describe('chatHistory', () => {
  it('pages forward from a seq, with nextFromSeq while more remain', async () => {
    const w = await world();
    const first = await chatHistory(w.deps, 'c1', undefined, 2);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.result.events.map((e) => (e as { seq: number }).seq)).toEqual([0, 1]);
    expect(first.result.nextFromSeq).toBe(2);
    const last = await chatHistory(w.deps, 'c1', 4, 2);
    expect(last.ok && last.result.events.map((e) => (e as { seq: number }).seq)).toEqual([4]);
    expect(last.ok && last.result.nextFromSeq).toBeUndefined();
  });

  it('clamps the limit to 200 rather than refusing', async () => {
    const w = await world(250);
    const out = await chatHistory(w.deps, 'c1', 0, 5000);
    expect(out.ok && out.result.events).toHaveLength(200);
  });
});

describe('trimForAgent', () => {
  it('replaces base64 images and truncates huge strings', async () => {
    const out = trimForAgent({
      a: {
        type: 'image',
        source: { type: 'base64', data: 'x'.repeat(100), media_type: 'image/png' },
      },
      b: 'y'.repeat(9000),
    });
    expect(out.a).toEqual({ type: 'image', omitted: '[image/png omitted, 100 base64 chars]' });
    expect(out.b).toMatch(/…\[truncated 1000 chars\]$/);
  });

  it('keeps a context capture as an entry without its items', () => {
    const capture = {
      type: 'chat.context',
      seq: 3,
      hash: 'h',
      manifest: { provider: 'claude', capturedAt: 5, items: Array(100).fill({ kind: 'tool' }) },
    };
    expect(trimForAgent([capture])).toEqual([
      {
        ...capture,
        manifest: { provider: 'claude', capturedAt: 5, items: '[100 items omitted]' },
      },
    ]);
  });
});

describe('the cross-host bridge answers peek/history itself', () => {
  async function bridge() {
    const w = await world();
    const sent: { hostId: string; event: WireEvent }[] = [];
    let handler: ((e: WireEvent, from: string | null) => void) | undefined;
    const hostLink = {
      sendTo: (hostId: string, _s: string, event: WireEvent) => sent.push({ hostId, event }),
      isOnline: (id: string) => w.online.has(id),
      onHostStatus: () => () => {},
      onEvent: (h: (e: WireEvent, from: string | null) => void) => {
        handler = h;
        return () => undefined;
      },
    } as unknown as HostLink;
    registerCrossHostBridge({
      logger,
      hostLink,
      chatState: w.chatState,
      records: w.records,
      appItems,
      subscriptions: { ofChat: () => [] },
      registry: { isRegisteredHost: () => true } as unknown as Registry,
      activity: {} as ActivityReader,
      permissions: permissionsRig((id) => w.chatState.open(id)).permissions,
    } as never);
    return {
      sent,
      feed: (e: WireEvent, from: string | null) => handler?.(e, from),
    };
  }

  it('answers the asking host, never relaying to the owner (which is offline here)', async () => {
    const b = await bridge();
    b.feed(
      {
        type: 'patch.peek.request',
        sourceChatId: 'cli',
        targetChatId: 'c1',
        requestId: 'r1',
        limit: 1,
      } as WireEvent,
      'host-a',
    );
    await vi.waitFor(() => expect(b.sent).toHaveLength(1));
    expect(b.sent[0]!.hostId).toBe('host-a');
    expect(b.sent[0]!.event).toMatchObject({
      type: 'patch.peek.response',
      requestId: 'r1',
      ok: true,
      result: { truncated: true, chat_state: { chatId: 'c1' } },
    });
  });

  it('answers patch_history the same way, and refuses an unknown chat', async () => {
    const b = await bridge();
    b.feed(
      {
        type: 'patch.history.request',
        sourceChatId: 'cli',
        targetChatId: 'c1',
        requestId: 'h1',
        fromSeq: 3,
      } as WireEvent,
      'host-a',
    );
    b.feed(
      {
        type: 'patch.history.request',
        sourceChatId: 'cli',
        targetChatId: 'missing',
        requestId: 'h2',
      } as WireEvent,
      'host-a',
    );
    await vi.waitFor(() => expect(b.sent).toHaveLength(2));
    const reply = (id: string) =>
      b.sent.find((s) => (s.event as { requestId?: string }).requestId === id)!.event;
    expect(reply('h1')).toMatchObject({
      type: 'patch.history.response',
      requestId: 'h1',
      ok: true,
      result: { events: [{ seq: 3 }, { seq: 4 }] },
    });
    expect(reply('h2')).toMatchObject({
      type: 'patch.history.response',
      requestId: 'h2',
      ok: false,
      error: { code: 'chat_not_found' },
    });
  });

  it('does not answer an older host’s audit record (no requestId)', async () => {
    const b = await bridge();
    b.feed(
      { type: 'patch.peek.request', sourceChatId: 'cli', targetChatId: 'c1' } as WireEvent,
      'host-a',
    );
    expect(b.sent).toEqual([]);
  });
});

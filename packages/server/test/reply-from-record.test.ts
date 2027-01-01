// The reply to one delivered message, read from the server's record
// (`patch.reply.request`, spec/03 § Cross-chat tools). The Manager call waits on
// it for a chat on any host: the asking host and the chat's host differ here.

import { accessAll } from './helpers/access-body.js';
import { goalSet } from './support/goal-set.js';
import { describe, it, expect, vi } from 'vitest';
import pino from 'pino';
import type { SensitiveActionsMode, WireEvent } from '@patch/wire';
import { replyAfter, replyFromRecord } from '../src/reply-from-record.js';
import { peekChat } from '../src/agent-reads.js';
import type { ChatSummary } from '@patch/wire';
import { openStore } from './records/fixture.js';
import { registerCrossHostBridge } from '../src/cross-host.js';
import type { HostLink } from '../src/host-link.js';
import type { Registry } from '../src/registry.js';
import type { ActivityReader } from '../src/activity.js';
import { permissionsRig } from './helpers/permissions-rig.js';

const logger = pino({ level: 'silent' });

const msg = (seq: number, role: 'user' | 'assistant', content: string, localId?: string) =>
  ({
    type: 'chat.message',
    chatId: 'c-laptop',
    seq,
    role,
    content,
    createdAt: 1000 + seq,
    ...(localId !== undefined ? { localId } : {}),
  }) as WireEvent;

const turn = (
  kind: 'started' | 'ended',
  turnId: string,
  seq: number,
  outcome: 'completed' | 'failed' = 'completed',
) =>
  (kind === 'started'
    ? { type: 'chat.turn_started', chatId: 'c-laptop', turnId, seq, at: seq }
    : {
        type: 'chat.turn_ended',
        chatId: 'c-laptop',
        turnId,
        seq,
        at: seq,
        outcome,
        ...(outcome === 'failed' ? { error: { code: 'sdk_error', message: 'rate limited' } } : {}),
      }) as WireEvent;

const take = (records: { append: (e: WireEvent[]) => Promise<unknown> }, ...events: WireEvent[]) =>
  records.append(events);

describe('replyFromRecord', () => {
  it('waits until the message is in the record and its turn has ended', async () => {
    const { store } = await openStore();
    expect(await replyFromRecord(store, 'c-laptop', 'L1')).toEqual({ state: 'waiting' });
    await take(store, turn('started', 't1', -1), msg(0, 'user', 'run the tests', 'L1'));
    await take(store, msg(1, 'assistant', 'Running them now.'));
    expect(await replyFromRecord(store, 'c-laptop', 'L1')).toEqual({ state: 'waiting' });
    await take(store, msg(2, 'assistant', 'All 212 pass.'), turn('ended', 't1', 2));
    expect(await replyFromRecord(store, 'c-laptop', 'L1')).toEqual({
      state: 'answered',
      text: 'Running them now.\nAll 212 pass.',
    });
  });

  it('a chat busy when the message came: only what it said after taking it is the reply', async () => {
    const { store } = await openStore();
    await take(
      store,
      turn('started', 't0', -1),
      msg(0, 'user', 'earlier work'),
      msg(1, 'assistant', 'the earlier answer'),
      turn('ended', 't0', 1),
      turn('started', 't1', 1),
      msg(2, 'user', 'run the tests', 'L1'),
      msg(3, 'assistant', '[voice • phone] on it'),
      msg(4, 'assistant', 'All 212 pass.'),
      turn('ended', 't1', 4),
      msg(5, 'assistant', 'a later turn'),
    );
    expect(await replyFromRecord(store, 'c-laptop', 'L1')).toEqual({
      state: 'answered',
      text: 'All 212 pass.',
    });
  });

  it('reads a long turn a page at a time', async () => {
    const { store } = await openStore();
    const said = Array.from({ length: 450 }, (_, i) => msg(i + 1, 'assistant', `part ${i}`));
    await take(store, turn('started', 't1', -1), msg(0, 'user', 'go', 'L1'), ...said);
    await take(store, turn('ended', 't1', 450));
    const reply = await replyAfter(store, 'c-laptop', 0);
    expect(reply.state === 'answered' && reply.text.split('\n')).toHaveLength(450);
  });

  it('a failed turn is a failure', async () => {
    const { store } = await openStore();
    await take(store, msg(0, 'user', 'x', 'L1'), turn('ended', 't1', 0, 'failed'));
    expect(await replyFromRecord(store, 'c-laptop', 'L1')).toEqual({
      state: 'failed',
      message: 'rate limited',
    });
  });

  it('an error naming the message is a failure', async () => {
    const { store } = await openStore();
    await take(store, msg(0, 'user', 'x', 'L1'), {
      type: 'chat.error',
      chatId: 'c-laptop',
      seq: 1,
      causeSeq: 0,
      error: { code: 'sdk_error', message: 'not signed in' },
    } as WireEvent);
    expect(await replyFromRecord(store, 'c-laptop', 'L1')).toEqual({
      state: 'failed',
      message: 'not signed in',
    });
  });
});

async function world(mode: SensitiveActionsMode = 'always') {
  const { store: records } = await openStore();
  // The chat lives on host-b; the Manager asking is on host-a.
  const chat = { chatId: 'c-laptop', hostId: 'host-b', folder: '/work/build' } as ChatSummary;
  const asking = (chatId: string) => ({ chatId, hostId: 'host-a', name: chatId }) as ChatSummary;
  const chats = new Map([
    ['c-laptop', chat],
    ['manager', asking('manager')],
    ['other', asking('other')],
  ]);
  const chatState = { open: async (id: string) => chats.get(id) };
  const rig = permissionsRig((id) => chatState.open(id), mode);
  const sent: { hostId: string; event: WireEvent }[] = [];
  const handlers: ((e: WireEvent, from: string | null) => void)[] = [];
  const onEvent = (e: WireEvent, from: string) => handlers.forEach((h) => h(e, from));
  let onHostStatus: ((id: string, s: 'online' | 'offline') => void) | undefined;
  const hostLink = {
    sendTo: (hostId: string, _s: string, event: WireEvent) => sent.push({ hostId, event }),
    isOnline: () => true,
    onHostStatus: (h: typeof onHostStatus) => {
      onHostStatus = h;
      return () => undefined;
    },
    onEvent: (h: (typeof handlers)[number]) => {
      handlers.push(h);
      return () => undefined;
    },
  } as unknown as HostLink;
  registerCrossHostBridge({
    logger,
    hostLink,
    chatState,
    records,
    subscriptions: { ofChat: () => [] },
    registry: { isRegisteredHost: () => true } as unknown as Registry,
    activity: {} as ActivityReader,
    permissions: rig.permissions,
  } as never);
  const fromHostB = (e: WireEvent) => records.append([e]);
  const ask = (
    requestId: string,
    localId: string,
    targetChatId = 'c-laptop',
    sourceChatId = 'cli',
    from = 'host-a',
  ) =>
    onEvent(
      {
        type: 'patch.reply.request',
        requestId,
        sourceChatId,
        targetChatId,
        localId,
      } as WireEvent,
      from,
    );
  const tick = () => new Promise((r) => setTimeout(r, 50));
  /** `manager` sends the chat a message, and its host answers whether it took it. */
  const send = async (localId: string, ok = true) => {
    onEvent(
      {
        type: 'patch.send_to',
        requestId: `s-${localId}`,
        sourceChatId: 'manager',
        targetChatId: 'c-laptop',
        message: 'run the tests',
        localId,
        revealTarget: true,
      },
      'host-a',
    );
    await vi.waitFor(() => expect(sent.at(-1)?.hostId).toBe('host-b'));
    onEvent(
      {
        type: 'patch.send_to.response',
        requestId: `s-${localId}`,
        sourceChatId: 'manager',
        targetChatId: 'c-laptop',
        ok,
        ...(ok ? {} : { error: { code: 'sdk_error', message: 'no' } }),
      },
      'host-b',
    );
    sent.length = 0;
  };
  const setMode = (next: SensitiveActionsMode) => {
    rig.state.access = accessAll(next).agentAccess;
  };
  return { sent, fromHostB, ask, send, setMode, tick, offline: onHostStatus! };
}

describe('the cross-host bridge answers patch.reply.request from its record', () => {
  it('a reply already in the record is answered at once, to the asking host', async () => {
    const w = await world();
    await w.fromHostB(msg(0, 'user', 'run the tests', 'L1'));
    await w.fromHostB(msg(1, 'assistant', 'All 212 pass.'));
    await w.fromHostB(turn('ended', 't1', 1));
    w.ask('r1', 'L1');
    await vi.waitFor(() => expect(w.sent).toHaveLength(1));
    expect(w.sent).toEqual([
      {
        hostId: 'host-a',
        event: {
          type: 'patch.reply.response',
          requestId: 'r1',
          sourceChatId: 'cli',
          targetChatId: 'c-laptop',
          ok: true,
          result: { text: 'All 212 pass.' },
        },
      },
    ]);
  });

  it('a reply still to come is pushed back when the chat host reports the turn ending', async () => {
    const w = await world();
    w.ask('r1', 'L1');
    await w.tick();
    await w.fromHostB(msg(0, 'user', 'run the tests', 'L1'));
    await w.fromHostB(msg(1, 'assistant', 'All 212 pass.'));
    await w.tick();
    expect(w.sent).toEqual([]);
    await w.fromHostB(turn('ended', 't1', 1));
    await vi.waitFor(() => expect(w.sent).toHaveLength(1));
    expect(w.sent[0]).toMatchObject({
      hostId: 'host-a',
      event: { type: 'patch.reply.response', requestId: 'r1', ok: true },
    });
    expect((w.sent[0]!.event as { result: { text: string } }).result.text).toBe('All 212 pass.');
    // Answered once.
    await w.fromHostB(msg(2, 'assistant', 'more'));
    await w.tick();
    expect(w.sent).toHaveLength(1);
  });

  it('a failed turn comes back as a failure', async () => {
    const w = await world();
    w.ask('r1', 'L1');
    await w.tick();
    await w.fromHostB(msg(0, 'user', 'x', 'L1'));
    await w.fromHostB(turn('ended', 't1', 0, 'failed'));
    await vi.waitFor(() => expect(w.sent).toHaveLength(1));
    expect(w.sent[0]!.event).toMatchObject({
      type: 'patch.reply.response',
      ok: false,
      error: { message: 'rate limited' },
    });
  });

  it('a chat the server does not know is refused at once', async () => {
    const w = await world();
    w.ask('r1', 'L1', 'nope');
    await vi.waitFor(() => expect(w.sent).toHaveLength(1));
    expect(w.sent[0]!.event).toMatchObject({
      type: 'patch.reply.response',
      requestId: 'r1',
      ok: false,
      error: { code: 'chat_not_found' },
    });
  });

  it('an asking host that goes offline is forgotten: nothing is sent to it later', async () => {
    const w = await world();
    w.ask('r1', 'L1');
    await w.tick();
    w.offline('host-a', 'offline');
    await w.fromHostB(msg(0, 'user', 'x', 'L1'));
    await w.fromHostB(turn('ended', 't1', 0));
    await w.tick();
    expect(w.sent).toEqual([]);
  });
});

describe('a reply an agent asks for', () => {
  type World = Awaited<ReturnType<typeof world>>;
  const FROM = { from: { chatId: 'manager', title: 'manager' } };
  const put = async (w: World, from: object) => {
    await w.fromHostB({ ...msg(0, 'user', 'run the tests', 'L1'), ...from } as WireEvent);
    await w.fromHostB(msg(1, 'assistant', 'All 212 pass.'));
    await w.fromHostB(turn('ended', 't1', 1));
  };
  const answerOf = async (w: World) => {
    await vi.waitFor(() => expect(w.sent).toHaveLength(1));
    return w.sent[0]!.event;
  };
  const text = { ok: true, result: { text: 'All 212 pass.' } };
  const card = { ok: false, access: { error: 'approval_required' } };

  it('to a message it sent, still waiting behind a turn: no card, answered when it comes', async () => {
    const w = await world();
    await w.send('L1');
    w.setMode('ask');
    w.ask('r1', 'L1', 'c-laptop', 'manager');
    await w.tick();
    expect(w.sent).toEqual([]);
    await put(w, FROM);
    expect(await answerOf(w)).toMatchObject(text);
  });

  it('to a message the record says it sent: no card', async () => {
    const w = await world('ask');
    await put(w, FROM);
    w.ask('r1', 'L1', 'c-laptop', 'manager');
    expect(await answerOf(w)).toMatchObject(text);
  });

  it('to a message somebody else sent, or the server has none of: asks', async () => {
    for (const [localId, from] of [
      ['L1', {}],
      ['L1', { from: { chatId: 'other', title: null } }],
      ['L-unknown', FROM],
    ] as const) {
      const w = await world('ask');
      await put(w, from);
      w.ask('r1', localId, 'c-laptop', 'manager');
      expect(await answerOf(w)).toMatchObject(card);
    }
  });

  it('to a message its target refused: asks', async () => {
    const w = await world();
    await w.send('L1', false);
    w.setMode('ask');
    w.ask('r1', 'L1', 'c-laptop', 'manager');
    expect(await answerOf(w)).toMatchObject(card);
  });

  it('by another chat, to a message this one sent: asks', async () => {
    const w = await world('ask');
    await put(w, FROM);
    w.ask('r1', 'L1', 'c-laptop', 'other');
    expect(await answerOf(w)).toMatchObject(card);
  });

  it('in the name of a chat its host does not hold: refused', async () => {
    const w = await world('ask');
    await put(w, FROM);
    w.ask('r1', 'L1', 'c-laptop', 'manager', 'host-z');
    expect(await answerOf(w)).toMatchObject({
      ok: false,
      access: { error: 'never_for_agents' },
    });
  });

  it('to a message sent under an id somebody else had used: never the reply to theirs', async () => {
    const w = await world();
    await put(w, {});
    await w.send('L1');
    w.setMode('ask');
    w.ask('r1', 'L1', 'c-laptop', 'manager');
    await w.tick();
    expect(w.sent).toEqual([]);
  });
});

describe('patch_peek carries where a chat says it stands', () => {
  it('its status line, goals and to-dos, for a chat on any host', async () => {
    const { store: records } = await openStore();
    const row = {
      chatId: 'c-laptop',
      hostId: 'host-b',
      folder: '/work/build',
      branches: [
        {
          branchId: 'c-laptop-b0',
          parentBranchId: null,
          forkFromSeq: null,
          label: 'main',
          createdAt: 0,
        },
      ],
      activeBranchId: 'c-laptop-b0',
      statusSummary: 'Tests green',
      goalSet: goalSet(),
      todos: [{ text: 'tag the release', status: 'pending' }],
    } as unknown as ChatSummary;
    await records.append([msg(0, 'assistant', 'All 212 pass.')]);
    const out = await peekChat(
      {
        chatState: { open: async () => row },
        records,
        appItems: { waitingPosts: () => [] },
        subscriptions: { ofChat: () => [] },
      },
      'c-laptop',
      1,
    );
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.result.chat_state).toMatchObject({
      statusSummary: 'Tests green',
      goalSet: goalSet(),
      todos: [{ text: 'tag the release', status: 'pending' }],
      lastMessages: [{ role: 'assistant', content: 'All 212 pass.' }],
    });
  });
});

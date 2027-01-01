import { DEFAULT_VOICE_RELAY_HANDOFF_ANSWER, DEFAULT_VOICE_RELAY_UNPROMPTED } from '@patch/wire';
// spec/07 § Keeping voice and text as one conversation / § Call cost — the
// glue between open voice sessions and their chats, against a real chat
// host (mock SDK backend, real history log).

import { serverAsksRig } from './helpers/server-asks.js';
import { beforeEach, describe, it, expect, vi } from 'vitest';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import pino from 'pino';
import type { CallRecord, WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { createMetaStore } from '../src/meta.js';
import { createClaudeSessionProbe } from '../src/history.js';
import { createRemoteHost } from '../src/link/remoteHost.js';
import { createChatVoice } from '../src/audio/chatVoice.js';
import { createVoiceReplyBridge } from '../src/audio/replyBridge.js';
import { createVoiceLedger } from '../src/audio/voiceLedger.js';
import type { VoiceSessionLike } from '../src/audio/voice-session-like.js';
import type { SessionInit } from '../src/audio/session.js';
import { createChatLookup, type ChatEntry } from '../src/audio/chatLookup.js';
import { costDirectCall, ZERO_TOKENS, type RealCharge } from '../src/audio/voiceCost.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';
import { CallRegistry } from '../src/calls/callRegistry.js';
import { RemoteRelayError } from '../src/remote-relay.js';
import { testGate } from './helpers/gate.js';
import { withSessions } from './support/sessions.js';
import { defaultRelay } from './helpers/defaultRelay.js';

const silent = pino({ level: 'silent' });

function setup(
  extra: {
    lookupRealCharge?: (id: string) => Promise<RealCharge>;
    isDirectCall?: (chatId: string) => boolean;
    callOpen?: (callId: string) => boolean;
    callFromPreviousRun?: (callId: string) => boolean;
    directCallOn?: (chatId: string) => string | undefined;
    gate?: ReturnType<typeof testGate>;
    related?: () => boolean;
    isRestricted?: () => boolean;
    callRefusal?: () => string | null;
    endDirectCall?: (callId: string) => void;
    endOpenCall?: (chatId: string, goodbye?: string) => Promise<boolean>;
  } = {},
) {
  const home = mkdtempSync(join(tmpdir(), 'patch-chatvoice-'));
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-chatvoice-folder-')));
  const events: WireEvent[] = [];
  let id = 0;
  let release: () => void = () => undefined;
  let turnGate: Promise<void> = Promise.resolve();
  const holdTurns = (): void => {
    turnGate = new Promise((r) => {
      release = r;
    });
  };
  // `emit` routes every wire event through the glue, as main() does.
  let observe: (e: WireEvent) => void = () => undefined;
  let drawnStarted: (chatId: string, localId: string) => void = () => undefined;
  let spokenInCall: (chatId: string) => boolean = () => false;
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore: createMetaStore(home),
    sdkBackend: withSessions({
      run: async function* (args: { prompt?: unknown }) {
        // A turn asked to show progress writes a message mid-turn before its final one.
        if (JSON.stringify(args.prompt ?? '').includes('with progress')) {
          yield { type: 'assistant' as const, content: 'working on it', sessionId: 'S1' };
        }
        const long = JSON.stringify(args.prompt ?? '').includes('a long answer');
        yield {
          type: 'assistant' as const,
          content: long ? 'long answer '.repeat(1000).trim() : 'agent says hi',
          sessionId: 'S1',
        };
        await turnGate;
        yield {
          type: 'result' as const,
          sessionId: 'S1',
          raw: { type: 'result', total_cost_usd: 0.2 },
        };
      },
    }),
    ...withAvailability(fakeAccountService()),
    emit: (e) => {
      events.push(e);
      observe(e);
    },
    logger: silent,
    now: () => Date.UTC(2026, 9, 4, 12),
    generateChatId: () => `chat-${++id}`,
    onDrawnTurnStarted: (chatId, localId) => drawnStarted(chatId, localId),
    // As daemonHost wires it: the settling state reads the glue's account of the turn.
    turnSpokenInCall: (chatId) => spokenInCall(chatId),
    sessionProbe: createClaudeSessionProbe({
      sessionStoreRoot: mkdtempSync(join(tmpdir(), 'patch-chatvoice-claude-')),
    }),
  });
  const open: VoiceSessionLike[] = [];
  const ledger = createVoiceLedger(join(home, 'voice-usage.jsonl'));
  const onCosted = vi.fn();
  const byId = new Map<string, VoiceSessionLike>();
  const startMessages = vi.fn(() => 10);
  const retargeted: Array<[string, string]> = [];
  const listing: ChatEntry[] = [];
  const listed = async (_caller: string, scope: 'all' | 'open') =>
    listing.filter((c) => scope === 'all' || c.status !== 'archived');
  const peekChat = vi.fn(async (chatId: string, _caller: string) => ({
    chatId,
    statusSummary: `status of ${chatId}`,
    goal: null,
    todos: [],
    lastMessages: [{ role: 'assistant', content: `last words in ${chatId}` }],
  }));
  // send_to_chat: delivery and the reply are the server-routed pair the host wires.
  const replies = new Map<string, { resolve: (s: string) => void; reject: (e: Error) => void }>();
  const deliver = vi.fn(
    async (_req: {
      callerChatId: string;
      chatId: string;
      message: string;
      localId: string;
      holdIfOffline?: boolean;
    }): Promise<{ held?: { hostName: string } }> => ({}),
  );
  const awaitReply = vi.fn(
    ({ chatId }: { callerChatId: string; chatId: string; localId: string }) =>
      new Promise<string>((resolve, reject) => replies.set(chatId, { resolve, reject })),
  );
  const calls = new CallRegistry({
    store: { load: () => [], save: () => undefined },
    logger: silent,
    lines: { close: () => undefined, has: () => true, unspoken: () => '' },
    emit: () => undefined,
  });
  /** Put an open call on a chat; an agent call carries `sessionId`, a direct one has none here. */
  const openCall = (callId: string, chatId: string, sessionId: string | null): void => {
    const surface = { surfaceId: 'web', surfaceKind: 'web' };
    const kind = sessionId === null ? 'direct' : 'agent';
    calls.take(
      {
        callId,
        kind,
        chatId,
        state: 'connecting',
        ...surface,
        sessionId: null,
        startedAt: 1,
        rev: 1,
      },
      chatId,
    );
    if (sessionId !== null) calls.dial({ callId, sessionId, chatId, ...surface });
  };
  const nameOf = (chatId: string): string =>
    listing.find((c) => c.chatId === chatId)?.name ?? chatId;
  // The server's part of a move: it finds the call, and asks the target chat's host to take it.
  const switchCall = vi.fn(
    async (req: { fromChatId: string; targetChatId: string; message?: string }) => {
      const record = calls.snapshot().find((r) => r.chatId === req.fromChatId);
      if (record === undefined) return {};
      if (!daemon.chatState.has(req.targetChatId)) {
        throw new RemoteRelayError(
          'host_not_registered',
          'laptop is offline, so the call stays where it is.',
        );
      }
      await glue.takeCall({
        type: 'call.take',
        requestId: 'r',
        record,
        chatId: req.targetChatId,
        fromName: nameOf(req.fromChatId),
        toName: nameOf(req.targetChatId),
        ...(req.message !== undefined ? { message: req.message } : {}),
      });
      return { callId: record.callId };
    },
  );
  const glue = createChatVoice({
    switchCall,
    records: calls,
    callOfSession: (id) => calls.snapshot().find((r) => r.sessionId === id)?.callId,
    replies: createVoiceReplyBridge(),
    relayInstructions: () => relay,
    daemon,
    sessionsOnChat: (chatId) => open.filter((s) => s.getCurrentChatId() === chatId),
    isDirectCall: () => false,
    sessionById: (sessionId) => byId.get(sessionId),
    openCallIdsOn: (chatId) =>
      [...byId].filter(([, s]) => s.getCurrentChatId() === chatId).map(([id]) => id),
    ...(extra.callOpen !== undefined ? { callOpen: extra.callOpen } : {}),
    ...(extra.callFromPreviousRun !== undefined
      ? { callFromPreviousRun: extra.callFromPreviousRun }
      : {}),
    startMessages,
    lookup: createChatLookup({
      listChats: listed,
      chatsUnasked: listed,
      peekChat,
    }),
    deliver,
    awaitReply,
    isLocal: (chatId) => daemon.chatState.has(chatId),
    isRestricted: (chatId) => daemon.permissionMode.restrictedNow(chatId),
    related: () => true,
    gate: testGate(),
    retargetCall: (sessionId, chatId) => retargeted.push([sessionId, chatId]),
    ledger,
    logger: silent,
    onCosted,
    ...extra,
    // The host's clock, so ages read from the record and from events agree.
    now: () => Date.UTC(2026, 9, 4, 12),
  });
  observe = (e) => glue.observe(e);
  drawnStarted = (chatId, localId) => glue.handoffStarted({ chatId, handoffId: localId });
  spokenInCall = (chatId) => glue.turnSpokenInCall(chatId);
  return {
    daemon,
    events,
    folder,
    glue,
    open,
    ledger,
    onCosted,
    holdTurns,
    releaseTurns: () => release(),
    byId,
    startMessages,
    retargeted,
    listing,
    peekChat,
    deliver,
    awaitReply,
    replies,
    calls,
    openCall,
    switchCall,
  };
}

function fakeSession(chatId: string, says = true) {
  const pushed: Array<{ text: string; settled: boolean; afterHangup?: string }> = [];
  let current = chatId;
  const session = {
    getCurrentChatId: () => current,
    setFocus: (id: string) => (current = id),
    pushMessage: (text: string, opts?: { handoffSettled?: boolean; afterHangup?: string }) => {
      pushed.push({
        text,
        settled: opts?.handoffSettled === true,
        ...(opts?.afterHangup !== undefined ? { afterHangup: opts.afterHangup } : {}),
      });
      return says;
    },
  } as unknown as VoiceSessionLike;
  return { session, pushed };
}

const source = { kind: 'voice-app' as const, surfaceKind: 'desktop' as const, sessionId: 'sess-1' };

const init = (chatId: string): SessionInit => ({
  sessionId: 'sess-1',
  accountId: 'a',
  surfaceId: 's',
  surfaceKind: 'desktop',
  chatId,
  role: 'voice-call',
});

const handoffs = (events: WireEvent[]) =>
  events.filter(
    (e): e is Extract<WireEvent, { type: 'chat.voice_handoff' }> => e.type === 'chat.voice_handoff',
  );

const messages = (events: WireEvent[]) =>
  events.filter(
    (e): e is Extract<WireEvent, { type: 'chat.message' }> => e.type === 'chat.message',
  );

const messagesOn = (events: WireEvent[], chatId: string): string[] =>
  messages(events)
    .filter((m) => m.chatId === chatId)
    .map((m) => m.content);

let relay = defaultRelay();

describe('chat voice glue', () => {
  beforeEach(() => {
    relay = defaultRelay();
  });

  it('a fast voice exchange lands in the chat tagged with its surface, the reply streamed', async () => {
    const { daemon, events, folder, glue } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    events.length = 0;
    const tl = glue.makeTimeline(init(chatId));
    const user = tl.beginTurn(chatId, 'user');
    user.set('what is');
    user.set('what is a nebula');
    user.finish();
    const reply = tl.beginTurn(chatId, 'assistant');
    reply.set('A cloud');
    reply.set('A cloud of gas.\n\nIt glows.');
    reply.finish();

    const said = messages(events).map((m) => [m.role, m.seq, m.content]);
    // The user's words are one message from their first words too, grown in place.
    const userMsgs = said.filter((m) => m[0] === 'user');
    expect(new Set(userMsgs.map((m) => m[1])).size).toBe(1);
    expect(userMsgs[0]![2]).toBe('[voice • desktop] what is');
    expect(userMsgs.at(-1)![2]).toBe('[voice • desktop] what is a nebula');
    // One message from the first word, rewritten in place: same seq every time,
    // paragraph break kept.
    const replySeqs = new Set(said.filter((m) => m[0] === 'assistant').map((m) => m[1]));
    expect(replySeqs.size).toBe(1);
    expect(said.at(-1)![2]).toBe('[voice • desktop] A cloud of gas.\n\nIt glows.');
  });

  it('a reply carries the words not yet said beside what was said, and drops them once said', async () => {
    const { daemon, events, folder, glue } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    events.length = 0;
    const reply = glue.makeTimeline(init(chatId)).beginTurn(chatId, 'assistant');
    // Nothing said yet: the whole reply waits, greyed.
    reply.set('', ' A cloud of gas.');
    reply.set('A cloud', ' of gas.');
    await new Promise((r) => setTimeout(r, 400));
    reply.set('A cloud of gas.');
    reply.finish();
    const mine = messages(events).filter((m) => m.role === 'assistant');
    expect(mine.map((m) => [m.content, m.unspoken])).toEqual([
      ['[voice • desktop] ', 'A cloud of gas.'],
      ['[voice • desktop] A cloud', ' of gas.'],
      ['[voice • desktop] A cloud of gas.', undefined],
    ]);
    expect(new Set(mine.map((m) => m.seq)).size).toBe(1);
  });

  it('waiting approvals: those of the chat, oldest first, without questions; an answer settles the one it names', async () => {
    const { daemon, folder, glue } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    expect(glue.link.waitingApprovals(chatId)).toEqual([]);
    const first = daemon.permissions.inject(chatId, 'Bash', 'run a command')!;
    daemon.permissions.inject(chatId, 'AskUserQuestion', 'which one?');
    const second = daemon.permissions.inject(chatId, 'Edit', 'change a file')!;
    expect(glue.link.waitingApprovals(chatId)).toEqual([
      {
        requestId: first,
        request: 'use Bash. run a command',
        question: expect.any(String),
        whole: true,
        agentToldAll: true,
      },
      {
        requestId: second,
        request: 'use Edit. change a file',
        question: expect.any(String),
        whole: true,
        agentToldAll: true,
      },
    ]);
    glue.link.answerApproval(first, true);
    glue.link.answerApproval(second, false);
    expect(glue.link.waitingApprovals(chatId)).toEqual([]);
    expect(daemon.permissions.hasPending(chatId)).toBe(true);
  });

  it('a reply with no words is not written', async () => {
    const { daemon, events, folder, glue } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    events.length = 0;
    glue.makeTimeline(init(chatId)).beginTurn(chatId, 'assistant').finish();
    expect(messages(events)).toEqual([]);
  });

  it('editing a relay setting changes the next push; each kind uses its own', async () => {
    const { daemon, folder, glue, open } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    const { session, pushed } = fakeSession(chatId);
    open.push(session);
    relay = { ...relay, unprompted: 'UNPROMPTED-ONE' };
    await daemon.intake.sendInput({ chatId, message: 'typed one', localId: randomUUID() });
    expect(pushed[0]!.text.startsWith('UNPROMPTED-ONE')).toBe(true);
    relay = { ...relay, unprompted: 'UNPROMPTED-TWO' };
    await daemon.intake.sendInput({ chatId, message: 'typed two', localId: randomUUID() });
    expect(pushed[1]!.text.startsWith('UNPROMPTED-TWO')).toBe(true);
    expect(glue).toBeDefined();
  });

  it('the defaults say nothing about where the content came from', () => {
    for (const text of Object.values(defaultRelay())) {
      expect(text).not.toMatch(/\b(agent|chat|answered|says|said|message from|says that)\b/i);
    }
  });

  it('a write to a chat that does not exist is logged, never thrown into the provider socket', () => {
    const { glue } = setup();
    expect(() => {
      const turn = glue.makeTimeline(init('nope')).beginTurn('nope', 'user');
      turn.set('hi');
      turn.finish();
    }).not.toThrow();
  });

  it('a reply that ends a typed turn is pushed into the call; progress and the call’s own words are not', async () => {
    const { daemon, folder, glue, open } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    const { session, pushed } = fakeSession(chatId);
    open.push(session);

    {
      const turn = glue.makeTimeline(init(chatId)).beginTurn(chatId, 'user');
      turn.set('my own words');
      turn.finish();
    }
    await daemon.intake.sendInput({
      chatId,
      message: 'typed with progress',
      localId: randomUUID(),
    });

    expect(pushed).toHaveLength(1);
    expect(pushed[0]!.text).toContain('agent says hi');
    expect(pushed[0]!.text).toContain(DEFAULT_VOICE_RELAY_UNPROMPTED);
    expect(pushed[0]!.settled).toBe(false);
    expect(pushed.some((p) => p.text.includes('working on it'))).toBe(false);
    expect(pushed.some((p) => p.text.includes('typed with progress'))).toBe(false);
  });

  describe('said in a call (spec/09 § Said in a call)', () => {
    /** The last `chat.state` for the chat: the settling frame the server's doorbell reads. */
    const settled = (events: WireEvent[], chatId: string) =>
      events
        .filter(
          (e): e is Extract<WireEvent, { type: 'chat.state' }> =>
            e.type === 'chat.state' && e.chatId === chatId,
        )
        .at(-1)!;

    it('a typed turn whose reply the call takes settles marked as said in the call', async () => {
      const { daemon, events, folder, open } = setup();
      const chatId = await daemon.spawner.spawn({ folder });
      const { session, pushed } = fakeSession(chatId);
      open.push(session);
      await daemon.intake.sendInput({ chatId, message: 'hello', localId: randomUUID() });
      expect(pushed).toHaveLength(1);
      // Its notification is held back, so a call that ends first still reaches the user with it.
      expect(pushed[0]!.afterHangup).toBe('agent says hi');
      expect(settled(events, chatId).turnSpokenInCall).toBe(true);
    });

    it('a hand-off answered into the call settles marked, and carries its words for after hang-up', async () => {
      const { daemon, events, folder, glue, byId, open, holdTurns, releaseTurns } = setup();
      const chatId = await daemon.spawner.spawn({ folder });
      const { session, pushed } = fakeSession(chatId);
      byId.set('sess-1', session);
      open.push(session);
      holdTurns();
      glue.link.passToAgent({ sessionId: 'sess-1', chatId, request: 'Add milk', source });
      releaseTurns();
      await vi.waitFor(() => expect(pushed).toHaveLength(1));
      expect(pushed[0]!.afterHangup).toBe('agent says hi');
      await vi.waitFor(() => expect(settled(events, chatId).turnSpokenInCall).toBe(true));
    });

    it('a direct call open on the chat reads the reply, so the turn is marked', async () => {
      const { daemon, events, folder } = setup({ isDirectCall: () => true });
      const chatId = await daemon.spawner.spawn({ folder });
      await daemon.intake.sendInput({ chatId, message: 'hello', localId: randomUUID() });
      expect(settled(events, chatId).turnSpokenInCall).toBe(true);
    });

    it('with no call on the chat, a call on another chat, or a session that says nothing, the turn is not marked', async () => {
      const { daemon, events, folder, open } = setup();
      const chatId = await daemon.spawner.spawn({ folder });
      const other = await daemon.spawner.spawn({ folder });
      open.push(fakeSession(other).session);
      await daemon.intake.sendInput({ chatId, message: 'hello', localId: randomUUID() });
      expect(settled(events, chatId).turnSpokenInCall).toBeUndefined();
      // A dictation or local session takes no push: nothing was said.
      open.push(fakeSession(chatId, false).session);
      await daemon.intake.sendInput({ chatId, message: 'again', localId: randomUUID() });
      expect(settled(events, chatId).turnSpokenInCall).toBeUndefined();
    });

    it('the mark belongs to one turn: the next turn starts unmarked', async () => {
      const { daemon, events, folder, open, holdTurns, releaseTurns } = setup();
      const chatId = await daemon.spawner.spawn({ folder });
      const { session } = fakeSession(chatId);
      open.push(session);
      await daemon.intake.sendInput({ chatId, message: 'hello', localId: randomUUID() });
      expect(settled(events, chatId).turnSpokenInCall).toBe(true);
      open.length = 0;
      holdTurns();
      const next = daemon.intake.sendInput({ chatId, message: 'again', localId: randomUUID() });
      await vi.waitFor(() => expect(settled(events, chatId).turnSpokenInCall).toBeUndefined());
      releaseTurns();
      await next;
      expect(settled(events, chatId).turnSpokenInCall).toBeUndefined();
    });
  });

  it("pass to agent: a long answer is pushed whole, with no cap of Patch's", async () => {
    const { daemon, folder, glue, byId, open, holdTurns, releaseTurns } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    const { session, pushed } = fakeSession(chatId);
    byId.set('sess-1', session);
    open.push(session);
    holdTurns();
    glue.link.passToAgent({ sessionId: 'sess-1', chatId, request: 'a long answer', source });
    releaseTurns();
    await vi.waitFor(() => expect(pushed).toHaveLength(1));
    const answer = 'long answer '.repeat(1000).trim();
    expect(answer.length).toBeGreaterThan(6000);
    expect(pushed[0]!.text.endsWith(answer)).toBe(true);
  });

  it.each([true, false])(
    "a hand-off carries the chat's restriction, and lifts none (%s)",
    async (restricted) => {
      const { daemon, events, folder, glue } = setup({ isRestricted: () => restricted });
      const chatId = await daemon.spawner.spawn({ folder });
      glue.link.passToAgent({ sessionId: 'sess-1', chatId, request: 'Add milk', source });
      await vi.waitFor(() => expect(messagesOn(events, chatId).join()).toContain('agent says hi'));
      expect(daemon.permissionMode.restrictedNow(chatId)).toBe(restricted);
    },
  );

  it('pass to agent: written into the chat at once, and the answer pushed to the call that asked', async () => {
    const { daemon, events, folder, glue, byId, open, holdTurns, releaseTurns } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    const { session, pushed } = fakeSession(chatId);
    byId.set('sess-1', session);
    open.push(session);
    holdTurns();
    glue.link.passToAgent({ sessionId: 'sess-1', chatId, request: 'Add milk', source });
    // The request is in the chat at once, before the agent has done anything.
    expect(messages(events).map((m) => m.content)).toContain('[voice hand-off • desktop] Add milk');
    expect(pushed).toEqual([]);
    releaseTurns();
    await vi.waitFor(() => expect(pushed).toHaveLength(1));
    expect(pushed[0]!.settled).toBe(true);
    // The answer says when the request was sent and when it was answered.
    expect(pushed[0]!.text.startsWith(DEFAULT_VOICE_RELAY_HANDOFF_ANSWER)).toBe(true);
    expect(pushed[0]!.text).toMatch(
      /\n\nRequest: Add milk\n\nSent: \d\d:\d\d [A-Z]+, [^\n]+\n\nAnswered: \d\d:\d\d [A-Z]+, [^\n]+\n\nagent says hi$/,
    );
    // The row records it: waiting, working, then answered with the agent's message.
    const row = messages(events).find((m) => m.content.endsWith('Add milk'))!;
    const states = handoffs(events);
    expect(states.map((h) => h.state)).toEqual(['waiting', 'working', 'answered']);
    expect(states.every((h) => h.rowSeq === row.seq && h.request === 'Add milk')).toBe(true);
    const answer = messages(events).find((m) => m.content === 'agent says hi')!;
    expect(states[2]).toMatchObject({ answer: 'agent says hi', answerSeqs: [answer.seq] });
    expect(states[2]!.from).toBeUndefined();
  });

  it('a hand-off made after the call moved here says which call it came from', async () => {
    const { daemon, events, folder, glue, byId } = setup();
    const chatA = await daemon.spawner.spawn({ folder });
    const chatB = await daemon.spawner.spawn({ folder });
    const { session } = fakeSession(chatB);
    byId.set('sess-1', session);
    glue.makeTimeline(init(chatA));
    glue.link.passToAgent({
      sessionId: 'sess-1',
      chatId: chatB,
      request: 'Water the ferns',
      source,
    });
    expect(handoffs(events)[0]!.from).toMatch(/^the call from "/);
  });

  it('check status: the hand-off and the chat agent as they stand, from the host', async () => {
    const { daemon, folder, glue, byId, holdTurns, releaseTurns } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    const { session, pushed } = fakeSession(chatId);
    byId.set('sess-1', session);
    expect(glue.link.checkStatus('sess-1', chatId, { chat: true })).toContain(
      'Nothing has been passed to the agent on this call.',
    );
    holdTurns();
    glue.link.passToAgent({ sessionId: 'sess-1', chatId, request: 'Find the receipt', source });
    await vi.waitFor(() =>
      expect(glue.link.checkStatus('sess-1', chatId, { chat: true })).toContain(
        '"Find the receipt": being worked on',
      ),
    );
    const working = glue.link.checkStatus('sess-1', chatId, { chat: true });
    expect(working).toContain("The chat's agent now: working");
    expect(working).toContain('Its last message');
    releaseTurns();
    await vi.waitFor(() => expect(pushed).toHaveLength(1));
    const done = glue.link.checkStatus('sess-1', chatId, { chat: true });
    expect(done).toContain('"Find the receipt": answered');
    expect(done).toContain("The chat's agent now: idle.");
    expect(done).toMatch(/Its last message \(\d\d:\d\d [A-Z]+, [^)]+\): agent says hi/);
  });

  it("check status gives the chat agent's last message whole", async () => {
    const { daemon, folder, glue, byId, open, holdTurns, releaseTurns } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    const { session, pushed } = fakeSession(chatId);
    byId.set('sess-1', session);
    open.push(session);
    holdTurns();
    glue.link.passToAgent({ sessionId: 'sess-1', chatId, request: 'a long answer', source });
    releaseTurns();
    await vi.waitFor(() => expect(pushed).toHaveLength(1));
    const status = glue.link.checkStatus('sess-1', chatId, { chat: true });
    expect(status).toContain('long answer '.repeat(999).trim());
    expect(status).not.toContain('the rest is in the chat');
  });

  it('a hand-off that cannot run is failed loudly: pushed to the call and recorded on its row', async () => {
    const { daemon, events, folder, glue, byId } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    const { session, pushed } = fakeSession(chatId);
    byId.set('sess-1', session);
    expect(() =>
      glue.link.passToAgent({ sessionId: 'sess-1', chatId: 'no-such-chat', request: 'x', source }),
    ).toThrow();
    // A chat the agent will not take: its turn fails, and the call hears it.
    const failing = vi
      .spyOn(daemon.intake, 'sendInput')
      .mockRejectedValueOnce(new Error('folder gone'));
    glue.link.passToAgent({ sessionId: 'sess-1', chatId, request: 'Tidy up', source });
    await vi.waitFor(() => expect(pushed).toHaveLength(1));
    expect(pushed[0]!.text).toContain('It failed: folder gone');
    expect(pushed[0]!.settled).toBe(true);
    expect(handoffs(events).map((h) => [h.state, h.error])).toEqual([
      ['waiting', undefined],
      ['failed', 'folder gone'],
    ]);
    failing.mockRestore();
  });

  it('an answer pushed after the call moved chat is labelled with its own chat', async () => {
    const { daemon, folder, glue, byId, holdTurns, releaseTurns } = setup();
    const chatA = await daemon.spawner.spawn({ folder });
    const chatB = await daemon.spawner.spawn({ folder });
    const { session, pushed } = fakeSession(chatA);
    byId.set('sess-1', session);
    holdTurns();
    glue.link.passToAgent({ sessionId: 'sess-1', chatId: chatA, request: 'Add milk', source });
    session.setFocus(chatB);
    releaseTurns();
    await vi.waitFor(() => expect(pushed).toHaveLength(1));
    expect(pushed[0]!.text).toMatch(
      /Request: Add milk\n\nSent: [^\n]+\n\nAnswered: [^\n]+\n\nChat: /,
    );
  });

  it('find chats and chat status: an ordinary call reads a chat on another host, archived chats labelled', async () => {
    const { glue, listing, peekChat } = setup();
    listing.push(
      { chatId: 'c-here', name: 'Shopping', folder: '/a', status: 'active', chatStatus: 'idle' },
      {
        chatId: 'c-away',
        name: 'Laptop work',
        folder: '/x',
        status: 'active',
        chatStatus: 'running',
      },
      { chatId: 'c-old', name: 'Laptop notes', folder: '/y', status: 'archived' },
    );
    const found = await glue.link.findChats('c-here', 'laptop', 'all');
    expect(found).toContain('"Laptop work" (x, active, working)');
    expect(found).toContain('"Laptop notes" (y, archived)');
    expect(found).not.toContain('Shopping');
    const status = await glue.link.chatStatus('c-here', 'laptop work');
    expect(peekChat).toHaveBeenCalledWith('c-away', 'c-here');
    expect(status).toContain('Where it stands: status of c-away');
    expect(status).toContain('Agent: last words in c-away');
  });

  it('switch chat: moves the call to a chat on this host, with that chat as it stands', async () => {
    const { daemon, folder, glue, listing, retargeted, calls, openCall, byId } = setup();
    const chatA = await daemon.spawner.spawn({ folder });
    const chatB = await daemon.spawner.spawn({ folder });
    listing.push(
      { chatId: chatA, name: 'Shopping', folder, status: 'active' },
      { chatId: chatB, name: 'Garden', folder, status: 'active' },
      { chatId: 'elsewhere', name: 'Laptop work', folder: '/x', status: 'active' },
    );
    openCall('call-1', chatA, 'sess-1');
    const { session, pushed } = fakeSession(chatA);
    byId.set('sess-1', session);
    const moved = await glue.link.switchChat('sess-1', chatA, 'garden');
    expect(moved).toMatchObject({ ok: true, chatId: chatB, name: 'Garden' });
    // The context comes as the tool's answer, so it is not pushed as well.
    expect((moved as { context: string }).context).not.toBe('');
    expect(pushed).toEqual([]);
    expect(calls.get('call-1')).toMatchObject({ chatId: chatB, sessionId: 'sess-1' });
    expect(retargeted).toEqual([['sess-1', chatB]]);
    expect(await glue.link.switchChat('sess-1', chatB, 'laptop')).toEqual({
      ok: false,
      message: 'laptop is offline, so the call stays where it is.',
    });
    expect(await glue.link.switchChat('sess-1', chatB, 'nothing like it')).toMatchObject({
      ok: false,
    });
    expect(retargeted).toHaveLength(1);
  });

  it('switch chat on a voice device: free, but needs leave for any chat once outside content is behind the voice', async () => {
    let restricted = false;
    const gate = testGate('deny');
    const { daemon, folder, glue, listing, retargeted } = setup({
      gate,
      isRestricted: () => restricted,
    });
    const chatA = await daemon.spawner.spawn({ folder });
    const chatB = await daemon.spawner.spawn({ folder });
    listing.push({
      chatId: chatB,
      name: 'Garden',
      folder,
      status: 'active',
      hidden: false,
      snoozed: false,
      job: false,
    });
    expect(await glue.link.switchChat('device', chatA, 'garden')).toMatchObject({ ok: true });
    expect(gate.asked).toEqual([]);
    restricted = true;
    expect(await glue.link.switchChat('device', chatA, 'garden', 'a note')).toMatchObject({
      ok: false,
      message: 'The person said no.',
    });
    expect(gate.asked).toMatchObject([
      {
        chatId: chatA,
        uses: [
          { request: 'call.move', subject: { fromChat: chatA, toChat: chatB, text: 'a note' } },
        ],
      },
    ]);
    expect(retargeted).toEqual([['device', chatB]]);
  });

  it("move call: a chat's agent moves the open call and the voice agent is told where it is", async () => {
    const { daemon, folder, glue, listing, retargeted, byId, openCall } = setup();
    const chatA = await daemon.spawner.spawn({ folder });
    const chatB = await daemon.spawner.spawn({ folder });
    listing.push(
      {
        chatId: chatA,
        name: 'Shopping',
        folder,
        status: 'active',
        hidden: false,
        snoozed: false,
        job: false,
      },
      {
        chatId: chatB,
        name: 'Garden',
        folder,
        status: 'active',
        hidden: false,
        snoozed: false,
        job: false,
      },
    );
    expect(await glue.moveCall(chatA, chatA, 'garden', undefined, {})).toEqual({ open: false });
    const { session, pushed } = fakeSession(chatA);
    byId.set('sess-1', session);
    openCall('call-1', chatA, 'sess-1');
    const moved = await glue.moveCall(chatA, chatA, 'garden', undefined, {});
    expect(moved).toMatchObject({
      open: true,
      outcome: { ok: true, chatId: chatB, name: 'Garden' },
    });
    expect(retargeted).toEqual([['sess-1', chatB]]);
    expect(pushed).toHaveLength(1);
    expect(pushed[0]!.text).toContain('The call is now on the chat "Garden"');
  });

  it("move call: both chats get a call line and the arriving chat is told, with the note as the user's own words", async () => {
    const { daemon, folder, glue, listing, events, openCall } = setup();
    const chatA = await daemon.spawner.spawn({ folder });
    const chatB = await daemon.spawner.spawn({ folder });
    const entry = (chatId: string, name: string): ChatEntry => ({
      chatId,
      name,
      folder,
      status: 'active',
      hidden: false,
      snoozed: false,
      job: false,
    });
    listing.push(entry(chatA, 'Shopping'), entry(chatB, 'Garden'));
    openCall('call-1', chatA, null);
    const messages = (chatId: string) =>
      events.filter((e) => e.type === 'chat.message' && e.chatId === chatId) as Array<{
        role: string;
        content: string;
      }>;
    await glue.moveCall(chatA, chatA, 'garden', 'the curtains are done', {});
    expect(messages(chatA).map((m) => m.content)).toContain('[call] Call switched to Garden');
    expect(messages(chatB).map((m) => m.content)).toContain('[call] Call switched from Shopping');
    await vi.waitFor(() =>
      expect(
        messages(chatB).some(
          (m) => m.role === 'user' && m.content.includes('the curtains are done'),
        ),
      ).toBe(true),
    );
    // Without a note no turn starts: the arriving chat only gets the line, which its agent is owed.
    await glue.moveCall(chatB, chatB, 'shopping', undefined, {});
    await new Promise((r) => setTimeout(r, 50));
    expect(messages(chatA).some((m) => m.content.includes('switched here'))).toBe(false);
    expect(messages(chatA).map((m) => m.content)).toContain('[call] Call switched from Garden');
    expect(daemon.voice.consume(chatA)).toContain('Call switched from Garden');
    // The chat that sent the note had no such line owed.
    expect(daemon.voice.consume(chatB)).not.toContain('Call switched');
  });

  it('end call: an app call ends through the audio server, a direct call by its record', async () => {
    const ended: string[] = [];
    const direct = new Map<string, string>();
    const { glue } = setup({
      directCallOn: (chatId: string) => direct.get(chatId),
      endDirectCall: (callId: string) => ended.push(callId),
      endOpenCall: async () => false,
    });
    expect(await glue.endCall('chat-a', 'bye')).toBe(false);
    expect(ended).toEqual([]);
    direct.set('chat-a', 'call-1');
    expect(await glue.endCall('chat-a', 'bye')).toBe(true);
    expect(ended).toEqual(['call-1']);
  });

  it('move call: a direct call, which has no session here, moves by its record', async () => {
    const { daemon, folder, glue, listing, retargeted, calls, openCall, switchCall } = setup();
    const chatA = await daemon.spawner.spawn({ folder });
    const chatB = await daemon.spawner.spawn({ folder });
    listing.push(
      {
        chatId: chatA,
        name: 'Shopping',
        folder,
        status: 'active',
        hidden: false,
        snoozed: false,
        job: false,
      },
      {
        chatId: chatB,
        name: 'Garden',
        folder,
        status: 'active',
        hidden: false,
        snoozed: false,
        job: false,
      },
    );
    expect(await glue.moveCall(chatA, chatA, 'garden', undefined, {})).toEqual({ open: false });
    openCall('call-1', chatA, null);
    expect(await glue.moveCall(chatA, chatA, 'garden', undefined, {})).toMatchObject({
      open: true,
      outcome: { ok: true, chatId: chatB, name: 'Garden' },
    });
    expect(calls.get('call-1')).toMatchObject({ chatId: chatB });
    expect(retargeted).toEqual([]);
    // A name that fits nothing is refused with the reason, and the record is left alone.
    expect(await glue.moveCall(chatA, chatA, 'nothing like it', undefined, {})).toMatchObject({
      open: true,
      outcome: { ok: false },
    });
    expect(switchCall).toHaveBeenCalledTimes(2);
  });

  it('move call: a call from another host is taken up here, and one that left is let go', async () => {
    const { daemon, folder, glue, events, calls, openCall, byId } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    const lines = () =>
      messagesOn(events, chatId).filter((m) => m.startsWith('[call]') || m.startsWith('Call'));
    const record: CallRecord = {
      callId: 'call-9',
      kind: 'agent',
      chatId: 'far-chat',
      state: 'live',
      surfaceId: 'phone',
      surfaceKind: 'mobile',
      sessionId: 'far-session',
      startedAt: 1,
      rev: 7,
    };
    const take = (over: Partial<Parameters<typeof glue.takeCall>[0]> = {}) =>
      glue.takeCall({
        type: 'call.take',
        requestId: 'r',
        record,
        chatId,
        fromName: 'Far away',
        toName: 'Garden',
        ...over,
      });
    // It waits for its device to dial a session here: the far host's session means nothing on this one.
    expect(await take()).toMatchObject({
      callId: 'call-9',
      chatId,
      state: 'connecting',
      sessionId: null,
      surfaceId: 'phone',
      rev: 8,
    });
    expect(lines()).toEqual(['[call] Call switched from Far away']);
    // The session that opens is the same call going on, not a new one.
    glue.callStarted(init(chatId), 'call-9');
    expect(lines()).toHaveLength(1);
    const { session, pushed } = fakeSession(chatId);
    byId.set('sess-9', session);
    glue.callArrived({ sessionId: 'sess-9', chatId });
    expect(pushed[0]!.text).toContain('The call is now on the chat');

    glue.releaseCall('call-9', 'Third chat');
    expect(calls.get('call-9')).toBeUndefined();
    expect(lines().at(-1)).toBe('[call] Call switched to Third chat');
    // Told twice, it has nothing left to do.
    glue.releaseCall('call-9', 'Third chat');
    expect(lines()).toHaveLength(2);

    // Taken, then given up by the server: it says the call never came, not that it went on.
    await take();
    glue.releaseCall('call-9', 'another chat', true);
    expect(lines().at(-1)).toBe('[call] Call did not switch here');
    expect(lines()).toHaveLength(4);

    // Refused with nothing changed: a chat that is not here, and a chat already on a call.
    await expect(take({ chatId: 'nowhere' })).rejects.toThrow('not here any more');
    openCall('call-2', chatId, null);
    await expect(take()).rejects.toThrow('on a call already');
    expect(lines()).toHaveLength(4);
  });

  it.each([true, false])(
    'the note of a call that moved carries whether the chat it left was restricted (%s)',
    async (restricted) => {
      const { daemon, folder, glue, listing, events } = setup({
        isRestricted: () => restricted,
        gate: testGate('approve'),
      });
      const [from, near, far] = [
        await daemon.spawner.spawn({ folder }),
        await daemon.spawner.spawn({ folder }),
        await daemon.spawner.spawn({ folder }),
      ];
      const plain = {
        folder,
        status: 'active',
        hidden: false,
        snoozed: false,
        job: false,
      } as const;
      listing.push({ chatId: near, name: 'Garden', ...plain });
      const told = (chatId: string) =>
        vi.waitFor(() =>
          expect(
            events.some(
              (e) => e.type === 'chat.message' && e.chatId === chatId && e.role === 'assistant',
            ),
          ).toBe(true),
        );

      // A voice device's switch, made here.
      expect(await glue.link.switchChat('device', from, 'garden', 'a note')).toMatchObject({
        ok: true,
      });
      await told(near);
      expect(daemon.permissionMode.restrictedNow(near)).toBe(restricted);

      // Any other call's, which the server hands to the host of the chat it goes to.
      await glue.takeCall({
        type: 'call.take',
        requestId: 'r',
        record: {
          callId: 'call-9',
          kind: 'direct',
          chatId: 'far-chat',
          state: 'live',
          surfaceId: 'phone',
          surfaceKind: 'mobile',
          sessionId: null,
          startedAt: 1,
          rev: 7,
        },
        chatId: far,
        fromName: 'Far away',
        toName: 'Garden',
        message: 'a note',
        ...(restricted ? { restricted: true as const } : {}),
      });
      await told(far);
      expect(daemon.permissionMode.restrictedNow(far)).toBe(restricted);
    },
  );

  it('asks the server to move a call as a restricted one when its chat or the asker is', () => {
    const { asks, sent } = serverAsksRig();
    const remote = createRemoteHost({
      asks,
      hostId: 'h1',
      configuredServerUrl: 'https://patch.example',
      logger: silent,
      isRestricted: (chatId) => chatId === 'marked',
    });
    remote.serverMovesCalls(true);
    const move = (fromChatId: string, asking: { restricted?: true }) =>
      void remote
        .switchCallViaServer(
          { sourceChatId: 'asker', fromChatId, targetChatId: 'there', message: 'a note' },
          asking,
        )
        .catch(() => undefined);
    move('plain', {});
    move('marked', {});
    move('plain', { restricted: true });
    expect(sent.map((e) => (e as { restricted?: true }).restricted)).toEqual([
      undefined,
      true,
      true,
    ]);
  });

  it('move call: a take the server gave up on while it was being prepared does nothing', async () => {
    const { daemon, folder, glue, events, calls } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    const taking = glue.takeCall({
      type: 'call.take',
      requestId: 'r',
      record: {
        callId: 'call-9',
        kind: 'direct',
        chatId: 'far-chat',
        state: 'live',
        surfaceId: 'phone',
        surfaceKind: 'mobile',
        sessionId: null,
        startedAt: 1,
        rev: 7,
      },
      chatId,
      fromName: 'Far away',
      toName: 'Garden',
      message: 'the curtains are done',
    });
    glue.releaseCall('call-9', 'another chat');
    await expect(taking).rejects.toThrow('stopped waiting');
    expect(calls.snapshot()).toEqual([]);
    expect(messagesOn(events, chatId)).toEqual([]);
  });

  it('move call: a voice agent call this host cannot run is refused before anything changes', async () => {
    const { daemon, folder, glue, calls } = setup({
      callRefusal: () => 'Add an ElevenLabs key first.',
    });
    const chatId = await daemon.spawner.spawn({ folder });
    const record: CallRecord = {
      callId: 'call-9',
      kind: 'agent',
      chatId: 'far-chat',
      state: 'live',
      surfaceId: 'phone',
      surfaceKind: 'mobile',
      sessionId: 'far-session',
      startedAt: 1,
      rev: 7,
    };
    const req = { type: 'call.take', requestId: 'r', chatId, fromName: 'A', toName: 'B' } as const;
    await expect(glue.takeCall({ ...req, record })).rejects.toThrow('Add an ElevenLabs key first.');
    expect(calls.snapshot()).toEqual([]);
    // A direct call's voice is on its device, which needs nothing of this host.
    const direct = { ...record, kind: 'direct' as const, sessionId: null };
    expect(await glue.takeCall({ ...req, record: direct })).toMatchObject({ state: 'live' });
  });

  it('move call: a refused move tells the voice agent nothing', async () => {
    const { daemon, folder, glue, listing, retargeted, byId } = setup();
    const chatA = await daemon.spawner.spawn({ folder });
    listing.push({
      chatId: chatA,
      name: 'Shopping',
      folder,
      status: 'active',
      hidden: false,
      snoozed: false,
      job: false,
    });
    const { session, pushed } = fakeSession(chatA);
    byId.set('sess-1', session);
    expect(await glue.moveCall(chatA, chatA, 'nothing like it', undefined, {})).toMatchObject({
      open: true,
      outcome: { ok: false },
    });
    expect(retargeted).toEqual([]);
    expect(pushed).toEqual([]);
  });

  it('send to chat: an ordinary call sends to a chat on another host and its reply comes back once', async () => {
    const { daemon, folder, glue, listing, deliver, awaitReply, replies } = setup();
    const chatA = await daemon.spawner.spawn({ folder });
    listing.push(
      { chatId: chatA, name: 'Shopping', folder, status: 'active' },
      { chatId: 'c-away', name: 'Laptop work', folder: '/x', status: 'active' },
    );
    const sent = await glue.link.sendToChat({
      chatId: chatA,
      chat: 'laptop',
      message: 'run tests',
    });
    if (!sent.ok) throw new Error(sent.message);
    expect(sent.name).toBe('Laptop work');
    expect(deliver).toHaveBeenCalledTimes(1);
    const req = deliver.mock.calls[0]![0];
    expect(req).toMatchObject({ callerChatId: chatA, chatId: 'c-away', message: 'run tests' });
    // The reply is read by the delivered message's own id.
    expect(awaitReply.mock.calls[0]![0]).toEqual({
      callerChatId: chatA,
      chatId: 'c-away',
      localId: req.localId,
    });
    const firstReply = replies.get('c-away')!;
    // A second message to a chat that has not answered the first goes too.
    expect(
      await glue.link.sendToChat({ chatId: chatA, chat: 'laptop', message: 'again' }),
    ).toMatchObject({ ok: true });
    expect(deliver).toHaveBeenCalledTimes(2);
    firstReply.resolve('All pass.');
    await expect(sent.reply).resolves.toBe('All pass.');
  });

  it('send to chat: a chat on an offline host holds the message and no reply is awaited', async () => {
    const { daemon, folder, glue, listing, deliver, awaitReply } = setup();
    const chatA = await daemon.spawner.spawn({ folder });
    listing.push(
      { chatId: chatA, name: 'Shopping', folder, status: 'active' },
      { chatId: 'c-away', name: 'Laptop work', folder: '/x', status: 'active' },
    );
    deliver.mockResolvedValueOnce({ held: { hostName: 'Studio Mac' } });
    const sent = await glue.link.sendToChat({
      chatId: chatA,
      chat: 'laptop',
      message: 'run tests',
    });
    expect(sent).toMatchObject({ ok: true, name: 'Laptop work', offline: true });
    expect(awaitReply).not.toHaveBeenCalled();
  });

  it('send to chat: a busy chat takes the message, queued behind its turn, and runs them in order', async () => {
    const { daemon, events, folder, glue, listing, deliver, holdTurns, releaseTurns } = setup();
    const caller = await daemon.spawner.spawn({ folder });
    const target = await daemon.spawner.spawn({ folder });
    listing.push({
      chatId: target,
      name: 'Delivery Monitor Setup',
      folder,
      status: 'active',
    } as ChatEntry);
    deliver.mockImplementation(async (req) => {
      await daemon.admission.submitInput({
        chatId: req.chatId,
        message: req.message,
        localId: req.localId,
        origin: 'machine',
      });
      return {};
    });
    holdTurns();
    const first = await glue.link.sendToChat({
      chatId: caller,
      chat: 'delivery',
      message: 'first',
    });
    await vi.waitFor(() => expect(daemon.stateEvent.activity(target)).not.toBe('idle'));
    const second = await glue.link.sendToChat({
      chatId: caller,
      chat: 'delivery',
      message: 'second',
    });
    const third = await glue.link.sendToChat({
      chatId: caller,
      chat: 'delivery',
      message: 'third',
    });
    expect(first).toMatchObject({ ok: true, queued: false });
    expect(second).toMatchObject({ ok: true, queued: true });
    expect(third).toMatchObject({ ok: true, queued: true });
    releaseTurns();
    // Between turns the host reads idle: the server's queue is what keeps the chat busy.
    const receivedNow = (): string[] =>
      messages(events)
        .filter((m) => m.chatId === target && m.role === 'user')
        .map((m) => m.content);
    await vi.waitFor(() => expect(receivedNow()).toHaveLength(3));
    await vi.waitFor(() => expect(daemon.stateEvent.activity(target)).toBe('idle'));
    const received = receivedNow();
    expect(received).toHaveLength(3);
    expect(received[0]).toContain('first');
    expect(received[1]).toContain('second');
    expect(received[2]).toContain('third');
  });

  it('send to chat: an archived chat is sent to, and the call chat records only the reply', async () => {
    const { daemon, events, folder, glue, listing, deliver, replies } = setup();
    const chatA = await daemon.spawner.spawn({ folder });
    listing.push({ chatId: 'c-old', name: 'Old thing', folder: '/x', status: 'archived' });
    const sent = await glue.link.sendToChat({
      chatId: chatA,
      chat: 'old thing',
      message: 'resume',
    });
    expect(sent).toMatchObject({ ok: true, name: 'Old thing' });
    expect(deliver.mock.calls[0]![0]).toMatchObject({ chatId: 'c-old' });
    replies.get('c-old')!.resolve('Back on it.');
    if (sent.ok) await sent.reply;
    const notes = messages(events)
      .filter((m) => m.role === 'system')
      .map((m) => m.content);
    // The send is the call's tool box; the chat records only the reply.
    expect(notes).toEqual(['[call] [reply from Old thing; chat c-old] Back on it.']);
  });

  it('send to chat: no chat, several chats, this chat and an empty message send nothing', async () => {
    const { daemon, folder, glue, listing, deliver } = setup();
    const chatA = await daemon.spawner.spawn({ folder });
    listing.push(
      { chatId: chatA, name: 'Shopping', folder, status: 'active' },
      { chatId: 'b1', name: 'Bus one', folder: '/x', status: 'active' },
      { chatId: 'b2', name: 'Bus two', folder: '/x', status: 'active' },
    );
    for (const [chat, message] of [
      ['nothing like it', 'x'],
      ['bus', 'x'],
      ['shopping', 'x'],
      ['bus one', '  '],
    ] as const) {
      expect(await glue.link.sendToChat({ chatId: chatA, chat, message })).toMatchObject({
        ok: false,
      });
    }
    expect(deliver).not.toHaveBeenCalled();
  });

  it('send to chat: a message that was not delivered fails loudly and leaves the chat free', async () => {
    const { daemon, folder, glue, listing, deliver } = setup();
    const chatA = await daemon.spawner.spawn({ folder });
    listing.push({ chatId: 'c-away', name: 'Laptop work', folder: '/x', status: 'active' });
    deliver.mockRejectedValueOnce(new Error('host offline'));
    await expect(
      glue.link.sendToChat({ chatId: chatA, chat: 'laptop', message: 'x' }),
    ).rejects.toThrow('host offline');
    expect(
      await glue.link.sendToChat({ chatId: chatA, chat: 'laptop', message: 'x' }),
    ).toMatchObject({ ok: true });
  });

  it("start context: the chat's last N messages in full, N from the setting, and no summary", async () => {
    const { daemon, folder, glue, startMessages } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    for (const m of ['one', 'two', 'three']) {
      await daemon.intake.sendInput({ chatId, message: m, localId: randomUUID() });
    }
    startMessages.mockReturnValue(2); // the last message and its reply
    const last = await glue.link.startContext(chatId);
    expect(last).toContain('User: three');
    expect(last).not.toContain('User: two');
    // Every open chat rides along with the chat's own state.
    expect(last).toContain('ACTIVE CHATS (');
    expect(last).not.toContain('Catch-up');
    startMessages.mockReturnValue(10);
    const all = await glue.link.startContext(chatId);
    for (const m of ['one', 'two', 'three']) expect(all).toContain(`User: ${m}`);
  });

  it('costs a call on its voice engine alone, leaves the line in the chat, and records it', async () => {
    const { daemon, events, folder, glue, ledger, onCosted } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    // Agent turns on the chat are the chat's own, not a call's expense.
    await daemon.intake.sendInput({
      chatId,
      message: 'one',
      localId: randomUUID(),
      voicePrefix: '[voice hand-off • web] ',
    });
    events.length = 0;
    glue.callEnded({
      init: init(chatId),
      chatId,
      startedAt: Date.UTC(2026, 9, 4, 12),
      endedAt: Date.UTC(2026, 9, 4, 12, 0, 52),
      engine: {
        backend: 'gemini',
        model: 'models/gemini-2.5-flash-native-audio-preview-12-2025',
        tokens: { ...ZERO_TOKENS, audioIn: 3000, textIn: 2000, audioOut: 600 },
        stt: null,
      },
    });
    expect(messages(events).map((m) => [m.role, m.content])).toEqual([
      ['system', '[call] Call ended · 0:52 · Gemini Flash · $0.017 · 5,000 tokens in / 600 out'],
    ]);
    const t = ledger.totals(Date.UTC(2026, 9, 10));
    expect(t.monthCalls).toBe(1);
    expect(t.monthUsd).toBeCloseTo(0.0172, 6);
    expect(onCosted).toHaveBeenCalledTimes(1);
  });

  it('a direct call ended on its device leaves its line in the chat and is recorded', async () => {
    const { daemon, events, folder, glue, ledger, onCosted } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    events.length = 0;
    glue.directCallEnded(
      costDirectCall({
        sessionId: 'dc-1',
        chatId,
        surfaceKind: 'mobile',
        startedAt: Date.UTC(2026, 9, 4, 12),
        endedAt: Date.UTC(2026, 9, 4, 12, 1, 5),
        usage: {
          stt: { engine: 'groq', model: 'whisper-large-v3-turbo', utteranceSeconds: [3, 4] },
          tts: { engine: 'android', model: 'android-tts', requests: 0, characters: 0 },
        },
      }),
    );
    expect(messages(events).map((m) => [m.role, m.content])).toEqual([
      ['system', '[call] Call ended · 1:05 · Groq Whisper · Android voice · $0.00022'],
    ]);
    expect(ledger.totals(Date.UTC(2026, 9, 10)).monthCalls).toBe(1);
    expect(onCosted).toHaveBeenCalledTimes(1);
  });

  it('writes no cost line, only that it never connected, for an ElevenLabs agent that never opened', async () => {
    const { daemon, events, folder, glue, onCosted } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    glue.callEnded({
      init: init(chatId),
      chatId,
      startedAt: Date.UTC(2026, 9, 4, 12),
      endedAt: Date.UTC(2026, 9, 4, 12, 0, 12),
      engine: {
        backend: 'elevenlabs',
        model: 'claude-sonnet-5-5',
        tokens: null,
        stt: null,
        agentSeconds: 0,
      },
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(messages(events).map((m) => m.content)).toEqual([
      '[call] Call ended · it never connected',
    ]);
    expect(onCosted).not.toHaveBeenCalled();
  });

  it('says why a call ended in error, in the chat, before the call line', async () => {
    const { daemon, events, folder, glue } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    const failure = 'ElevenLabs is out of credits. Switch provider in Settings → Voice calls.';
    glue.callEnded({
      init: init(chatId),
      chatId,
      startedAt: Date.UTC(2026, 9, 4, 12),
      endedAt: Date.UTC(2026, 9, 4, 12, 0, 12),
      engine: {
        backend: 'elevenlabs',
        model: 'claude-sonnet-5-5',
        tokens: null,
        stt: null,
        agentSeconds: 0,
      },
      failure,
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(messages(events).map((m) => m.content)).toEqual([
      `[call] ${failure}`,
      '[call] Call ended · it never connected',
    ]);
  });

  it('writes the reason a call was refused before it dialled as one line in the chat', async () => {
    const { daemon, events, folder, glue } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    const message = 'OpenAI is out of credits. Switch provider in Settings → Voice calls.';
    glue.callRefused({ chatId, message });
    await new Promise((r) => setTimeout(r, 20));
    expect(messages(events).map((m) => m.content)).toEqual([`[call] ${message}`]);
  });

  it('does not write an empty or punctuation-only utterance as the user speaking', async () => {
    const { daemon, events, folder, glue } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    const tl = glue.makeTimeline(init(chatId));
    for (const blank of ['', '   ', '…', '...', ' . ', '?']) {
      const turn = tl.beginTurn(chatId, 'user');
      turn.set(blank);
      turn.finish();
    }
    expect(messages(events)).toEqual([]);
  });

  describe('one line per call (spec/07 § Call lines)', () => {
    const at = (m: number, sec = 0) => Date.UTC(2026, 9, 4, 12, m, sec);
    const gemini = {
      backend: 'gemini' as const,
      model: 'models/gemini-2.5-flash-native-audio-preview-12-2025',
      tokens: { ...ZERO_TOKENS, audioIn: 3000, textIn: 2000, audioOut: 600 },
      stt: null,
    };
    const record = (over: Partial<CallRecord>): CallRecord => ({
      callId: 'call-1',
      kind: 'agent',
      chatId: 'x',
      state: 'live',
      surfaceId: 'web-1',
      surfaceKind: 'web',
      sessionId: 's1',
      startedAt: at(0),
      rev: 1,
      ...over,
    });
    const directPart = (chatId: string, sessionId: string, from: number, to: number) =>
      costDirectCall({
        sessionId,
        chatId,
        surfaceKind: 'mobile',
        startedAt: from,
        endedAt: to,
        usage: {
          stt: { engine: 'groq', model: 'whisper-large-v3-turbo', utteranceSeconds: [3, 4] },
          tts: { engine: 'android', model: 'android-tts', requests: 0, characters: 0 },
        },
      });

    it('a call moved to another device says so, starts once and ends with one line for both sessions', async () => {
      const openCalls = new Set(['call-1']);
      const { daemon, events, folder, glue, ledger } = setup({
        callOpen: (id) => openCalls.has(id),
      });
      const chatId = await daemon.spawner.spawn({ folder });
      events.length = 0;
      glue.callStarted(init(chatId), 'call-1');
      const onWeb = record({ chatId });
      const onPhone = record({
        chatId,
        state: 'connecting',
        surfaceId: 'phone-1',
        surfaceKind: 'mobile',
        sessionId: null,
        rev: 2,
      });
      glue.callRecordChanged(onWeb, onPhone);
      glue.callEnded({
        init: init(chatId),
        callId: 'call-1',
        chatId,
        startedAt: at(0),
        endedAt: at(1),
        engine: gemini,
      });
      glue.callStarted(init(chatId), 'call-1');
      openCalls.delete('call-1');
      glue.callRecordChanged(
        { ...onPhone, state: 'live', sessionId: 's2' },
        { ...onPhone, state: 'ended', sessionId: 's2', rev: 3 },
      );
      glue.callEnded({
        init: init(chatId),
        callId: 'call-1',
        chatId,
        startedAt: at(1),
        endedAt: at(2),
        engine: gemini,
      });
      await new Promise((r) => setTimeout(r, 20));
      expect(messages(events).map((m) => m.content)).toEqual([
        '[call] Call started',
        '[call] Call moved to the phone',
        '[call] Call ended · 2:00 · Gemini Flash · $0.034 · 10,000 tokens in / 1,200 out',
      ]);
      // Each session's spend stays on the ledger.
      expect(ledger.totals(Date.UTC(2026, 9, 10)).monthUsd).toBeCloseTo(0.0344, 6);
    });

    it('a direct call that ran on two devices has one line, from its first start to its last end', async () => {
      const openCalls = new Set(['call-1']);
      const { daemon, events, folder, glue } = setup({ callOpen: (id) => openCalls.has(id) });
      const chatId = await daemon.spawner.spawn({ folder });
      events.length = 0;
      glue.directCallStarted({ chatId, callId: 'call-1' });
      glue.directCallEnded(directPart(chatId, 'call-1', at(0), at(1, 5)), 'call-1');
      // The call's new device opens its line: no second `Call started`.
      glue.directCallStarted({ chatId, callId: 'call-1' });
      openCalls.delete('call-1');
      glue.directCallEnded(directPart(chatId, 'call-1', at(1, 6), at(3)), 'call-1');
      expect(messages(events).map((m) => m.content)).toEqual([
        '[call] Call started',
        '[call] Call ended · 3:00 · Groq Whisper · Android voice · $0.00044',
      ]);
    });

    it('a direct call whose part arrives before its hang-up still gets its line, once every device has reported', async () => {
      const openCalls = new Set(['call-1']);
      const { daemon, events, folder, glue } = setup({ callOpen: (id) => openCalls.has(id) });
      const chatId = await daemon.spawner.spawn({ folder });
      const onPhone: CallRecord = {
        callId: 'call-1',
        kind: 'direct',
        chatId,
        state: 'live',
        surfaceId: 'phone',
        surfaceKind: 'mobile',
        sessionId: null,
        startedAt: at(0),
        rev: 1,
      };
      const onWeb: CallRecord = { ...onPhone, surfaceId: 'web', surfaceKind: 'web', rev: 2 };
      const lines = (): string[] =>
        messages(events)
          .map((m) => m.content)
          .filter((c) => c.includes('Call ended'));
      events.length = 0;
      glue.directCallEnded(directPart(chatId, 'call-1', at(0), at(1)), 'call-1');
      expect(lines()).toEqual([]);
      openCalls.delete('call-1');
      glue.callRecordChanged(onPhone, { ...onPhone, state: 'ended', rev: 2 });
      expect(lines()).toHaveLength(1);

      // Moved once: the first device's part alone does not write the line.
      openCalls.add('call-2');
      const second = (r: CallRecord): CallRecord => ({ ...r, callId: 'call-2' });
      events.length = 0;
      glue.callRecordChanged(second(onPhone), second(onWeb));
      glue.directCallEnded(directPart(chatId, 'call-2', at(0), at(1)), 'call-2');
      openCalls.delete('call-2');
      glue.callRecordChanged(second(onWeb), { ...second(onWeb), state: 'ended', rev: 3 });
      expect(lines()).toEqual([]);
      glue.directCallEnded(directPart(chatId, 'call-2', at(1, 6), at(3)), 'call-2');
      expect(lines()).toHaveLength(1);
    });

    it('a paused call that is resumed says Call unpaused, and does not start again', async () => {
      const openCalls = new Set(['call-1']);
      const { daemon, events, folder, glue } = setup({ callOpen: (id) => openCalls.has(id) });
      const chatId = await daemon.spawner.spawn({ folder });
      events.length = 0;
      glue.directCallStarted({ chatId, callId: 'call-1' });
      const live = record({ chatId, kind: 'direct', sessionId: null, surfaceKind: 'mobile' });
      const paused = { ...live, state: 'paused' as const, pauseReason: 'button' as const, rev: 2 };
      glue.callRecordChanged(live, paused);
      glue.callRecordChanged(paused, { ...live, state: 'connecting', rev: 3 });
      glue.directCallStarted({ chatId, callId: 'call-1' });
      expect(messages(events).map((m) => m.content)).toEqual([
        '[call] Call started',
        '[call] Call unpaused',
      ]);
    });

    it('a call the host reloaded after a restart is not started again when it reopens', async () => {
      const { daemon, events, folder, glue } = setup({
        callOpen: () => true,
        callFromPreviousRun: (id) => id === 'call-1',
      });
      const chatId = await daemon.spawner.spawn({ folder });
      events.length = 0;
      glue.directCallStarted({ chatId, callId: 'call-1' });
      glue.directCallStarted({ chatId, callId: 'call-2' });
      expect(messages(events).map((m) => m.content)).toEqual(['[call] Call started']);
    });

    it('a call whose session ending ended it: the part comes first, then the record, and the line is written', async () => {
      const openCalls = new Set(['call-1']);
      const { daemon, events, folder, glue } = setup({ callOpen: (id) => openCalls.has(id) });
      const chatId = await daemon.spawner.spawn({ folder });
      events.length = 0;
      glue.callEnded({
        init: init(chatId),
        callId: 'call-1',
        chatId,
        startedAt: at(0),
        endedAt: at(1),
        engine: gemini,
      });
      await new Promise((r) => setTimeout(r, 20));
      expect(messages(events)).toEqual([]);
      openCalls.delete('call-1');
      const live = record({ chatId, sessionId: init(chatId).sessionId });
      glue.callRecordChanged(live, { ...live, state: 'ended', rev: 2 });
      expect(messages(events).map((m) => m.content)).toEqual([
        '[call] Call ended · 1:00 · Gemini Flash · $0.017 · 5,000 tokens in / 600 out',
      ]);
    });

    it('a part that arrives after the line is written is not a second line', async () => {
      const { daemon, events, folder, glue, ledger } = setup({ callOpen: () => false });
      const chatId = await daemon.spawner.spawn({ folder });
      events.length = 0;
      glue.directCallEnded(directPart(chatId, 'call-1', at(0), at(1)), 'call-1');
      glue.directCallEnded(directPart(chatId, 'call-1', at(0, 2), at(1)), 'call-1');
      expect(messages(events).map((m) => m.content)).toEqual([
        '[call] Call ended · 1:00 · Groq Whisper · Android voice · $0.00022',
      ]);
      expect(ledger.totals(Date.UTC(2026, 9, 10)).monthCalls).toBe(2);
    });

    it('a report sent again, its answer lost, is costed once', async () => {
      const { daemon, folder, glue, ledger } = setup({ callOpen: () => false });
      const chatId = await daemon.spawner.spawn({ folder });
      glue.directCallEnded(directPart(chatId, 'call-1', at(0), at(1)), 'call-1');
      glue.directCallEnded(directPart(chatId, 'call-1', at(0), at(1)), 'call-1');
      expect(ledger.totals(Date.UTC(2026, 9, 10)).monthCalls).toBe(1);
    });

    it('an agent call ended while paused writes its line from the sessions it ran', async () => {
      const openCalls = new Set(['call-1']);
      const { daemon, events, folder, glue } = setup({ callOpen: (id) => openCalls.has(id) });
      const chatId = await daemon.spawner.spawn({ folder });
      events.length = 0;
      glue.callEnded({
        init: init(chatId),
        callId: 'call-1',
        chatId,
        startedAt: at(0),
        endedAt: at(1),
        engine: gemini,
      });
      await new Promise((r) => setTimeout(r, 20));
      expect(messages(events)).toEqual([]);
      openCalls.delete('call-1');
      const paused = record({ chatId, state: 'paused', sessionId: null });
      glue.callRecordChanged(paused, { ...paused, state: 'ended', rev: 2 });
      expect(messages(events).map((m) => m.content)).toEqual([
        '[call] Call ended · 1:00 · Gemini Flash · $0.017 · 5,000 tokens in / 600 out',
      ]);
    });
  });

  describe('after the call has ended (spec/07 § Answers after hang-up, § Call lines)', () => {
    const results = (events: WireEvent[]) =>
      events.filter(
        (e): e is Extract<WireEvent, { type: 'voice.result' }> => e.type === 'voice.result',
      );
    const lines = (events: WireEvent[]) =>
      messages(events)
        .filter((m) => m.role === 'system')
        .map((m) => m.content);
    const endCall = (glue: ReturnType<typeof setup>['glue'], chatId: string) =>
      glue.callEnded({
        init: init(chatId),
        chatId,
        startedAt: Date.UTC(2026, 9, 4, 12),
        endedAt: Date.UTC(2026, 9, 4, 12, 4, 12),
        engine: { backend: 'local', model: 'local', tokens: null, stt: null },
      });

    it('a call opening leaves a quiet Call started line', async () => {
      const { daemon, events, folder, glue } = setup();
      const chatId = await daemon.spawner.spawn({ folder });
      events.length = 0;
      glue.callStarted(init(chatId));
      expect(lines(events)).toEqual(['[call] Call started']);
    });

    it('a direct call opening leaves the same line', async () => {
      const { daemon, events, folder, glue } = setup();
      const chatId = await daemon.spawner.spawn({ folder });
      events.length = 0;
      glue.directCallStarted({ chatId });
      expect(lines(events)).toEqual(['[call] Call started']);
    });

    it('a provider limit leaves a line saying the call carried on in a new session', async () => {
      const { daemon, events, folder, glue } = setup();
      const chatId = await daemon.spawner.spawn({ folder });
      events.length = 0;
      glue.providerSessionSwitched({ init: init(chatId), chatId });
      expect(lines(events)).toEqual(['[call] Switched to a new call']);
    });

    it('the end line is the cost line, one line, saying a job is still running', async () => {
      const { daemon, events, folder, glue, byId, holdTurns } = setup();
      const chatId = await daemon.spawner.spawn({ folder });
      const { session } = fakeSession(chatId);
      byId.set('sess-1', session);
      holdTurns();
      glue.link.passToAgent({ sessionId: 'sess-1', chatId, request: 'Add milk', source });
      events.length = 0;
      endCall(glue, chatId);
      expect(lines(events)).toEqual(['[call] Call ended · 4:12 · Local · $0 · 1 answer to come']);
    });

    it('says how many hand-offs are still running when there are several', async () => {
      const { daemon, events, folder, glue, byId, holdTurns } = setup();
      const chatId = await daemon.spawner.spawn({ folder });
      byId.set('sess-1', fakeSession(chatId).session);
      holdTurns();
      glue.link.passToAgent({ sessionId: 'sess-1', chatId, request: 'one', source });
      glue.link.passToAgent({ sessionId: 'sess-1', chatId, request: 'two', source });
      events.length = 0;
      endCall(glue, chatId);
      expect(lines(events)[0]).toMatch(/ · 2 answers to come$/);
    });

    it('a call that ran in two ElevenLabs conversations has both charges added in its one line', async () => {
      const lookup = vi.fn(
        async (id: string): Promise<RealCharge> =>
          id === 'conv-1'
            ? { credits: 100, usd: null, creditsLeft: 900 }
            : { credits: 40, usd: null, creditsLeft: 860 },
      );
      const { daemon, events, folder, glue } = setup({ lookupRealCharge: lookup });
      const chatId = await daemon.spawner.spawn({ folder });
      events.length = 0;
      glue.callEnded({
        init: init(chatId),
        chatId,
        startedAt: Date.UTC(2026, 9, 4, 12),
        endedAt: Date.UTC(2026, 9, 4, 13, 2),
        engine: {
          backend: 'elevenlabs',
          model: 'claude-haiku-4-5',
          tokens: ZERO_TOKENS,
          stt: null,
          agentSeconds: 3725,
          conversationIds: ['conv-1', 'conv-2'],
        },
      });
      await vi.waitFor(() => expect(lines(events)).toHaveLength(1));
      expect(lookup).toHaveBeenCalledTimes(2);
      expect(lines(events)[0]).toBe(
        '[call] Call ended · 62:00 · ElevenLabs Haiku · 140 credits · 860 left this month',
      );
    });

    it('a call that ends owing nothing says nothing is running', async () => {
      const { daemon, events, folder, glue } = setup();
      const chatId = await daemon.spawner.spawn({ folder });
      events.length = 0;
      endCall(glue, chatId);
      expect(lines(events)).toEqual(['[call] Call ended · 4:12 · Local · $0']);
    });

    it('a hand-off answered after hang-up reaches the user, and is still on its chat row', async () => {
      const { daemon, events, folder, glue, byId, holdTurns, releaseTurns } = setup();
      const chatId = await daemon.spawner.spawn({ folder });
      byId.set('sess-1', fakeSession(chatId).session);
      holdTurns();
      glue.link.passToAgent({ sessionId: 'sess-1', chatId, request: 'Add milk', source });
      byId.delete('sess-1');
      endCall(glue, chatId);
      expect(results(events)).toEqual([]);
      releaseTurns();
      await vi.waitFor(() => expect(results(events)).toHaveLength(1));
      // A call on a computer: no device named, the server's reach rules decide.
      expect(results(events)[0]).toEqual({
        type: 'voice.result',
        chatId,
        message: 'agent says hi',
      });
      expect(handoffs(events).at(-1)).toMatchObject({ state: 'answered', answer: 'agent says hi' });
    });

    it('a long answer after hang-up reaches the user whole, with no cut', async () => {
      const { daemon, events, folder, glue, byId, holdTurns, releaseTurns } = setup();
      const chatId = await daemon.spawner.spawn({ folder });
      byId.set('sess-1', fakeSession(chatId).session);
      holdTurns();
      glue.link.passToAgent({ sessionId: 'sess-1', chatId, request: 'a long answer', source });
      byId.delete('sess-1');
      endCall(glue, chatId);
      releaseTurns();
      await vi.waitFor(() => expect(results(events)).toHaveLength(1));
      const message = results(events)[0]!.message as string;
      expect(message.length).toBeGreaterThan(6000);
      expect(message.endsWith('long answer')).toBe(true);
      expect(message).not.toContain('the rest is in the chat');
    });

    it('an answer after a call on a voice device names that device, so it is said there', async () => {
      const { daemon, events, folder, glue, byId, holdTurns, releaseTurns } = setup();
      const chatId = await daemon.spawner.spawn({ folder });
      byId.set('sess-1', fakeSession(chatId).session);
      holdTurns();
      glue.link.passToAgent({
        sessionId: 'sess-1',
        chatId,
        request: 'Add milk',
        source: { kind: 'voice-device', deviceId: 'kitchen' },
      });
      byId.delete('sess-1');
      endCall(glue, chatId);
      releaseTurns();
      await vi.waitFor(() => expect(results(events)).toHaveLength(1));
      expect(results(events)[0]).toMatchObject({ chatId, deviceId: 'kitchen' });
    });

    it('a hand-off that fails after hang-up reaches the user with the failure', async () => {
      const { daemon, events, folder, glue, byId } = setup();
      const chatId = await daemon.spawner.spawn({ folder });
      byId.set('sess-1', fakeSession(chatId).session);
      daemon.intake.sendInput = (): Promise<void> => Promise.reject(new Error('the agent is gone'));
      glue.link.passToAgent({ sessionId: 'sess-1', chatId, request: 'Add milk', source });
      byId.delete('sess-1');
      endCall(glue, chatId);
      await vi.waitFor(() => expect(results(events)).toHaveLength(1));
      expect(results(events)[0]!.message).toBe('"Add milk" failed: the agent is gone');
    });

    it('a call still open gets its answer pushed, not sent after hang-up', async () => {
      const { daemon, events, folder, glue, byId, open, holdTurns, releaseTurns } = setup();
      const chatId = await daemon.spawner.spawn({ folder });
      const { session, pushed } = fakeSession(chatId);
      byId.set('sess-1', session);
      open.push(session);
      holdTurns();
      glue.link.passToAgent({ sessionId: 'sess-1', chatId, request: 'Add milk', source });
      releaseTurns();
      await vi.waitFor(() => expect(pushed).toHaveLength(1));
      expect(results(events)).toEqual([]);
    });

    it('a message to another chat that has not answered counts as a job still running', async () => {
      const { daemon, events, folder, glue, listing, replies } = setup();
      const chatId = await daemon.spawner.spawn({ folder });
      const other = await daemon.spawner.spawn({ folder });
      listing.push({ chatId: other, name: 'Garden', status: 'active' } as ChatEntry);
      const sent = await glue.link.sendToChat({
        sessionId: 'sess-1',
        chatId,
        chat: 'Garden',
        message: 'water the ferns',
      });
      if (!sent.ok) throw new Error('not sent');
      events.length = 0;
      endCall(glue, chatId);
      expect(lines(events)[0]).toMatch(/ · 1 answer to come$/);
      replies.get(other)!.resolve('done');
      await sent.reply;
    });

    it('an unreachable chat is logged, not thrown into the provider', async () => {
      const { glue } = setup();
      expect(() => glue.link.afterHangup({ chatId: 'nope', source, text: 'late' })).not.toThrow();
    });
  });

  it('puts the line in the chat the moment the call ends, whatever the agent is doing', async () => {
    const { daemon, events, folder, glue, holdTurns, releaseTurns } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    holdTurns();
    const turn = daemon.intake.sendInput({
      chatId,
      message: 'one',
      localId: randomUUID(),
      voicePrefix: '[voice hand-off • web] ',
    });
    await vi.waitFor(() => expect(messages(events).some((m) => m.role === 'assistant')).toBe(true));
    glue.callEnded({
      init: init(chatId),
      chatId,
      startedAt: Date.UTC(2026, 9, 4, 12),
      endedAt: Date.UTC(2026, 9, 4, 12, 0, 10),
      engine: { backend: 'local', model: 'local', tokens: null, stt: null },
    });
    expect(
      messages(events)
        .filter((m) => m.role === 'system')
        .map((m) => m.content),
    ).toEqual(['[call] Call ended · 0:10 · Local · $0']);
    releaseTurns();
    await turn;
  });
});

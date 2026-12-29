// A chat stuck "running" for hours with an empty "Automated message" row (chat 01M9FX3Q…, 12 Dec 2026): the
// agent spoke with nothing asked of it, which opened a turn of its own with an empty prompt; that turn belongs to
// no ledger entry, so the agent's exit did not end it, and Stop waited on it for ever.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import { goalSetOf } from '../src/chat/goalSet.js';
import { Daemon } from '../src/chatRunner.js';
import { HIDDEN_IDLE_CLOSE_MS } from '../src/session/ChatSession.js';
import { chatFrames, createChatCommands } from '../src/link/chatCommands.js';
import { createMetaStore } from '../src/meta.js';
import { chatInputToSendOptions, type SendInputOptions } from '../src/sendOptions.js';
import { ChatPermissionMode } from '../src/permissionMode.js';
import type { SdkBackend } from '../src/sdkBackend.js';
import type { ProviderSession, SessionEvent, SessionMessage } from '../src/providers/session.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';

/** An agent process the test speaks for: it says what it is told to, and answers a stop only when told to. */
function agent(over: { stopHangs?: boolean } = {}) {
  let handler: (event: SessionEvent) => unknown = () => undefined;
  const sent: SessionMessage[] = [];
  let closes = 0;
  const session: ProviderSession = {
    takes: { steer: true, afterTurn: true },
    given: new Set(),
    onEvent: (h) => {
      handler = h;
    },
    send: (m) => {
      sent.push(m);
    },
    cancel: () => Promise.resolve(false),
    interrupt: () => Promise.resolve(),
    stop: () => (over.stopHangs ? new Promise<void>(() => undefined) : Promise.resolve()),
    settings: () => Promise.resolve(),
    outputBytes: () => 0,
    markSettled: () => undefined,
    close: () => {
      closes += 1;
      queueMicrotask(() => void handler({ type: 'exited', code: null, signal: 'SIGKILL' }));
    },
  };
  const say = (event: SessionEvent): unknown => handler(event);
  const speak = (
    ...envelopes: Array<{ type: string; content?: string; sessionId?: string; raw?: unknown }>
  ) => say({ type: 'output', output: { envelopes } });
  return { session, sent, say, speak, closed: () => closes };
}

async function setup(over: { stopHangs?: boolean; hidden?: boolean } = {}) {
  const a = agent(over);
  const backend = {
    run: () => {
      throw new Error('sessions only');
    },
    openChatSession: () => Promise.resolve(a.session),
  } as unknown as SdkBackend;
  const events: WireEvent[] = [];
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-stuck-f-')));
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore: createMetaStore(mkdtempSync(join(tmpdir(), 'patch-stuck-'))),
    sdkBackend: backend,
    ...withAvailability(fakeAccountService()),
    emit: (e) => events.push(e),
    logger: pino({ level: 'silent' }),
    generateChatId: () => 'chat-1',
    sessionStopGraceMs: 100,
  });
  const chatId = await daemon.spawner.spawn({ folder, ...(over.hidden ? { hidden: true } : {}) });
  // A first turn, answered and settled, so the agent is idle.
  const first = daemon.intake.sendInput({ chatId, message: 'hello', localId: 'l1' });
  await vi.waitFor(() => expect(a.sent).toHaveLength(1));
  const uuid = a.sent[0]!.uuid;
  await a.say({ type: 'started', uuid });
  await a.speak({ type: 'assistant', content: 'hi', sessionId: 's1' }, { type: 'result' });
  await a.say({ type: 'completed', uuid });
  await a.say({ type: 'idle' });
  await first;
  await vi.waitFor(() => expect(daemon.chatState.get(chatId)?.activity).toBe('idle'));
  return { ...a, daemon, events, chatId };
}

const userRows = (events: WireEvent[]) =>
  events.filter((e) => e.type === 'chat.message' && e.role === 'user');

afterEach(() => vi.restoreAllMocks());

describe('the agent speaking with nothing asked of it', () => {
  it('opens a turn without writing an empty message row', async () => {
    const t = await setup();
    await t.speak({ type: 'assistant', content: 'a background task finished' });
    expect(t.daemon.chatState.get(t.chatId)?.activity).toBe('running');
    expect(userRows(t.events).filter((e) => e.type === 'chat.message' && e.content === '')).toEqual(
      [],
    );
    expect(userRows(t.events)).toHaveLength(1);
    t.daemon.shutdown();
  });

  it('is not opened by housekeeping the agent says while idle, which nothing would ever end', async () => {
    const t = await setup();
    await t.speak({ type: 'system', raw: { type: 'system', subtype: 'commands_changed' } });
    expect(t.daemon.chatState.get(t.chatId)?.activity).not.toBe('running');
    expect(t.daemon.hostFacts.snapshot().chats.find((c) => c.chatId === t.chatId)).toBeUndefined();
    t.daemon.shutdown();
  });

  it('is ended when the agent exits, so the chat does not stay running', async () => {
    const t = await setup();
    await t.speak({ type: 'assistant', content: 'a background task finished' });
    expect(t.daemon.chatState.get(t.chatId)?.activity).toBe('running');
    t.session.close();
    await vi.waitFor(() => expect(t.daemon.chatState.get(t.chatId)?.activity).not.toBe('running'));
    t.daemon.shutdown();
  });

  it('is ended by Stop even when the agent never answers it', async () => {
    const t = await setup({ stopHangs: true });
    await t.speak({ type: 'assistant', content: 'a background task finished' });
    const stopped = t.daemon.stopChat(t.chatId, 'user');
    const outcome = await Promise.race([
      stopped.then(() => 'stopped'),
      new Promise((r) => setTimeout(() => r('hung'), 3000)),
    ]);
    expect(outcome).toBe('stopped');
    expect(t.daemon.chatState.get(t.chatId)?.activity).not.toBe('running');
    t.daemon.shutdown();
  });
});

describe('an agent process nobody is waiting for', () => {
  it('goes soon after a hidden chat finishes, and stays for an hour after one a person can see', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const hidden = await setup({ hidden: true });
      const shown = await setup();
      await vi.advanceTimersByTimeAsync(HIDDEN_IDLE_CLOSE_MS + 1000);
      expect(hidden.closed()).toBe(1);
      expect(shown.closed()).toBe(0);
      hidden.daemon.shutdown();
      shown.daemon.shutdown();
    } finally {
      vi.useRealTimers();
    }
  });
});

type Rig = Awaited<ReturnType<typeof setup>>;

const send = (t: Rig, localId: string, over: Partial<SendInputOptions> = {}) =>
  t.daemon.intake.sendInput({ chatId: t.chatId, message: localId, localId, ...over });

/** Start a turn and have the agent work through it. */
async function answered(t: Rig, start: () => Promise<void>): Promise<void> {
  const n = t.sent.length;
  const turn = start();
  await vi.waitFor(() => expect(t.sent).toHaveLength(n + 1));
  const uuid = t.sent[n]!.uuid;
  await t.say({ type: 'started', uuid });
  await t.speak({ type: 'assistant', content: 'ok', sessionId: 's1' }, { type: 'result' });
  await t.say({ type: 'completed', uuid });
  await t.say({ type: 'idle' });
  await turn;
}

describe('a restricted turn that is over', () => {
  it('leaves the chat restricted, across a turn of its own and a restart, until a person writes', async () => {
    const t = await setup();
    const prompt = (localId: string, restricted: boolean) =>
      answered(t, () => send(t, localId, restricted ? { restricted } : {}));
    // A job write is marked from this (`control/jobs.ts`), and a marked script job is refused.
    const restricted = () => t.daemon.permissionMode.restrictedNow(t.chatId);

    await prompt('l2', true);
    expect(restricted()).toBe(true);
    await t.speak({ type: 'assistant', content: 'a background task finished' });
    expect(restricted()).toBe(true);
    await t.speak({ type: 'result' });
    // What a restarted host reads from the ledger.
    expect(new ChatPermissionMode(t.daemon).restrictedNow(t.chatId)).toBe(true);
    // A person's own goal and loop do not take the mark; what the agent arms does.
    await t.daemon.goals.setProse(t.chatId, 'mine', undefined, true);
    expect(t.daemon.chatState.get(t.chatId)?.goalSet?.restricted).toBeUndefined();
    await t.daemon.goals.setProse(t.chatId, null, undefined, true);
    await t.daemon.goals.setProse(t.chatId, 'its own');
    expect(t.daemon.chatState.get(t.chatId)?.goalSet?.restricted).toBe(true);
    await t.daemon.goals.setProse(t.chatId, null);
    t.daemon.wakes.schedule(t.chatId, { in: '1h', message: 'mine' }, true);
    expect(t.daemon.wake.peek(t.chatId)?.restricted).toBeUndefined();
    t.daemon.wakes.cancel(t.chatId);
    // The same through the server, which says when an agent asked.
    const from = createChatCommands(t.daemon, pino({ level: 'silent' }));
    const at = { chatId: t.chatId };
    const goals = goalSetOf([{ text: 'g' }]);
    const loop = { message: 'go', every: '10m' };
    const todos = [{ text: 'one', status: 'pending' as const }];
    const marks = async (by: { origin?: 'machine' }) => {
      await chatFrames['chat.goal_request'](from, {
        type: 'chat.goal_request',
        ...at,
        goals,
        ...by,
      });
      chatFrames['chat.loop_request'](from, { type: 'chat.loop_request', ...at, loop, ...by });
      chatFrames['chat.todos_request'](from, { type: 'chat.todos_request', ...at, todos, ...by });
      const state = t.daemon.chatState.get(t.chatId);
      const found = [
        state?.goalSet?.restricted,
        t.daemon.wake.peek(t.chatId)?.restricted,
        state?.todosRestricted,
      ];
      await t.daemon.goals.setProse(t.chatId, null);
      t.daemon.wakes.cancel(t.chatId);
      return found.map((mark) => mark === true);
    };
    expect(await marks({})).toEqual([false, false, false]);
    expect(await marks({ origin: 'machine' })).toEqual([true, true, true]);
    await prompt('l3', false);
    expect(restricted()).toBe(false);
    expect(new ChatPermissionMode(t.daemon).restrictedNow(t.chatId)).toBe(false);
    t.daemon.shutdown();
  });

  it('is lifted by a person or a sender with its own mark, not by a message that carries none', async () => {
    const t = await setup();
    const restricted = () => t.daemon.permissionMode.restrictedNow(t.chatId);
    const view = chatInputToSendOptions({
      type: 'chat.input',
      chatId: t.chatId,
      message: 'from a view',
      localId: 'view',
      source: { kind: 'view', viewId: 'v1' },
    });

    await answered(t, () => send(t, 'outside', { restricted: true }));
    await answered(t, () => t.daemon.intake.sendInput(view));
    expect(restricted()).toBe(true);
    await answered(t, () => send(t, 'how a call ended', { origin: 'machine' }));
    expect(restricted()).toBe(true);
    await answered(t, () => send(t, 'again', { retryOfSeq: 1 }));
    expect(restricted()).toBe(true);

    await answered(t, () => send(t, 'a wake', { origin: 'machine', restricted: false }));
    expect(restricted()).toBe(false);
    await answered(t, () => send(t, 'how another ended', { origin: 'machine' }));
    expect(restricted()).toBe(false);
    t.daemon.shutdown();
  });

  it('is still over the answer to a card it raised', async () => {
    const t = await setup();
    const restricted = () => t.daemon.permissionMode.restrictedNow(t.chatId);
    const ask = (title: string) =>
      t.daemon.decisions.post(t.chatId, [{ card: { kind: 'yesno', title }, images: [] }])[0]!;
    const yes = (id: string) =>
      answered(t, () =>
        t.daemon.decisions.settle(t.chatId, id, { action: 'answer', picks: ['Yes'] }),
      );

    await answered(t, () => send(t, 'outside', { restricted: true }));
    const outside = ask('Carry on?');
    expect(t.daemon.stateEvent.build(t.chatId)!.decisions![0]).not.toHaveProperty('restricted');
    await answered(t, () => send(t, 'mine'));
    const own = ask('Merge it?');

    await yes(outside);
    expect(restricted()).toBe(true);
    await yes(own);
    expect(restricted()).toBe(false);
    t.daemon.shutdown();
  });

  it('is not lifted inside a turn the agent opened by itself: what arrives waits for its end', async () => {
    const t = await setup();
    await answered(t, () => send(t, 'outside', { restricted: true }));
    await t.say({ type: 'busy' });
    await t.speak({ type: 'assistant', content: 'a background task finished' });
    const before = t.closed();
    const n = t.sent.length;
    const mine = send(t, 'mine');
    await vi.waitFor(() =>
      expect(t.events.some((e) => e.type === 'chat.input_ack' && e.localId === 'mine')).toBe(true),
    );
    expect(t.sent).toHaveLength(n);
    expect(t.daemon.permissionMode.restrictedNow(t.chatId)).toBe(true);

    await t.speak({ type: 'result' });
    await t.say({ type: 'idle' });
    // It goes to a process of its own: the one before was started for restricted turns.
    await vi.waitFor(() => expect(t.sent.slice(n).map((m) => m.localId)).toEqual(['mine']));
    expect(t.closed()).toBe(before + 1);
    expect(t.daemon.permissionMode.restrictedNow(t.chatId)).toBe(false);
    const { uuid } = t.sent[n]!;
    await t.say({ type: 'started', uuid });
    await t.speak({ type: 'result' });
    await t.say({ type: 'completed', uuid });
    await t.say({ type: 'idle' });
    await mine;
    t.daemon.shutdown();
  });
});

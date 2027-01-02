import { describe, expect, it, vi } from 'vitest';
import type { CallRecord, SensitiveActionsMode, WireEvent } from '@patch/wire';
import { createHostAsks } from '../src/host-asks.js';
import { CallRelay } from '../src/ws/call-relay.js';
import { CallSwitcher } from '../src/ws/call-switch.js';
import { permissionsRig } from './helpers/permissions-rig.js';

const live: CallRecord = {
  callId: 'call-1',
  kind: 'agent',
  chatId: 'near',
  state: 'live',
  surfaceId: 'phone',
  surfaceKind: 'mobile',
  sessionId: 's1',
  startedAt: 1,
  rev: 4,
};

/**
 * Two hosts, `h1` with the chat `near` and `h2` with `far` and `other`, none started by another;
 * `old` hosts cannot move calls. Agents may do anything unless `mode` says otherwise.
 */
function build(
  opts: {
    old?: string[];
    offline?: string[];
    unrestricting?: string[];
    starting?: string[];
    /** Hosts the link cannot put a frame to. */
    unreachable?: string[];
    takeTimeoutMs?: number;
    mode?: SensitiveActionsMode;
    /** `near` started `far`, so it reaches it without asking. */
    farStartedHere?: boolean;
  } = {},
) {
  const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn() } as never;
  const toHost: Array<{ hostId: string; event: WireEvent }> = [];
  const send = (hostId: string, event: WireEvent): boolean => {
    toHost.push({ hostId, event });
    return !(opts.unreachable ?? []).includes(hostId);
  };
  // The host link the asks listen to: what a host says is heard here, and a host that drops is told here.
  const heard: Array<(event: WireEvent, from: string | null) => void> = [];
  const dropped: Array<(hostId: string, status: 'online' | 'offline') => void> = [];
  const hostAsks = createHostAsks({
    hostLink: {
      sendTo: (hostId, _surfaceId, event) => send(hostId, event),
      hostFor: () => ({ hostId: null }),
      onEvent: (h) => (heard.push(h), () => undefined),
      onHostStatus: (h) => (dropped.push(h), () => undefined),
      onHostForgotten: () => () => undefined,
    },
    idGenerator: () => `take-${heard.length}-${toHost.length}`,
    logger: { warn: vi.fn() },
    refuseAway: (hostId) => ({ error: 'host_offline', message: `${hostId} is away`, hostId }),
  });
  const hear = (event: WireEvent, from: string): void => heard.forEach((h) => h(event, from));
  const drop = (hostId: string): void => dropped.forEach((h) => h(hostId, 'offline'));
  const chats: Record<
    string,
    { hostId: string; name: string | null; folder: string; parentChatId?: string }
  > = {
    near: { hostId: 'h1', name: 'Near', folder: '/a' },
    far: {
      hostId: 'h2',
      name: null,
      folder: '/work/garden',
      ...(opts.farStartedHere ? { parentChatId: 'near' } : {}),
    },
    other: { hostId: 'h2', name: 'Other', folder: '/b' },
  };
  const { permissions, answer } = permissionsRig(
    (chatId) => (chats[chatId] ? ({ chatId, ...chats[chatId] } as never) : undefined),
    opts.mode ?? 'always',
  );
  const calls = new CallRelay({
    isConnected: () => true,
    logger,
    sendToAll: () => 0,
    onMissed: () => undefined,
    sendToHost: (hostId, _surfaceId, event) => send(hostId, event),
    hostOfChat: async (chatId) => chats[chatId]?.hostId,
  });
  const switcher = new CallSwitcher({
    logger,
    calls,
    chat: async (chatId) => chats[chatId],
    permissions,
    restricts: (hostId) => !(opts.unrestricting ?? []).includes(hostId),
    isOnline: (hostId) => !(opts.offline ?? []).includes(hostId),
    callMoves: (hostId) => ![...(opts.old ?? []), ...(opts.starting ?? [])].includes(hostId),
    hostDescribed: (hostId) => !(opts.starting ?? []).includes(hostId),
    hostLabel: (hostId) => `Computer ${hostId}`,
    refuseAway: (hostId) => ({
      error: 'host_offline',
      message: `Computer ${hostId} is offline`,
      hostId,
    }),
    hostAsks,
    ...(opts.takeTimeoutMs !== undefined ? { takeTimeoutMs: opts.takeTimeoutMs } : {}),
    sendToHost: send,
    sendToSurface: () => true,
  });
  calls.fromHost('h1', { type: 'call.record', record: live });
  const sent = (type: string) => toHost.filter((s) => s.event.type === type);
  return { calls, switcher, sent, answer, hear, drop };
}

const settle = () => new Promise((r) => setTimeout(r, 0));

describe('switching a call to another chat', () => {
  it.each(['h1', 'h2'])('refuses when %s cannot move calls yet, and asks nobody', async (old) => {
    const { switcher, sent, calls } = build({ old: [old] });
    expect(await switcher.switchCall('call-1', 'far')).toMatchObject({
      moved: false,
      code: 'host_too_old',
      message: expect.stringContaining(`Computer ${old} needs updating`),
    });
    expect(sent('call.take')).toEqual([]);
    expect(calls.find({ callId: 'call-1' })).toMatchObject({ hostId: 'h1' });
  });

  it('a host still connecting after a server restart is to be tried again, not updated', async () => {
    const { switcher, sent } = build({ starting: ['h2'] });
    expect(await switcher.switchCall('call-1', 'far')).toMatchObject({
      code: 'host_starting',
      message: expect.stringContaining('Try again in a moment'),
    });
    expect(sent('call.take')).toEqual([]);
  });

  describe('when the far computer does not answer the take', () => {
    const early = async (stop: (b: ReturnType<typeof build>) => void, opts = {}) => {
      const b = build(opts);
      const moving = b.switcher.switchCall('call-1', 'far');
      await settle();
      stop(b);
      return { b, result: await moving };
    };

    it('ends the move at once, and lets the computer go, when it drops', async () => {
      const { b, result } = await early((x) => x.drop('h2'));
      expect(result).toMatchObject({
        moved: false,
        message: expect.stringContaining('Computer h2 cannot be reached'),
      });
      expect(b.sent('call.release')).toMatchObject([{ hostId: 'h2', event: { callId: 'call-1' } }]);
      expect(b.calls.find({ callId: 'call-1' })).toMatchObject({ hostId: 'h1' });
    });

    it('ends the move when the frame cannot be put to it', async () => {
      const { result } = await early(() => undefined, { unreachable: ['h2'] });
      expect(result).toMatchObject({
        moved: false,
        message: expect.stringContaining('Computer h2 cannot be reached'),
      });
    });

    it('gives up when it stays silent, and lets the computer go', async () => {
      const { b, result } = await early(() => undefined, { takeTimeoutMs: 20 });
      expect(result).toMatchObject({
        moved: false,
        message: expect.stringContaining('Computer h2 did not answer'),
      });
      expect(b.sent('call.release')).toMatchObject([{ hostId: 'h2' }]);
    });
  });

  it('takes, then releases, naming a chat with no name by its folder; the old host has no say after', async () => {
    const { switcher, sent, calls, hear } = build();
    const moving = switcher.switchCall('call-1', 'far');
    await settle();
    const take = sent('call.take')[0]!;
    expect(take).toMatchObject({ hostId: 'h2', event: { fromName: 'Near', toName: 'garden' } });
    expect(sent('call.release')).toEqual([]);
    expect(await switcher.switchCall('call-1', 'far')).toMatchObject({ code: 'busy' });
    const { requestId } = take.event as { requestId: string };
    const record: CallRecord = { ...live, chatId: 'far', state: 'connecting', rev: 5 };
    // Another host's answer to the same id is not the target's.
    const answer = { type: 'call.take.response' as const, requestId, ok: true, record };
    hear(answer, 'h1');
    expect(sent('call.release')).toEqual([]);
    hear(answer, 'h2');
    expect(await moving).toEqual({ moved: true, callId: 'call-1' });
    expect(sent('call.release')).toMatchObject([{ hostId: 'h1', event: { toName: 'garden' } }]);
    expect(sent('call.release')[0]!.event).not.toHaveProperty('abandoned');
    calls.fromHost('h1', { type: 'call.record', record: { ...live, state: 'ended', rev: 50 } });
    expect(calls.records()).toEqual([record]);
  });

  /** Start the move, let the old host say `change`, then answer that the far host took the call. */
  async function takenWhile(change: Partial<CallRecord>) {
    const b = build();
    const moving = b.switcher.switchCall('call-1', 'far');
    await settle();
    const take = b.sent('call.take')[0]!.event as Extract<WireEvent, { type: 'call.take' }>;
    b.calls.fromHost('h1', { type: 'call.record', record: { ...live, rev: 6, ...change } });
    const record: CallRecord = {
      ...take.record,
      chatId: 'far',
      state: 'connecting',
      rev: take.record.rev + 1,
    };
    const { requestId } = take;
    b.hear({ type: 'call.take.response', requestId, ok: true, record }, 'h2');
    return { ...b, result: await moving };
  }

  it.each<[string, Partial<CallRecord>]>([
    ['ended', { state: 'ended', endReason: 'ended_by_user' }],
    ['paused', { state: 'paused', pauseReason: 'button', sessionId: null }],
    ['taken by another device', { surfaceId: 'desk', surfaceKind: 'desktop' }],
  ])('a call %s while it is being taken stays as the user left it', async (_what, change) => {
    const { result, sent, calls } = await takenWhile(change);
    expect(result).toMatchObject({ moved: false });
    expect(sent('call.release')).toMatchObject([{ hostId: 'h2', event: { abandoned: true } }]);
    expect(calls.records().some((r) => r.chatId === 'far')).toBe(false);
    // A host that missed that still states the call, and is told the same again.
    calls.fromHost('h2', { type: 'call.record', record: { ...live, chatId: 'far', rev: 9 } });
    expect(sent('call.release')).toMatchObject([
      { hostId: 'h2', event: { abandoned: true } },
      { hostId: 'h2', event: { abandoned: true } },
    ]);
  });

  it('what the old host said meanwhile never outranks the record as taken', async () => {
    const { result, calls } = await takenWhile({ state: 'lost' });
    expect(result).toMatchObject({ moved: true });
    expect(calls.records()[0]!.rev).toBeGreaterThan(6);
  });

  it('answers a chat with no call, a chat that does not exist, and the chat it is on', async () => {
    const { switcher, sent } = build();
    const ask = async (fromChatId: string, targetChatId: string) => {
      await switcher.fromHost(
        {
          type: 'patch.call_switch',
          requestId: 'r',
          sourceChatId: 'far',
          fromChatId,
          targetChatId,
        },
        'h2',
      );
      return sent('patch.call_switch.response').at(-1);
    };
    const none = await ask('far', 'near');
    expect(none).toMatchObject({ hostId: 'h2', event: { ok: true } });
    expect(none!.event).not.toHaveProperty('callId');
    expect(await ask('near', 'nowhere')).toMatchObject({
      event: { ok: false, error: { code: 'chat_not_found' } },
    });
    expect(await ask('near', 'near')).toMatchObject({
      event: { ok: false, error: { code: 'already_there' } },
    });
  });
});

describe('acting on a call from a chat on another host', () => {
  const say = {
    type: 'patch.call_action' as const,
    requestId: 'a1',
    sourceChatId: 'far',
    targetChatId: 'far',
    action: { kind: 'say' as const, text: 'hello' },
  };

  it('a line to say goes to the voice agent call the user is on, and its answer back to the asker', async () => {
    const { switcher, sent } = build();
    await switcher.fromHost(say, 'h2');
    expect(sent('patch.call_action')).toMatchObject([
      { hostId: 'h1', event: { targetChatId: 'near', action: { text: 'hello' } } },
    ]);
    const answer = { type: 'patch.call_action.response' as const, requestId: 'a1', ok: true };
    await switcher.fromHost({ ...answer, outcome: 'said' }, 'h1');
    expect(sent('patch.call_action.response')).toMatchObject([
      { hostId: 'h2', event: { outcome: 'said' } },
    ]);
  });

  it('a call still ringing can be cancelled, and has nobody on it to play to', async () => {
    const { calls, switcher, sent } = build();
    const ringing = { ...live, callId: 'ring-1', chatId: 'other', state: 'ringing' as const };
    calls.fromHost('h1', { type: 'call.record', record: ringing });
    const act = { ...say, targetChatId: 'other' };
    await switcher.fromHost({ ...act, action: { kind: 'play', pcm24: 'AAAA' } }, 'h2');
    expect(sent('patch.call_action')).toEqual([]);
    expect(sent('patch.call_action.response')).toMatchObject([{ event: { outcome: 'no_call' } }]);
    await switcher.fromHost({ ...act, action: { kind: 'end' } }, 'h2');
    expect(sent('patch.call_action')).toMatchObject([
      { hostId: 'h1', event: { targetChatId: 'other', action: { kind: 'end' } } },
    ]);
  });

  it('says at once that the host running the call is too old to act on it', async () => {
    const { switcher, sent } = build({ old: ['h1'] });
    await switcher.fromHost(say, 'h2');
    expect(sent('patch.call_action')).toEqual([]);
    expect(sent('patch.call_action.response')).toMatchObject([
      { hostId: 'h2', event: { ok: false, error: { code: 'host_too_old' } } },
    ]);
  });

  it('says when no call is open, and when the host running it is offline', async () => {
    const { switcher, sent } = build({ offline: ['h1'] });
    const end = { ...say, action: { kind: 'end' as const } };
    await switcher.fromHost(end, 'h2');
    expect(sent('patch.call_action.response').at(-1)).toMatchObject({
      event: { ok: true, outcome: 'no_call' },
    });
    await switcher.fromHost({ ...end, targetChatId: 'near' }, 'h2');
    expect(sent('patch.call_action.response').at(-1)).toMatchObject({
      event: { ok: false, error: { code: 'host_offline' } },
    });
  });
});

type Switch = Extract<WireEvent, { type: 'patch.call_switch' }>;

/** `h1`, which runs the call on `near`, asks to move it to `far` on `h2`. */
const ask: Switch = {
  type: 'patch.call_switch',
  requestId: 'r',
  sourceChatId: 'near',
  fromChatId: 'near',
  targetChatId: 'far',
};

const forbidden = { ok: false, error: { code: 'forbidden' }, sensitive: expect.anything() };

describe('what a host may ask of calls on other computers', () => {
  it.each<[string, Partial<Switch>, string]>([
    ['an agent, to a chat it did not start', {}, 'h1'],
    ['a chat the asking computer does not hold', { sourceChatId: 'far' }, 'h1'],
    ['another computer, of this call', { sourceChatId: 'other', fromChatId: 'near' }, 'h2'],
    ['a spoken request, with a note for an unreached chat', { spoken: true, message: 'go' }, 'h1'],
    ['a spoken request from a restricted chat', { spoken: true, restricted: true }, 'h1'],
    [
      'a spoken claim on a call another computer runs',
      { spoken: true, sourceChatId: 'other', fromChatId: 'near' },
      'h2',
    ],
  ])('when Off, refuses a move by %s', async (_who, change, from) => {
    const { switcher, sent } = build({ mode: 'off' });
    await switcher.fromHost({ ...ask, ...change }, from);
    expect(sent('patch.call_switch.response')).toMatchObject([{ event: forbidden }]);
    expect(sent('call.take')).toEqual([]);
  });

  it("when Off, moves a call to any chat on the user's spoken request", async () => {
    const { switcher, sent, hear } = build({ mode: 'off' });
    const moving = switcher.fromHost({ ...ask, spoken: true }, 'h1');
    await settle();
    expect(sent('call.take')).toMatchObject([{ hostId: 'h2', event: { chatId: 'far' } }]);
    const { requestId } = sent('call.take')[0]!.event as { requestId: string };
    hear({ type: 'call.take.response', requestId, ok: false }, 'h2');
    await moving;
  });

  it('refuses a chat another computer holds under Always allow too', async () => {
    const { switcher, sent } = build();
    await switcher.fromHost({ ...ask, sourceChatId: 'far' }, 'h1');
    expect(sent('patch.call_switch.response')).toMatchObject([{ event: forbidden }]);
  });

  it.each([
    ['end', { kind: 'end' as const }],
    ['play', { kind: 'play' as const, pcm24: 'AAAA' }],
    ['say', { kind: 'say' as const, text: 'hello' }],
  ])('when Off, refuses to %s on a chat not reached', async (_what, action) => {
    const { switcher, sent } = build({ mode: 'off' });
    await switcher.fromHost(
      {
        type: 'patch.call_action',
        requestId: 'a',
        sourceChatId: 'far',
        targetChatId: 'near',
        action,
      },
      'h2',
    );
    expect(sent('patch.call_action')).toEqual([]);
    expect(sent('patch.call_action.response')).toMatchObject([{ event: forbidden }]);
  });

  it('drops an answer to an action from a computer that was not asked', async () => {
    const { switcher, sent } = build();
    await switcher.fromHost(
      {
        type: 'patch.call_action',
        requestId: 'a',
        sourceChatId: 'far',
        targetChatId: 'near',
        action: { kind: 'end' },
      },
      'h2',
    );
    await switcher.fromHost(
      { type: 'patch.call_action.response', requestId: 'a', ok: true, outcome: 'ended' },
      'h2',
    );
    expect(sent('patch.call_action.response')).toEqual([]);
  });

  it.each<[string, Partial<CallRecord>]>([
    ['another call', { callId: 'call-2' }],
    ['another chat', { chatId: 'other' }],
  ])('refuses a take answered for %s', async (_what, change) => {
    const { switcher, sent, calls, hear } = build();
    const moving = switcher.switchCall('call-1', 'far');
    await settle();
    const { requestId } = sent('call.take')[0]!.event as { requestId: string };
    const record: CallRecord = { ...live, chatId: 'far', rev: 2000, ...change };
    hear({ type: 'call.take.response', requestId, ok: true, record }, 'h2');
    expect(await moving).toMatchObject({ moved: false });
    expect(calls.find({ callId: 'call-1' })).toMatchObject({ hostId: 'h1' });
  });

  /** A restricted chat's move, which a person was asked about though it started the other chat, and allowed. */
  const allowedNote = async ({ switcher, sent, answer }: ReturnType<typeof build>) => {
    const moving = { ...ask, message: 'go', restricted: true as const };
    await switcher.fromHost(moving, 'h1');
    expect(sent('call.take')).toEqual([]);
    const { access } = sent('patch.call_switch.response')[0]!.event as {
      access?: { approvalId: string };
    };
    answer(access!.approvalId);
    return { ...moving, approvalId: access!.approvalId };
  };

  it("hands a restricted chat's note on as restricted", async () => {
    const built = build({ farStartedHere: true });
    const { switcher, sent, hear } = built;
    const moving = switcher.fromHost(await allowedNote(built), 'h1');
    await settle();
    expect(sent('call.take')).toMatchObject([{ event: { message: 'go', restricted: true } }]);
    const { requestId } = sent('call.take')[0]!.event as { requestId: string };
    hear({ type: 'call.take.response', requestId, ok: false }, 'h2');
    await moving;
  });

  it("keeps a restricted chat's note from a computer too old to restrict it", async () => {
    const built = build({ unrestricting: ['h2'], farStartedHere: true });
    const { switcher, sent } = built;
    await switcher.fromHost(await allowedNote(built), 'h1');
    expect(sent('call.take')).toEqual([]);
    expect(sent('patch.call_switch.response').slice(-1)).toMatchObject([
      { event: { ok: false, error: { code: 'host_too_old' } } },
    ]);
  });
});

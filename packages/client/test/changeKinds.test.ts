import { createElement } from 'react';
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ApiError,
  api,
  changeKinds,
  chatFoldersCopy,
  discardChange,
  fileCopy,
  foldChats,
  hostsCopy,
  jobsCopy,
  outbox,
  padCopy,
  artifactsCopy,
  padsCopy,
  templatesCopy,
  pendingChatRow,
  projectsCopy,
  changeFrames,
  sendAgain,
  submitChange,
  useChatsWithChanges,
  useLaneChanges,
  useQueueStats,
  usePresenceStore,
  type ChangeName,
} from '../src/index.js';
import { laneOf } from '@patch/outbox';
import { clearDeviceCopies } from '../src/copy/deviceCopy.js';
import { newRow } from '../src/chat/rows.js';
import { memory, wire } from './memory.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
async function submit(...args: Parameters<typeof submitChange>): Promise<string> {
  let id = '';
  await act(async () => {
    id = await submitChange(...args);
  });
  return id;
}
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
const signal = new AbortController().signal;

function mount<T>(hook: () => T): { current: () => T; unmount: () => void } {
  let value!: T;
  const Probe = (): null => {
    value = hook();
    return null;
  };
  let root!: ReturnType<typeof create>;
  act(() => {
    root = create(createElement(Probe));
  });
  return { current: () => value, unmount: () => act(() => root.unmount()) };
}

beforeEach(() => {
  memory.clear();
  clearDeviceCopies();
  usePresenceStore.setState({ connection: 'connected' });
  for (const e of outbox.list()) outbox.discard(e.kind === 'turn' ? e.chatId : e.lane, e.localId);
});
afterEach(() => vi.restoreAllMocks());

describe('change kinds send an absolute value or a device-chosen id', () => {
  const spawn = { chatId: 'n1', hostId: 'h', folder: '/f' };
  const cases: [ChangeName, unknown, keyof typeof api, unknown[]][] = [
    ['chat.spawn', spawn, 'createChat', [{ ...spawn, localId: 'n1' }, signal]],
    ['chat.pin', { chatId: 'a', pinned: true }, 'pinChat', ['a', true, signal]],
    ['chat.rename', { chatId: 'a', name: null }, 'renameChat', ['a', null, signal]],
    ['chat.read', { chatId: 'a' }, 'readChats', [['a'], signal]],
    ['chat.snooze', { chatId: 'a', snoozedUntil: 5 }, 'snoozeChat', ['a', 5, undefined, signal]],
    [
      'chat.snooze',
      { chatId: 'a', snoozedUntil: 5, setId: 's' },
      'snoozeChat',
      ['a', 5, 's', signal],
    ],
    ['chat.goal', { chatId: 'a', goals: null }, 'setGoal', ['a', null, signal]],
    ['chat.hide', { chatId: 'a', hidden: true }, 'hideChat', ['a', true, signal]],
    ['chat.archive', { chatId: 'a', archived: true }, 'archiveChat', ['a', true, signal]],
    ['chat.delete', { chatId: 'a', deleted: true }, 'deleteChat', ['a', signal]],
    ['chat.delete', { chatId: 'a', deleted: false }, 'restoreChat', ['a', signal]],
    [
      'job.create',
      { id: 'j1', body: { name: 'x' } },
      'createJob',
      [{ name: 'x', id: 'j1' }, signal],
    ],
    ['job.patch', { id: 'j1', body: { name: 'y' } }, 'patchJob', ['j1', { name: 'y' }, signal]],
    ['pad.patch', { id: 'p', name: 'n' }, 'patchPad', ['p', { name: 'n' }, signal]],
    [
      'view.mark',
      { id: 'v', itemId: 'i', verdict: 'yes' },
      'markView',
      ['v', { itemId: 'i', verdict: 'yes' }, signal],
    ],
    ['view.send', { id: 'v' }, 'sendView', ['v', signal]],
  ];
  it.each(cases)('%s → %s', async (name, body, fn, args) => {
    const spy = vi.spyOn(api, fn as never).mockResolvedValue({} as never);
    await (
      changeKinds[name] as { send(b: unknown, s: AbortSignal, id: string): Promise<unknown> }
    ).send(body, signal, 'id1');
    expect(spy).toHaveBeenCalledWith(...args);
    const kind = changeKinds[name] as { lane(b: unknown): string; idOf?(b: unknown): string };
    expect(kind.lane(body)).toBe(
      (body as { chatId?: string; id?: string }).chatId ?? (body as { id: string }).id,
    );
    if (kind.idOf) expect(kind.idOf(body)).toBe(kind.lane(body));
  });

  it('applies to the row as it will read once the server has it', () => {
    const row = { ...newRow('a', 'h1', '/f'), lastMessageSeq: 9 };
    const apply = (n: ChangeName, b: unknown, r = row) =>
      (changeKinds[n] as { apply(r: typeof row, b: unknown, at: number): typeof row }).apply(
        r,
        b,
        7,
      );
    expect(apply('chat.pin', { pinned: true })).toMatchObject({ pinned: true, pinnedAt: 7 });
    expect(apply('chat.pin', { pinned: false })).toMatchObject({ pinned: false, pinnedAt: null });
    expect(apply('chat.rename', { name: 'z' }).name).toBe('z');
    expect(apply('chat.read', {}).readSeq).toBe(9);
    expect(apply('chat.read', {}, newRow('a', 'h1', '/f') as typeof row)).toEqual(
      newRow('a', 'h1', '/f'),
    );
    expect(apply('chat.snooze', { snoozedUntil: 3 }).snoozedUntil).toBe(3);
    const goals = { goals: [{ id: 'g1', title: 'Ship', items: [] }] };
    const withGoal = apply('chat.goal', { goals });
    expect(withGoal.goalSet?.goals).toMatchObject([{ id: 'g1', title: 'Ship' }]);
    expect(apply('chat.goal', { goals: null }, withGoal).goalSet).toBeNull();
    expect(apply('chat.goal', { goals }, withGoal)).toBe(withGoal);
    expect(apply('chat.hide', { hidden: true }).hidden).toBe(true);
    expect(apply('chat.archive', { archived: true }).status).toBe('archived');
    expect(apply('chat.archive', { archived: false }).status).toBe('active');
    expect(apply('chat.delete', { deleted: true }).status).toBe('deleted');
    expect(apply('chat.delete', { deleted: false }).status).toBe('active');
  });

  it('a new chat reads as a row of its own', () => {
    expect(pendingChatRow({ ...spawn, name: 'Fresh' })).toMatchObject({
      chatId: 'n1',
      hostId: 'h',
      name: 'Fresh',
    });
    expect(pendingChatRow(spawn).name).toBeNull();
    expect(pendingChatRow(spawn).model).toBeNull();
    expect(pendingChatRow({ ...spawn, model: 'm1' }).model).toBe('m1');
    expect(pendingChatRow({ ...spawn, permissionMode: 'plan' }).permissionMode).toBe('plan');
  });
});

describe('frames the server takes over the socket', () => {
  beforeEach(() => {
    wire.sent = [];
  });
  const kinds = changeKinds as unknown as Record<
    string,
    { send(b: unknown, s: AbortSignal): Promise<void> }
  >;

  it('go at once while the socket is connected', async () => {
    const lane = (n: string, b: unknown): string =>
      (changeKinds as unknown as Record<string, { lane(b: unknown): string }>)[n]!.lane(b);
    expect(lane('chat.effort', { chatId: 'a' })).toBe('a');
    expect(lane('chat.assign', { chatId: 'a' })).toBe('a');
    await kinds['chat.effort']!.send({ chatId: 'a', effort: 'high' }, signal);
    await kinds['chat.assign']!.send({ chatId: 'a', taskId: 't' }, signal);
    expect(wire.sent).toHaveLength(2);
    expect(wire.sent[0]).toMatchObject({
      type: 'chat.effort_request',
      chatId: 'a',
      effort: 'high',
    });
  });

  it('meeting controls keep their order in a lane of the meeting, and Retry has its own', async () => {
    const lane = (n: string, b: unknown): string =>
      (changeKinds as unknown as Record<string, { lane(b: unknown): string }>)[n]!.lane(b);
    expect(lane('meeting.control', { chatId: 'a', action: 'pause' })).toBe('a/meeting');
    expect(lane('meeting.audioRetry', { chatId: 'a' })).toBe('a/meeting/retry');
    await kinds['meeting.control']!.send({ chatId: 'a', action: 'end', held: {} }, signal);
    await kinds['meeting.audioRetry']!.send({ chatId: 'a' }, signal);
    expect(wire.sent).toEqual([
      expect.objectContaining({ type: 'meeting.control_request', chatId: 'a', action: 'end' }),
      expect.objectContaining({ type: 'meeting.audio_retry_request', chatId: 'a' }),
    ]);
  });

  it('a meeting control pressed at a time carries the clock it is sent with', async () => {
    await kinds['meeting.control']!.send({ chatId: 'a', action: 'pause', at: 5 }, signal);
    await kinds['meeting.control']!.send({ chatId: 'a', action: 'tune' }, signal);
    const [pause, tune] = wire.sent as { sentAt?: number }[];
    expect(pause!.sentAt).toBeGreaterThan(1e12);
    expect(tune!.sentAt).toBeUndefined();
  });

  it('wait for the socket when it is down, then go', async () => {
    usePresenceStore.setState({ connection: 'reconnecting' });
    const sent = kinds['chat.effort']!.send({ chatId: 'a', effort: 'high' }, signal);
    await settle();
    expect(wire.sent).toHaveLength(0);
    usePresenceStore.setState({ connection: 'connected' });
    await sent;
    expect(wire.sent).toHaveLength(1);
  });
});

describe('submitChange', () => {
  it('sends through the outbox and removes the change once the server has it', async () => {
    const pin = vi.spyOn(api, 'pinChat').mockResolvedValue({});
    await submitChange('chat.pin', { chatId: 'a', pinned: true });
    await settle();
    expect(pin).toHaveBeenCalledWith('a', true, expect.any(AbortSignal));
    expect(outbox.list()).toEqual([]);
  });

  it('keeps the chosen id for a create, and replaces a waiting change of the same kind', async () => {
    vi.spyOn(api, 'pinChat').mockReturnValue(new Promise(() => undefined));
    vi.spyOn(api, 'createChat').mockReturnValue(new Promise(() => undefined));
    expect(await submitChange('chat.spawn', { chatId: 'n1', hostId: 'h', folder: '/f' })).toBe(
      'n1',
    );
    await submitChange('chat.pin', { chatId: 'b', pinned: true });
    await submitChange('chat.pin', { chatId: 'b', pinned: false });
    await submitChange('chat.pin', { chatId: 'b', pinned: true });
    const pins = outbox.list().filter((e) => e.kind === 'change' && e.name === 'chat.pin');
    expect(pins.map((e) => (e as { body: unknown }).body)).toEqual([
      { chatId: 'b', pinned: true },
      { chatId: 'b', pinned: true },
    ]);
  });

  it("shows a plain sentence when it refuses, with the server's own words kept as detail", async () => {
    vi.spyOn(api, 'pinChat').mockRejectedValue(
      new ApiError(409, 'conflict', { error: 'conflict', message: 'nope' }),
    );
    const id = await submitChange('chat.pin', { chatId: 'a', pinned: true });
    await settle();
    expect(outbox.get('a', id)!.failure).toMatchObject({
      message: 'Host refused',
      detail: 'conflict: nope',
    });
    vi.spyOn(api, 'archiveChat').mockRejectedValue(new ApiError(500, 'internal', null));
    const bare = await submitChange('chat.archive', { chatId: 'd', archived: true });
    await settle();
    expect(outbox.get('d', bare)!.failure).toMatchObject({
      message: 'Host refused',
      detail: 'HTTP 500',
    });
    vi.spyOn(api, 'renameChat').mockRejectedValue(new Error('odd'));
    const other = await submitChange('chat.rename', { chatId: 'c', name: 'x' });
    await settle();
    expect(outbox.get('c', other)!.failure).toMatchObject({
      message: 'Host refused',
      detail: 'odd',
    });
  });

  it('refuses a change it has no kind for', async () => {
    const id = await outbox.submit({ name: 'nope', lane: 'z', body: {} });
    await settle();
    expect(outbox.get('z', id)!.failure?.message).toBe('unknown change nope');
  });
});

describe('what a screen reads from the outbox', () => {
  it('counts what waits and what is not sent, and sends again or discards', async () => {
    vi.spyOn(api, 'pinChat').mockRejectedValueOnce(new Error('no'));
    const stats = mount(useQueueStats);
    const lane = mount(() => useLaneChanges('a'));
    expect(lane.current()).toEqual([]);
    const id = await submit('chat.pin', { chatId: 'a', pinned: true });
    await act(settle);
    expect(stats.current()).toMatchObject({ waiting: 0, notSent: 1 });
    expect(lane.current().map((c) => [c.phase, c.line])).toEqual([
      ['notSent', 'Not sent: Host refused'],
    ]);
    vi.spyOn(api, 'pinChat').mockResolvedValue({});
    act(() => sendAgain('a', id));
    await act(settle);
    expect(lane.current()).toEqual([]);
    vi.spyOn(api, 'pinChat').mockReturnValue(new Promise(() => undefined));
    const again = await submit('chat.pin', { chatId: 'a', pinned: false });
    act(() => discardChange('a', again));
    expect(lane.current()).toEqual([]);
    await act(async () => {
      await outbox.enqueue({ chatId: 'a', text: 'hi', files: [], disabledTools: [], held: true });
    });
    expect(lane.current().map((c) => c.phase)).toEqual(['held']);
    stats.unmount();
    lane.unmount();
  });

  it('counts a chat’s own lanes, its Stop and its answers, as the chat’s, and no other chat’s', async () => {
    // With the server taking changes, a Stop stays held until it answers.
    changeFrames.takesChanges(true);
    const lane = mount(() => useLaneChanges('a'));
    await submit('chat.stop', { chatId: 'a' });
    await submit('chat.stop', { chatId: 'ab' });
    expect(lane.current().map((c) => laneOf(c.entry))).toEqual(['a/stop']);
    lane.unmount();
    changeFrames.takesChanges(false);
  });

  it('re-reads at the moment the next hour ends', async () => {
    vi.useFakeTimers();
    try {
      vi.spyOn(api, 'pinChat').mockImplementation(
        (_id, _pinned, sig) =>
          new Promise((_, reject) =>
            sig?.addEventListener('abort', () => reject(new Error('held'))),
          ),
      );
      const stats = mount(useQueueStats);
      await act(async () => {
        await submitChange('chat.pin', { chatId: 'a', pinned: true });
        await submitChange('chat.rename', { chatId: 'a', name: 'x' });
      });
      expect(stats.current().nextExpiry).not.toBeNull();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 5);
      });
      expect(stats.current()).toMatchObject({ notSent: 2, nextExpiry: null });
      stats.unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it('draws the chat list with the changes applied', async () => {
    vi.spyOn(api, 'pinChat').mockReturnValue(new Promise(() => undefined));
    const rows = [newRow('a', 'h1', '/f')];
    const view = mount(() => useChatsWithChanges(rows));
    expect(view.current()).toBe(rows);
    await submit('chat.pin', { chatId: 'a', pinned: true });
    expect(view.current()[0]!.pinned).toBe(true);
    view.unmount();
  });

  it('a turn in the outbox is not a change to fold', () => {
    const turn = { kind: 'turn', chatId: 'a', localId: 't', at: 1, attempts: 0 } as never;
    const rows = [newRow('a', 'h1', '/f')];
    expect(foldChats(rows, [turn])).toBe(rows);
  });
});

describe('device copies of what the server lists', () => {
  it.each([
    ['projects', projectsCopy, 'folders'],
    ['chat folders', chatFoldersCopy, 'listChatFolders'],
    ['jobs', jobsCopy, 'listJobs'],
    ['pads', padsCopy, 'listPads'],
    ['artifacts', artifactsCopy, 'listArtifacts'],
    ['templates', templatesCopy, 'listArtifactTemplates'],
    ['one pad', () => padCopy('p1'), 'getPad'],
  ] as const)('%s keep the last good answer', async (_n, copy, fn) => {
    vi.spyOn(api, fn as never).mockResolvedValue({ marker: fn } as never);
    await copy().refresh();
    expect(copy().use.getState().value).toEqual({ marker: fn });
  });

  it('hosts come from the greeting, so asking again changes nothing', async () => {
    hostsCopy().set([]);
    await hostsCopy().refresh();
    expect(hostsCopy().use.getState()).toMatchObject({
      value: [],
      error: 'hosts come from the greeting',
    });
  });

  it('a served file is kept as text, or as base64 when it is not', async () => {
    const answer = (body: ConstructorParameters<typeof Response>[0], type: string) =>
      new Response(body, { headers: { 'content-type': type } });
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(answer('<p>hi</p>', 'text/html'))
        .mockResolvedValueOnce(answer(new Uint8Array([104, 105]), 'image/png'))
        .mockResolvedValueOnce(new Response(new Uint8Array([1]))),
    );
    const html = fileCopy('/pads/a.html');
    await html.refresh();
    expect(html.use.getState().value).toEqual({ contentType: 'text/html', text: '<p>hi</p>' });
    const png = fileCopy('/pads/a.png');
    await png.refresh();
    expect(png.use.getState().value).toEqual({ contentType: 'image/png', base64: 'aGk=' });
    const plain = fileCopy('/pads/b.bin');
    await plain.refresh();
    expect(plain.use.getState().value?.contentType).toBe('application/octet-stream');
    vi.unstubAllGlobals();
  });
});

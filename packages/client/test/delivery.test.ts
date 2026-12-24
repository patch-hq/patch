import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OutboxFile } from '@patch/outbox';
import { errorCopy, type WireEvent } from '@patch/wire';
import {
  inFlightOf,
  useUploadProgress,
  callCommands,
  deliveryStateOf,
  hostReturned,
  observeDelivery,
  outbox,
  permissionResponses,
  registerDelivery,
  registerPresenceEvents,
  Retransmitter,
  sendTurn,
  useChatStore,
  usePresenceStore,
  DELIVERED_MESSAGE,
  PERMISSION_STORAGE_KEY,
  PERMISSION_WARN_AFTER_MS,
  RETRANSMIT_MS,
} from '../src/index.js';
import { seedChats } from '../src/testing/seedChats.js';
import { NOT_CONNECTED_MESSAGE } from '../src/connection/connection.js';
import { harness } from './connection/support.js';
import { attachmentsApi } from '../src/rest/endpoints/attachments.js';
import { memory, platformBase, toasts, wire } from './memory.js';

const answer = (requestId: string, chatId?: string) =>
  ({
    type: 'chat.permission_response',
    requestId,
    approve: true,
    ...(chatId ? { chatId } : {}),
  }) as const;
const sentTypes = () => wire.sent.map((e) => e.type);
const tick = (ms = RETRANSMIT_MS) => vi.advanceTimersByTime(ms);

beforeEach(() => {
  vi.useFakeTimers();
  usePresenceStore.setState(usePresenceStore.getInitialState(), true);
  usePresenceStore.setState({ connection: 'connected', hostOnline: true });
  memory.clear();
  permissionResponses.reset();
  callCommands.reset();
  for (const e of outbox.turns()) outbox.discard(e.chatId, e.localId);
});
afterEach(() => {
  permissionResponses.reset();
  callCommands.reset();
  vi.useRealTimers();
});

describe('Retransmitter', () => {
  it('holds an item, sends it on each tick until acked, and stops its timer when empty', () => {
    const send = vi.fn();
    const held = new Retransmitter<string>({ send });
    held.hold('a', 'A');
    held.hold('a', 'A2');
    expect(held.size()).toBe(1);
    expect(held.get('a')).toBe('A2');
    tick();
    expect(send).toHaveBeenLastCalledWith('A2');
    expect(held.ack('nope')).toBeUndefined();
    expect(held.ack('a')).toBe('A2');
    const calls = send.mock.calls.length;
    tick(RETRANSMIT_MS * 3);
    expect(send).toHaveBeenCalledTimes(calls);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps an item whose send throws, and sends it when the link is back, in order, or only what is asked', () => {
    let up = false;
    const sent: string[] = [];
    const held = new Retransmitter<string>({
      send: (item) => {
        if (!up) throw new Error(NOT_CONNECTED_MESSAGE);
        sent.push(item);
      },
    });
    held.hold('a', 'A');
    held.hold('b', 'B');
    up = true;
    held.redeliver((item) => item === 'B');
    held.redeliver();
    expect(sent).toEqual(['B', 'A', 'B']);
    expect([...held.items()].map(([id]) => id)).toEqual(['a', 'b']);
    held.reset();
    expect(held.size()).toBe(0);
  });

  it('lets a real failure out, keeps the item held, and still sends the others', () => {
    const sent: string[] = [];
    const held = new Retransmitter<string>({
      send: (item) => {
        if (item === 'bad') throw new Error('cannot encode');
        sent.push(item);
      },
    });
    expect(() => held.hold('a', 'bad')).toThrow('cannot encode');
    held.hold('b', 'B');
    expect(held.size()).toBe(2);
    sent.length = 0;
    expect(() => tick()).toThrow('cannot encode');
    expect(sent).toEqual(['B']);
    expect(vi.getTimerCount()).toBe(1);
    held.reset();
  });

  it('waits out ticks while not ready, runs the tick hook for each held item, and can restore without sending', () => {
    const send = vi.fn();
    const seen: string[] = [];
    let ready = false;
    const held = new Retransmitter<string>({
      send,
      ready: () => ready,
      tick: (id) => seen.push(id),
      retryMs: 100,
    });
    held.restore('a', 'A');
    expect(send).not.toHaveBeenCalled();
    tick(100);
    expect(send).not.toHaveBeenCalled();
    ready = true;
    tick(100);
    expect(send).toHaveBeenCalledWith('A');
    expect(seen).toEqual(['a', 'a']);
    held.reset();
  });
});

describe('call commands', () => {
  it('are sent at once, held until the server answers, and sent again on each tick and when the link returns', () => {
    callCommands.request({ op: 'end', callId: 'c1' });
    callCommands.request({ op: 'start', chatId: 'a', kind: 'agent' });
    expect(wire.sent).toMatchObject([{ type: 'call.command', op: 'end' }, { op: 'start' }]);
    const [first, second] = wire.sent as Array<{ requestId: string }>;
    expect(first!.requestId).not.toBe(second!.requestId);
    tick();
    expect(wire.sent).toHaveLength(4);
    callCommands.redeliver();
    expect(wire.sent).toHaveLength(6);
    callCommands.acked(first!.requestId);
    callCommands.acked('unknown');
    expect(callCommands.size()).toBe(1);
    callCommands.reset();
    expect(callCommands.size()).toBe(0);
  });

  it('stay held while the connection is down', () => {
    wire.down = true;
    callCommands.request({ op: 'pause', callId: 'c1', pauseReason: 'button' });
    expect(callCommands.size()).toBe(1);
    wire.down = false;
    callCommands.redeliver();
    expect(sentTypes()).toEqual(['call.command']);
  });
});

describe('permission answers', () => {
  it('are sent at once, stored before the send, held until the host echoes them, and then dropped from storage', () => {
    wire.down = true;
    permissionResponses.send(answer('r1', 'c1'));
    expect(Object.keys(JSON.parse(memory.get(PERMISSION_STORAGE_KEY)!))).toEqual(['r1']);
    wire.down = false;
    tick();
    expect(wire.sent).toEqual([answer('r1', 'c1')]);
    permissionResponses.ack('other');
    expect(permissionResponses.size()).toBe(1);
    permissionResponses.ack('r1');
    expect(permissionResponses.size()).toBe(0);
    expect(JSON.parse(memory.get(PERMISSION_STORAGE_KEY)!)).toEqual({});
    expect(toasts.oks).toEqual([]);
  });

  it('are not sent while the link or every host is down, and catch up once back', () => {
    usePresenceStore.setState({ connection: 'reconnecting' });
    permissionResponses.send(answer('r1'));
    wire.sent = [];
    tick();
    usePresenceStore.setState({ connection: 'connected', hostOnline: false });
    tick();
    expect(wire.sent).toEqual([]);
    usePresenceStore.setState({ hostOnline: true });
    tick();
    expect(wire.sent).toHaveLength(1);
  });

  it('say so once when still unanswered past the threshold, offer a retry, and confirm when they land', () => {
    wire.down = true;
    permissionResponses.send(answer('r1'));
    tick(PERMISSION_WARN_AFTER_MS - RETRANSMIT_MS);
    expect(toasts.errors).toEqual([]);
    tick(RETRANSMIT_MS * 3);
    expect(toasts.errors).toHaveLength(1);
    expect(toasts.errors[0]!.title).toEqual(errorCopy.title('notDelivered'));
    wire.down = false;
    toasts.errors[0]!.opts!.retry!();
    expect(wire.sent).toEqual([answer('r1')]);
    permissionResponses.ack('r1');
    expect(toasts.oks).toEqual([DELIVERED_MESSAGE]);
  });

  it('survive a reload: restored answers wait for the link, warn at once, and an old or unreadable store gives nothing', () => {
    permissionResponses.send(answer('r1', 'c1'));
    const stored = memory.get(PERMISSION_STORAGE_KEY)!;
    permissionResponses.reset();
    expect(memory.get(PERMISSION_STORAGE_KEY)).toBe(stored);
    wire.sent = [];
    permissionResponses.restore();
    expect(permissionResponses.size()).toBe(1);
    expect(wire.sent).toEqual([]);
    tick();
    expect(wire.sent).toEqual([answer('r1', 'c1')]);
    permissionResponses.reset();

    const old = { r2: { event: answer('r2'), firstSentAt: Date.now() - 2 * 60 * 60 * 1000 } };
    memory.set(PERMISSION_STORAGE_KEY, JSON.stringify(old));
    permissionResponses.restore();
    expect(permissionResponses.size()).toBe(0);

    memory.set(PERMISSION_STORAGE_KEY, '{not json');
    permissionResponses.restore();
    expect(permissionResponses.size()).toBe(0);
    memory.clear();
    permissionResponses.restore();
    expect(permissionResponses.size()).toBe(0);
  });

  it('keep going, loudly, when storage will not take them', () => {
    const fail = vi.spyOn(platformBase.storage, 'set').mockImplementation(() => {
      throw new Error('full');
    });
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    permissionResponses.send(answer('r1'));
    expect(log).toHaveBeenCalled();
    expect(wire.sent).toHaveLength(1);
    fail.mockRestore();
    log.mockRestore();
  });
});

describe('the outbox', () => {
  const file = (over: Partial<OutboxFile> = {}): OutboxFile => ({
    key: 'k1',
    name: 'a.png',
    mimeType: 'image/png',
    kind: 'image',
    source: 'file:///a.png',
    ...over,
  });
  const chatRow = (hostId: string) => ({ chatId: 'c1', hostId }) as never;
  const timeline = () => useChatStore.getState().timelines['c1'] ?? [];
  const settle = async () => {
    await vi.advanceTimersByTimeAsync(0);
  };
  const stateOf = (localId: string) =>
    deliveryStateOf(outbox.get('c1', localId), false, null, null, Date.now());

  beforeEach(() => {
    useChatStore.setState({ timelines: {} });
  });

  it('draws a pending row at once, sends the turn, and clears the row when the host acks it', async () => {
    const localId = (await sendTurn({ chatId: 'c1', text: 'hi', files: [] }))!;
    await settle();
    expect(wire.sent).toMatchObject([{ type: 'chat.input', chatId: 'c1', message: 'hi', localId }]);
    expect(timeline()[0]).toMatchObject({ localId });
    expect(stateOf(localId).phase).toBe('sending');
    observeDelivery({ type: 'chat.input_ack', chatId: 'c1', localId } as WireEvent);
    expect(outbox.list()).toEqual([]);
    await settle();
    expect(wire.released).toEqual([localId]);
    expect(timeline()[0]).toMatchObject({ localId });
    expect(stateOf(localId).phase).toBe('delivered');
  });

  it('draws what is still uploading, then the refs once uploaded, and a failed upload as such', async () => {
    let land!: () => void;
    let progress!: (fraction: number) => void;
    vi.spyOn(platformBase.delivery!.outbox, 'upload').mockImplementationOnce(
      (_entry, _file, _signal, onProgress) => {
        progress = onProgress;
        return new Promise(
          (r) =>
            (land = () => r({ id: 'k1', name: 'a.png', mimeType: 'image/png', kind: 'image' })),
        );
      },
    );
    const localId = (await sendTurn({ chatId: 'c1', text: 'pic', files: [file()] }))!;
    expect(stateOf(localId)).toMatchObject({
      phase: 'uploading',
      upload: { done: 0, total: 1, failed: false, percent: 0 },
    });
    progress(0.4);
    expect(inFlightOf(useUploadProgress.getState(), localId, ['k1'])).toBe(0.4);
    expect(timeline()[0]!.localAttachments).toEqual([
      { name: 'a.png', kind: 'image', uri: 'file:///a.png' },
    ]);
    land();
    await settle();
    expect(inFlightOf(useUploadProgress.getState(), localId, ['k1'])).toBe(0);
    expect(stateOf(localId).phase).toBe('sending');
    expect(timeline()[0]).toMatchObject({ attachments: [{ id: 'k1' }] });
    expect(timeline()[0]!.localAttachments).toBeUndefined();

    const up = vi
      .spyOn(platformBase.delivery!.outbox, 'upload')
      .mockRejectedValueOnce(new Error('no'));
    const bad = (await sendTurn({ chatId: 'c1', text: 'bad', files: [file({ key: 'k2' })] }))!;
    await settle();
    expect(stateOf(bad)).toMatchObject({ phase: 'notSent', upload: { failed: true } });
    up.mockRestore();
  });

  it('takes a file off the chat’s draft when it lands after its turn was discarded', async () => {
    const detach = vi
      .spyOn(attachmentsApi, 'detachAttachments')
      .mockResolvedValueOnce({ ok: true })
      .mockRejectedValueOnce(new Error('down'));
    const said = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    for (const id of ['k1', 'k2']) {
      let land!: () => void;
      vi.spyOn(platformBase.delivery!.outbox, 'upload').mockReturnValueOnce(
        new Promise(
          (r) => (land = () => r({ id, name: 'a.png', mimeType: 'image/png', kind: 'image' })),
        ),
      );
      const localId = (await sendTurn({ chatId: 'c1', text: 'pic', files: [file()] }))!;
      outbox.discard('c1', localId);
      land();
      await settle();
      expect(detach).toHaveBeenLastCalledWith('c1', [id]);
    }
    expect(said).toHaveBeenCalledWith('draft attachment release:', 'down');
    detach.mockRestore();
    said.mockRestore();
  });

  it('moves the files a new-chat draft holds onto the chat before it uploads the rest', async () => {
    const promote = vi.spyOn(platformBase.delivery!.outbox, 'promote');
    await sendTurn({ chatId: 'c1', text: 'new', files: [file()], draftId: 'd1' });
    await settle();
    expect(promote).toHaveBeenCalledOnce();
    promote.mockRestore();
  });

  it('draws a file already uploaded to a new-chat draft from its local copy until it is on the chat', async () => {
    const ref = { id: 'k1', name: 'a.png', mimeType: 'image/png', kind: 'image' as const };
    let moved!: () => void;
    const promote = vi
      .spyOn(platformBase.delivery!.outbox, 'promote')
      .mockReturnValueOnce(new Promise((r) => (moved = () => r({ k1: ref }))));
    await sendTurn({ chatId: 'c1', text: 'new', files: [file({ ref })], draftId: 'd1' });
    await settle();
    expect(timeline()[0]!.attachments).toBeUndefined();
    expect(timeline()[0]!.localAttachments).toEqual([
      { name: 'a.png', kind: 'image', uri: 'file:///a.png' },
    ]);
    moved();
    await settle();
    expect(timeline()[0]).toMatchObject({ attachments: [ref] });
    expect(timeline()[0]!.localAttachments).toBeUndefined();
    promote.mockRestore();
  });

  it('shows a blocked turn as failed, holds a turn that asks for it, and keeps the chat host it names', async () => {
    const held = (await sendTurn({
      chatId: 'c1',
      text: 'check',
      files: [],
      held: true,
      folder: '/f',
    }))!;
    await settle();
    expect(wire.sent).toEqual([]);
    // The hook check is the outbox's hold; it is not a state of its own.
    expect(stateOf(held).phase).toBe('sending');
    outbox.block('c1', held, 'no');
    expect(stateOf(held)).toMatchObject({ phase: 'notSent', line: 'Not sent: no' });
    outbox.discard('c1', held);
    expect(timeline()).toEqual([]);
  });

  it('folds a retry into the bubble it re-runs, and a failed retry stays held for Send again or Discard', async () => {
    const begin = vi.spyOn(useChatStore.getState(), 'beginRetryAttempt');
    const cancel = vi.spyOn(useChatStore.getState(), 'cancelRetryAttempt');
    const localId = (await sendTurn({ chatId: 'c1', text: 'again', files: [], retryOfSeq: 4 }))!;
    expect(begin).toHaveBeenCalledWith('c1', 4, localId);
    expect(timeline()).toEqual([]);
    outbox.block('c1', localId, 'no');
    expect(cancel).not.toHaveBeenCalled();
    expect(outbox.turn('c1', localId)?.failure?.message).toBe('no');
    outbox.discard('c1', localId);
    expect(cancel).toHaveBeenCalledWith('c1', localId);
  });

  it('sends an interrupting turn with its promote request', async () => {
    await sendTurn({ chatId: 'c1', text: 'now', files: [], interrupt: true });
    await settle();
    expect(sentTypes()).toEqual(['chat.input', 'chat.promote_request']);
  });

  describe('what the chat says about a turn', () => {
    const error = (code: string, extra: Record<string, unknown> = {}) =>
      ({
        type: 'chat.error',
        chatId: 'c1',
        error: { code, message: 'raw' },
        ...extra,
      }) as WireEvent;

    it('is a refusal of that turn only when it names it, and then the turn is not sent, never delivered', async () => {
      const first = (await sendTurn({ chatId: 'c1', text: 'a', files: [] }))!;
      await sendTurn({ chatId: 'c1', text: 'b', files: [] });
      await settle();
      observeDelivery(error('session_gone'));
      observeDelivery(error('daemon_unavailable'));
      observeDelivery(error('folder_not_found', { rejectedLocalId: 'someone-elses' }));
      expect(outbox.get('c1', first)!.failure).toBeUndefined();
      expect(observeDelivery(error('folder_not_found', { rejectedLocalId: first }))).toBe(false);
      const refused = outbox.get('c1', first)!;
      expect(refused.failure?.stage).toBe('send');
      expect(refused.failure?.message).toBe(
        errorCopy.fromCode({ code: 'folder_not_found', message: 'raw' }, 'host').title.text,
      );
      expect(refused.failure?.detail).toBeDefined();
      expect(stateOf(first)).toMatchObject({
        phase: 'notSent',
        line: expect.stringMatching(/^Not sent: /),
      });
      expect(timeline().some((e) => e.localId === first)).toBe(true);
    });

    it('leaves a recorded refusal in the transcript, which is the only place it is drawn', async () => {
      const first = (await sendTurn({ chatId: 'c1', text: 'a', files: [] }))!;
      await settle();
      expect(
        observeDelivery(error('folder_not_found', { rejectedLocalId: first, seq: 9 })),
      ).toBeUndefined();
    });

    it('holds the turn it names when the host cannot take it yet, and no other', async () => {
      const first = (await sendTurn({ chatId: 'c1', text: 'a', files: [] }))!;
      await settle();
      observeDelivery(error('daemon_unavailable', { rejectedLocalId: 'someone-elses' }));
      expect(outbox.stats(true).waiting).toBe(0);
      observeDelivery(error('daemon_unavailable', { rejectedLocalId: first }));
      expect(outbox.stats(true).waiting).toBe(1);
      expect(outbox.get('c1', first)!.failure).toBeUndefined();
    });

    it('is the end of the turn when the server, or the host, takes it', async () => {
      const first = (await sendTurn({ chatId: 'c1', text: 'a', files: [] }))!;
      await settle();
      observeDelivery({ type: 'chat.queued', chatId: 'c1', localId: first } as WireEvent);
      expect(outbox.list()).toEqual([]);
    });
  });

  it('says so when a turn cannot be stored, and when a stored one is unreadable', async () => {
    const fail = vi.spyOn(outbox, 'enqueue').mockRejectedValueOnce(new Error('full'));
    expect(await sendTurn({ chatId: 'c1', text: 'x', files: [] })).toBeNull();
    expect(toasts.errors.at(-1)!.title).toEqual(errorCopy.failed('send'));
    fail.mockRestore();
    memory.set('outbox/c1/bad', '{not json');
    await outbox.resume();
    expect(toasts.errors.at(-1)!.opts!.detail).toMatch(/outbox\/c1\/bad is unreadable/);
    memory.clear();
    seedChats({ c1: chatRow('h') });
  });
});

describe('redelivery', () => {
  const open: Array<{ close(): void }> = [];
  afterEach(() => open.splice(0).forEach((c) => c.close()));
  const setup = () => {
    const h = harness();
    open.push(h.conn);
    registerPresenceEvents(h.conn);
    registerDelivery(h.conn);
    return h;
  };
  const hostOf = { c1: 'h1', c2: 'h2' };

  beforeEach(() => {
    seedChats(
      Object.fromEntries(
        Object.entries(hostOf).map(([id, hostId]) => [id, { chatId: id, hostId } as never]),
      ),
    );
  });

  it('runs once for the whole link at the greeting, however many hosts it replays', async () => {
    const h = setup();
    await outbox.enqueue({ chatId: 'c1', text: 'a', files: [], disabledTools: [] });
    await outbox.enqueue({ chatId: 'c2', text: 'b', files: [], disabledTools: [] });
    permissionResponses.send(answer('r1', 'c1'));
    callCommands.request({ op: 'end', callId: 'x' });
    await vi.advanceTimersByTimeAsync(0);
    wire.sent = [];
    const hosts = [1, 2].map((n) => ({
      hostId: `h${n}`,
      online: true,
      lastSeenAt: 1,
      host: null,
      accounts: [],
    }));
    const socket = h.greeted({ hosts });
    for (const hostId of ['h1', 'h2', 'h1']) socket.receive({ type: 'host.online', hostId });
    expect(wire.sent.filter((e) => e.type === 'chat.input')).toHaveLength(2);
    expect(wire.sent.filter((e) => e.type === 'chat.permission_response')).toHaveLength(1);
    expect(wire.sent.filter((e) => e.type === 'call.command')).toHaveLength(1);
  });

  it('on a host returning, sends again only the permission answers of that host, and releases only its held turns', async () => {
    const h = setup();
    const socket = h.greeted({
      hosts: [{ hostId: 'h1', online: true, lastSeenAt: 1, host: null, accounts: [] }],
    });
    await outbox.enqueue({ chatId: 'c1', text: 'a', files: [], disabledTools: [] });
    await outbox.enqueue({ chatId: 'c2', text: 'b', files: [], disabledTools: [] });
    permissionResponses.send(answer('r1', 'c1'));
    permissionResponses.send(answer('r2', 'c2'));
    permissionResponses.send(answer('r3'));
    callCommands.request({ op: 'end', callId: 'x' });
    await vi.advanceTimersByTimeAsync(0);
    wire.sent = [];
    socket.receive({ type: 'host.offline', hostId: 'h1', reason: 'gone' });
    socket.receive({ type: 'host.online', hostId: 'h1' });
    const sent = wire.sent as Array<{ type: string; chatId?: string; requestId?: string }>;
    // What is in flight waits for its answer; the host coming back does not send it again.
    expect(sent.filter((e) => e.type === 'chat.input')).toEqual([]);
    expect(
      sent.filter((e) => e.type === 'chat.permission_response').map((e) => e.requestId),
    ).toEqual(['r1', 'r3']);
    expect(sent.filter((e) => e.type === 'call.command')).toHaveLength(1);
    expect(hostReturned).toBeDefined();

    wire.sent = [];
    for (const e of outbox.turns()) {
      observeDelivery({
        type: 'chat.error',
        chatId: e.chatId,
        error: { code: 'daemon_unavailable' },
        rejectedLocalId: e.localId,
      } as WireEvent);
    }
    expect(outbox.stats(true).waiting).toBe(2);
    socket.receive({ type: 'host.offline', hostId: 'h1', reason: 'gone' });
    socket.receive({ type: 'host.online', hostId: 'h1' });
    expect(
      (wire.sent as Array<{ type: string; chatId?: string }>)
        .filter((e) => e.type === 'chat.input')
        .map((e) => e.chatId),
    ).toEqual(['c1']);
    expect(outbox.stats(true).waiting).toBe(1);
  });

  it('drops the delivery timers, not the turns, when the connection ends', async () => {
    const h = setup();
    h.greeted();
    await outbox.enqueue({ chatId: 'c1', text: 'a', files: [], disabledTools: [] });
    permissionResponses.send(answer('r1'));
    callCommands.request({ op: 'end', callId: 'x' });
    h.conn.close();
    expect(permissionResponses.size()).toBe(0);
    expect(callCommands.size()).toBe(0);
    expect(outbox.list()).toHaveLength(1);
  });
});

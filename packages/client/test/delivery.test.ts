import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OutboxFile } from '@patch/outbox';
import { errorCopy, type WireEvent } from '@patch/wire';
import {
  inFlightOf,
  useUploadProgress,
  deliveryStateOf,
  hostReturned,
  observeDelivery,
  outbox,
  registerDelivery,
  registerPresenceEvents,
  sendTurn,
  submitChange,
  useChatStore,
  usePresenceStore,
} from '../src/index.js';
import { seedChats } from '../src/testing/seedChats.js';
import { authOk, harness } from './connection/support.js';
import { memory, platformBase, toasts, wire } from './memory.js';

const sentTypes = () => wire.sent.map((e) => e.type);

beforeEach(() => {
  vi.useFakeTimers();
  usePresenceStore.setState(usePresenceStore.getInitialState(), true);
  usePresenceStore.setState({ connection: 'connected', hostOnline: true });
  memory.clear();
  for (const e of outbox.turns()) outbox.discard(e.chatId, e.localId);
});
afterEach(() => {
  vi.useRealTimers();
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
  });

  it('on a host returning, releases only the held turns of that host', async () => {
    const h = setup();
    const socket = h.greeted({
      hosts: [{ hostId: 'h1', online: true, lastSeenAt: 1, host: null, accounts: [] }],
    });
    await outbox.enqueue({ chatId: 'c1', text: 'a', files: [], disabledTools: [] });
    await outbox.enqueue({ chatId: 'c2', text: 'b', files: [], disabledTools: [] });
    await vi.advanceTimersByTimeAsync(0);
    wire.sent = [];
    socket.receive({ type: 'host.offline', hostId: 'h1', reason: 'gone' });
    socket.receive({ type: 'host.online', hostId: 'h1' });
    const sent = wire.sent as Array<{ type: string; chatId?: string; requestId?: string }>;
    // What is in flight waits for its answer; the host coming back does not send it again.
    expect(sent.filter((e) => e.type === 'chat.input')).toEqual([]);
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

  it('a replaced socket closing late does not touch what its successor is waiting for', async () => {
    const h = setup();
    const first = h.greeted({ changes: true });
    await submitChange('chat.stop', { chatId: 'c1' });
    await vi.advanceTimersByTimeAsync(0);
    const changes = () => wire.sent.filter((e) => e.type === 'change');
    const changeId = (i: number) => (changes()[i] as unknown as { id: string }).id;
    wire.sent = changes();
    expect(changes()).toHaveLength(1);

    // On a dead link the close of the socket given up on comes long after another has taken its place.
    const closeLate = first.onclose!;
    first.onclose = null;
    h.conn.reconnectNow();
    const second = h.socket();
    expect(second).not.toBe(first);
    second.open();
    await vi.advanceTimersByTimeAsync(0);
    second.receive(authOk({ changes: true }));
    await vi.advanceTimersByTimeAsync(0);
    expect(changes()).toHaveLength(2);

    closeLate({ code: 1006 });
    await vi.advanceTimersByTimeAsync(0);
    second.receive({ type: 'change.result', id: changeId(1), outcome: 'done' });
    await vi.advanceTimersByTimeAsync(0);
    expect(outbox.list()).toHaveLength(0);
  });

  it('keeps the turns when the connection ends', async () => {
    const h = setup();
    h.greeted();
    await outbox.enqueue({ chatId: 'c1', text: 'a', files: [], disabledTools: [] });
    h.conn.close();
    expect(outbox.list()).toHaveLength(1);
  });
});

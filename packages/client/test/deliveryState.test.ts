import { createElement } from 'react';
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HOLD_MS, type QueueEntry } from '@patch/outbox';
import {
  ApiError,
  api,
  submitChange,
  deliveryIdOf,
  deliveryStateOf,
  uploadingWords,
  newRow,
  outbox,
  statusLine,
  useChatStore,
  useDeliveryState,
  usePresenceStore,
  type StatusLine,
} from '../src/index.js';
import { seedChats } from '../src/testing/seedChats.js';
import { memory } from './memory.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const turn = (over: Partial<Extract<QueueEntry, { kind: 'turn' }>> = {}): QueueEntry => ({
  kind: 'turn',
  chatId: 'c1',
  localId: 'm1',
  text: 'hi',
  files: [],
  disabledTools: [],
  promoted: true,
  at: Date.now() * 1000,
  ...over,
});
const link = (kind: StatusLine['kind']): StatusLine =>
  kind === 'host-offline' ? { kind, text: 'x', hostName: 'x', lastSeenAt: 1 } : { kind, text: 'x' };
const now = Date.now();

describe('deliveryStateOf', () => {
  it('says how much of an upload has gone only once some is known to have', () => {
    expect(uploadingWords(0)).toBe('Uploading…');
    expect(uploadingWords(40)).toBe('Uploading 40%');
  });

  it('says Sending… only once a handed-over turn has gone a second without an answer', () => {
    const handed = turn({ handedAt: now });
    expect(deliveryStateOf(handed, false, null, null, now + 999)).toMatchObject({
      phase: 'sending',
      line: null,
    });
    expect(deliveryStateOf(handed, false, null, null, now + 1000)).toMatchObject({
      phase: 'sending',
      line: 'Sending…',
    });
  });

  it('says a message not yet handed over sends after the one above, with nothing to press, unless the link or host explains it', () => {
    const waiting = turn();
    expect(deliveryStateOf(waiting, false, null, null, now, true)).toEqual({
      phase: 'waiting',
      line: 'Sends after the message above',
      detail: null,
      upload: null,
      retryable: false,
    });
    expect(deliveryStateOf(waiting, false, null, null, now, false)).toMatchObject({
      phase: 'sending',
      line: null,
    });
    expect(deliveryStateOf(waiting, false, link('offline'), null, now, true)).toMatchObject({
      line: 'Sends when you’re back online',
      retryable: true,
    });
    expect(
      deliveryStateOf(turn({ handedAt: now }), false, null, null, now + 5000, true),
    ).toMatchObject({
      phase: 'sending',
      line: 'Sending…',
      retryable: true,
    });
  });

  it('says what it waits for rather than Sending… when the link is down', () => {
    expect(
      deliveryStateOf(turn({ handedAt: now }), false, link('offline'), null, now + 5000),
    ).toMatchObject({ phase: 'waiting', line: 'Sends when you’re back online' });
  });

  it('at its hour says a handed-over turn was not confirmed, and one never handed over not sent', () => {
    const later = Date.now() + HOLD_MS + 1000;
    expect(deliveryStateOf(turn({ handedAt: now }), false, null, null, later)).toMatchObject({
      phase: 'notSent',
      line: 'Not confirmed within an hour',
    });
    expect(deliveryStateOf(turn(), false, null, null, later)).toMatchObject({
      phase: 'notSent',
      line: 'Not sent within an hour',
    });
  });

  it('says nothing for a turn on its way with nothing to wait for, and for one that is delivered', () => {
    expect(deliveryStateOf(turn(), false, null, null, now)).toMatchObject({
      phase: 'sending',
      line: null,
    });
    expect(deliveryStateOf(undefined, false, link('updating'), null, now)).toMatchObject({
      phase: 'delivered',
      line: null,
    });
  });

  it('says the one sentence for what the message waits for', () => {
    const words = (s: StatusLine | null, host: string | null = 'Mac') =>
      deliveryStateOf(turn(), false, s, host, now);
    expect(words(link('offline'))).toMatchObject({
      phase: 'waiting',
      line: 'Sends when you’re back online',
    });
    expect(words(link('cant-reach')).line).toBe('Sends when you’re back online');
    expect(words(link('updating')).line).toBe('Sends after the update');
    expect(words(link('host-offline')).line).toBe('Sends when Mac is back');
  });

  it('never writes an id or a blank for a host the list has not named', () => {
    expect(deliveryStateOf(turn(), false, link('host-offline'), null, now)).toMatchObject({
      phase: 'sending',
      line: null,
    });
  });

  it('keeps saying it for a message the server holds, once the outbox has let go of it', () => {
    expect(deliveryStateOf(undefined, true, link('host-offline'), 'Mac', now).line).toBe(
      'Sends when Mac is back',
    );
    expect(deliveryStateOf(undefined, true, null, 'Mac', now).phase).toBe('delivered');
  });

  it('reads upload progress from the entry, and a failed upload as not sent', () => {
    const file = (key: string, ref?: object) =>
      ({ key, name: key, mimeType: 'image/png', kind: 'image', ...(ref ? { ref } : {}) }) as never;
    const uploading = turn({ files: [file('a', { id: 'a' }), file('b')] }) as never;
    expect(deliveryStateOf(uploading, false, null, null, now)).toMatchObject({
      phase: 'uploading',
      upload: { done: 1, total: 2, failed: false, percent: 50 },
    });
    expect(deliveryStateOf(uploading, false, null, null, now, false, 0.5)).toMatchObject({
      upload: { percent: 75 },
    });
    const failed = {
      ...(uploading as object),
      failure: { stage: 'upload', message: 'no' },
    } as never;
    expect(deliveryStateOf(failed, false, null, null, now)).toMatchObject({
      phase: 'notSent',
      line: 'Not sent: no',
      upload: { done: 1, total: 2, failed: true, percent: 50 },
    });
  });

  it('an upload with nothing to carry it waits, like any other message', () => {
    const files = [{ key: 'a', name: 'a', mimeType: 'image/png', kind: 'image' as const }];
    const uploading = turn({ files });
    expect(deliveryStateOf(uploading, false, link('offline'), null, now)).toMatchObject({
      phase: 'waiting',
      line: deliveryStateOf(turn(), false, link('offline'), null, now).line,
      retryable: true,
    });
  });

  it('shows a refused or expired message as not sent, whatever the link says', () => {
    const refused = turn({ failure: { stage: 'send', message: 'refused', detail: 'raw' } });
    expect(deliveryStateOf(refused, false, link('offline'), null, now)).toMatchObject({
      phase: 'notSent',
      line: 'Not sent: refused',
      detail: 'raw',
    });
    const old = turn({ at: (now - 2 * 60 * 60 * 1000) * 1000 });
    expect(deliveryStateOf(old, false, null, null, now)).toMatchObject({
      phase: 'notSent',
      line: 'Not sent within an hour',
    });
  });

  it('counts a hook check as sending, not as a state of its own', () => {
    expect(deliveryStateOf(turn({ held: true }), false, null, null, now).phase).toBe('sending');
  });
});

describe('useDeliveryState', () => {
  const facts = { hasInternet: true, updating: false, dialFailed: false };

  beforeEach(() => {
    memory.clear();
    usePresenceStore.setState(usePresenceStore.getInitialState(), true);
    usePresenceStore.setState({ connection: 'connected', hostOnline: true });
    useChatStore.setState({ timelines: {} });
    seedChats({ c1: newRow('c1', 'h1', '/f') });
    usePresenceStore.getState().setHosts([
      {
        hostId: 'h1',
        online: false,
        lastSeenAt: 1,
        host: null,
        accounts: [],
        registeredName: 'Mac',
      },
    ]);
  });
  afterEach(async () => {
    for (const e of outbox.turns()) outbox.discard(e.chatId, e.localId);
  });

  it('reads a chat with no row and no timeline as delivered, naming no host', () => {
    let state!: ReturnType<typeof useDeliveryState>;
    let root!: ReturnType<typeof create>;
    act(() => {
      root = create(
        createElement(() => {
          state = useDeliveryState('unknown', 'nothing');
          return null;
        }),
      );
    });
    expect(state.phase).toBe('delivered');
    act(() => root.unmount());
  });

  it('follows the chat host being away, with the host named by the one lookup', async () => {
    const localId = await outbox.enqueue({
      chatId: 'c1',
      text: 'hi',
      files: [],
      disabledTools: [],
      held: true,
    });
    let state!: ReturnType<typeof useDeliveryState>;
    const Probe = (): null => {
      state = useDeliveryState('c1', localId);
      return null;
    };
    let root!: ReturnType<typeof create>;
    act(() => {
      root = create(createElement(Probe));
    });
    expect(state.phase).toBe('sending');
    act(() =>
      useChatStore.getState().patchRow('c1', {
        chatStatus: {
          state: 'host_offline',
          away: 'offline',
          awaySince: 1,
          hostName: 'ignored',
          since: 0,
        },
      }),
    );
    expect(state).toMatchObject({ phase: 'waiting', line: 'Sends when Mac is back' });
    act(() => usePresenceStore.getState().setConnection('reconnecting', { updating: true }));
    expect(state.line).toBe('Sends after the update');
    expect(statusLine({ connection: 'reconnecting', ...facts, updating: true }, null)?.kind).toBe(
      'updating',
    );
    act(() => root.unmount());
  });
});

describe('a message behind one that shows a line of its own', () => {
  const facts = { c: 'c1' };
  const probe = (localId: string) => {
    const seen = { state: undefined as unknown as ReturnType<typeof useDeliveryState> };
    const Probe = (): null => {
      seen.state = useDeliveryState(facts.c, localId);
      return null;
    };
    let root!: ReturnType<typeof create>;
    act(() => {
      root = create(createElement(Probe));
    });
    return { seen, root };
  };
  const turnOf = (text: string) =>
    outbox.enqueue({ chatId: 'c1', text, files: [], disabledTools: [] });

  beforeEach(() => {
    memory.clear();
    usePresenceStore.setState(usePresenceStore.getInitialState(), true);
    usePresenceStore.setState({ connection: 'connected', hostOnline: true });
    useChatStore.setState({ timelines: {} });
    seedChats({ c1: newRow('c1', 'h1', '/f') });
  });
  afterEach(() => {
    for (const e of outbox.turns()) outbox.discard(e.chatId, e.localId);
  });

  it('says it sends after the message above, and clears when that one is discarded', async () => {
    const first = await turnOf('one');
    outbox.refuse('c1', first, 'Folder not found');
    const second = await turnOf('two');
    const { seen, root } = probe(second);
    expect(seen.state).toMatchObject({
      phase: 'waiting',
      line: 'Sends after the message above',
      retryable: false,
    });
    act(() => outbox.discard('c1', first));
    expect(seen.state.line).not.toBe('Sends after the message above');
    act(() => root.unmount());
  });

  it('held by a change that was not sent, says so, and Retry sends the change and then the message', async () => {
    const refuse = vi
      .spyOn(api, 'pinChat')
      .mockRejectedValueOnce(new ApiError(400, 'bad', { error: 'bad' }))
      .mockResolvedValue({ ok: true } as never);
    await submitChange('chat.pin', { chatId: 'c1', pinned: true });
    await vi.waitFor(() => expect(outbox.list()[0]?.failure).toBeDefined());
    const behind = await turnOf('two');
    const { seen, root } = probe(behind);
    expect(seen.state).toMatchObject({
      phase: 'waiting',
      line: 'Waiting for a change that was not sent',
      retryable: true,
    });
    await act(async () => {
      outbox.retry('c1', behind);
      await vi.waitFor(() => expect(outbox.list().map((e) => e.localId)).toEqual([behind]));
    });
    expect(refuse).toHaveBeenCalledTimes(2);
    expect(seen.state.line).not.toBe('Waiting for a change that was not sent');
    act(() => root.unmount());
    refuse.mockRestore();
  });

  it('says nothing for a message whose neighbour is merely sent at once, and clears when the one above is confirmed', async () => {
    const first = await turnOf('one');
    const second = await turnOf('two');
    const { seen, root } = probe(second);
    expect(seen.state.line).toBeNull();
    outbox.refuse('c1', first, 'no');
    act(() => outbox.ack('c1', first));
    expect(seen.state.line).toBeNull();
    act(() => root.unmount());
  });
});

describe('deliveryIdOf', () => {
  it('is the retry pending on a sent message, else the id of a message still being sent', () => {
    const pending = { pending: true as const, localId: 'R1' };
    expect(deliveryIdOf({ role: 'user', localId: 'L1', seq: 4, attempts: [{}, pending] })).toBe(
      'R1',
    );
    expect(deliveryIdOf({ role: 'user', localId: 'L1', seq: 4 })).toBeUndefined();
    expect(deliveryIdOf({ role: 'user', localId: 'L1' })).toBe('L1');
    expect(deliveryIdOf({ role: 'user', localId: 'L1', seq: 4, queued: true })).toBe('L1');
    expect(deliveryIdOf({ role: 'assistant', localId: 'L1' })).toBeUndefined();
  });
});

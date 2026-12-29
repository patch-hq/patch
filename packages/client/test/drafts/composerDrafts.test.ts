import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { errorCopy } from '@patch/wire';
import {
  clearComposerDraft,
  COMPOSER_DRAFT_PREFIX,
  DRAFT_SEND_DEBOUNCE_MS,
  getComposerDraft,
  hasDraftText,
  setComposerDraft,
  useComposerDraftStore,
  chatRemoved,
} from '../../src/index.js';
import { changeFrames, outbox, usePresenceStore } from '../../src/index.js';
import { memory, platformBase, toasts, wire } from '../memory.js';

const store = () => useComposerDraftStore.getState();
const set = (chatId: string, text: string) => ({ type: 'composer_draft.set', chatId, text });
const clear = (chatId: string) => ({ type: 'composer_draft.clear', chatId });
const wait = (ms = DRAFT_SEND_DEBOUNCE_MS) => vi.advanceTimersByTimeAsync(ms);
/** The frames sent, without the times a write carries: those are checked on their own. */
const sent = () =>
  wire.sent.map((e) => {
    const frame = ((e as { event?: object }).event ?? e) as Record<string, unknown>;
    const { at: _at, sentAt: _sentAt, ...rest } = frame;
    return rest;
  });

beforeEach(() => {
  vi.useFakeTimers();
  memory.clear();
  store()._reset();
  usePresenceStore.setState({ connection: 'connected', hostOnline: true });
  changeFrames.takesChanges(false);
  changeFrames.ordersDrafts(true);
});
afterEach(() => {
  for (const e of outbox.list()) outbox.discard(e.kind === 'change' ? e.lane : e.chatId, e.localId);
  vi.useRealTimers();
});

describe('what is a draft', () => {
  it('is text with something in it: empty and whitespace-only leave nothing to restore', async () => {
    expect(hasDraftText('  \n')).toBe(false);
    setComposerDraft('a', 'text');
    setComposerDraft('a', '  ');
    expect(getComposerDraft('a')).toBe('');
    expect(memory.has(COMPOSER_DRAFT_PREFIX + 'a')).toBe(false);
  });

  it('is kept per chat: one chat never reads another’s text', async () => {
    setComposerDraft('a', 'for a');
    setComposerDraft('b', 'for b');
    clearComposerDraft('a');
    expect([getComposerDraft('a'), getComposerDraft('b'), getComposerDraft('c')]).toEqual([
      '',
      'for b',
      '',
    ]);
    expect(memory.get(COMPOSER_DRAFT_PREFIX + 'b')).toBe('for b');
  });

  it('is dropped with the chat that was removed', async () => {
    setComposerDraft('a', 'text');
    chatRemoved.emit('a');
    expect(getComposerDraft('a')).toBe('');
  });

  it('can be extended or replaced from outside, which the mounted composer is told of', async () => {
    store().insertLine('a', 'one');
    store().insertLine('a', 'two');
    expect(getComposerDraft('a')).toBe('one\ntwo');
    expect(store().external['a']).toEqual({ text: 'one\ntwo', n: 2 });
    store().replaceDraft('a', 'new');
    expect(store().external['a']).toEqual({ text: 'new', n: 3 });
  });
});

describe('what is kept on the device', () => {
  const start = async (seed: Record<string, string>) => {
    vi.resetModules();
    const m = await import('../memory.js');
    for (const [key, value] of Object.entries(seed)) m.memory.set(key, value);
    return { m, client: await import('../../src/index.js') };
  };

  it('is read back at start: drafts with text', async () => {
    const { client } = await start({
      [COMPOSER_DRAFT_PREFIX + 'a']: 'kept',
      [COMPOSER_DRAFT_PREFIX + 'b']: '  ',
    });
    expect(client.getComposerDraft('a')).toBe('kept');
    expect(client.getComposerDraft('b')).toBe('');
  });

  it('says so when a draft cannot be saved, and keeps it in memory', async () => {
    vi.spyOn(platformBase.storage, 'set').mockImplementation(() => {
      throw new Error('full');
    });
    setComposerDraft('a', 'text');
    expect(getComposerDraft('a')).toBe('text');
    expect(toasts.errors.map((e) => e.title)).toContainEqual(errorCopy.title('draftNotSaved'));
    vi.restoreAllMocks();
  });
});

describe('a device that refuses to store', () => {
  it('says one cause once while the person types, not once per keystroke and per save', async () => {
    vi.spyOn(platformBase.storage, 'set').mockImplementation(() => {
      throw new Error('full');
    });
    for (const text of ['h', 'he', 'hel']) {
      setComposerDraft('c', text);
      await wait(DRAFT_SEND_DEBOUNCE_MS + 1);
    }
    expect(toasts.errors).toHaveLength(1);
    vi.restoreAllMocks();
  });

  it('says it again once storage has worked in between', async () => {
    const set = vi.spyOn(platformBase.storage, 'set').mockImplementation(() => {
      throw new Error('full');
    });
    setComposerDraft('c', 'one');
    await wait(DRAFT_SEND_DEBOUNCE_MS + 1);
    set.mockRestore();
    setComposerDraft('c', 'two');
    await wait(DRAFT_SEND_DEBOUNCE_MS + 1);
    vi.spyOn(platformBase.storage, 'set').mockImplementation(() => {
      throw new Error('full');
    });
    setComposerDraft('c', 'three');
    await wait(DRAFT_SEND_DEBOUNCE_MS + 1);
    expect(toasts.errors).toHaveLength(2);
    vi.restoreAllMocks();
  });
});

describe('telling the server', () => {
  it('sends a burst of typing once, after the pause', async () => {
    for (const text of ['h', 'he', 'hel']) setComposerDraft('c', text);
    await wait(DRAFT_SEND_DEBOUNCE_MS - 1);
    expect(sent()).toEqual([]);
    await wait(1);
    expect(sent()).toEqual([set('c', 'hel')]);
  });

  it('sends nothing for text the server has since answered, or typed again unchanged', async () => {
    store().applyDraftUpdated('c', 'hello', Date.now() + 1);
    setComposerDraft('c', 'hello');
    await wait();
    expect(sent()).toEqual([]);
  });

  it('sends no times to a server that did not say it reads them: it would refuse the frame', async () => {
    changeFrames.ordersDrafts(false);
    setComposerDraft('c', 'hello');
    await wait();
    const frame = wire.sent[0] as { event?: Record<string, unknown> };
    expect(Object.keys(frame.event ?? (frame as Record<string, unknown>)).sort()).toEqual([
      'chatId',
      'text',
      'type',
    ]);
  });

  it('puts the time of the edit on the write, and the clock as it leaves', async () => {
    const typed = Date.now();
    setComposerDraft('c', 'hello');
    await wait(1000);
    const frame = wire.sent[0] as { event?: Record<string, unknown> };
    const event = frame.event ?? (frame as Record<string, unknown>);
    expect(event['at']).toBe(typed);
    expect(event['sentAt']).toBe(typed + DRAFT_SEND_DEBOUNCE_MS);
  });

  it('sends an emptied draft at once', async () => {
    setComposerDraft('c', 'hello');
    wire.sent = [];
    clearComposerDraft('c');
    await wait(0);
    expect(sent()).toEqual([clear('c')]);
  });

  it('keeps what it could not send while offline, as a change, and sends it when the link is back', async () => {
    usePresenceStore.setState({ connection: 'offline' });
    setComposerDraft('c', 'typed offline');
    await wait();
    expect(toasts.errors).toEqual([]);
    expect(getComposerDraft('c')).toBe('typed offline');
    expect(sent()).toEqual([]);
    expect(outbox.list()).toHaveLength(1);
    usePresenceStore.setState({ connection: 'connected' });
    outbox.reconnected();
    await wait(0);
    expect(sent()).toEqual([set('c', 'typed offline')]);
  });

  it('stamps the clock when a write held through an outage leaves, not when it was queued', async () => {
    usePresenceStore.setState({ connection: 'offline' });
    const typed = Date.now();
    setComposerDraft('c', 'typed offline');
    await wait(1000);
    await wait(60_000);
    usePresenceStore.setState({ connection: 'connected' });
    const back = Date.now();
    outbox.reconnected();
    await wait(0);
    const frame = wire.sent[0] as { event?: Record<string, unknown> };
    const event = frame.event ?? (frame as Record<string, unknown>);
    expect(event['at']).toBe(typed);
    expect(event['sentAt']).toBeGreaterThanOrEqual(back);
  });

  it('ends up sending the last of the edits made while the link is down', async () => {
    usePresenceStore.setState({ connection: 'offline' });
    setComposerDraft('c', 'one');
    await wait();
    setComposerDraft('c', 'one two');
    await wait();
    usePresenceStore.setState({ connection: 'connected' });
    outbox.reconnected();
    await wait(0);
    expect(sent().at(-1)).toEqual(set('c', 'one two'));
  });

  it('sends it as a change under an id, owed until the server answers it', async () => {
    changeFrames.takesChanges(true);
    setComposerDraft('c', 'hi');
    await wait();
    const frame = wire.sent[0] as { type: string; id: string; event: unknown };
    expect(frame).toMatchObject({ type: 'change', event: set('c', 'hi') });
    // Typed while the first is unanswered: it is not applied over by an older server copy.
    store().applyDraftUpdated('c', 'older', 1);
    expect(getComposerDraft('c')).toBe('hi');
    changeFrames.result({ type: 'change.result', id: frame.id, outcome: 'done' });
    await wait(0);
    expect(outbox.list()).toEqual([]);
  });

  it('says so when the device cannot store the change', async () => {
    vi.spyOn(outbox, 'submit').mockRejectedValue(new Error('boom'));
    setComposerDraft('c', 'hello');
    await wait();
    expect(toasts.errors.map((e) => e.title)).toEqual([errorCopy.title('draftNotSavedToServer')]);
    vi.restoreAllMocks();
  });
});

describe('what the server tells us', () => {
  it('sets, clears and seeds drafts', async () => {
    store().applyDraftUpdated('a', 'from elsewhere', 10);
    expect(getComposerDraft('a')).toBe('from elsewhere');
    store().applyDraftCleared('a', 11);
    store().applyDraftCleared('a', 12);
    expect(getComposerDraft('a')).toBe('');
    store().applyDraftList([{ chatId: 'b', text: 'seeded', updatedAt: 1 }]);
    expect(getComposerDraft('b')).toBe('seeded');
  });

  it('drops a draft it no longer has, but never one still owed', async () => {
    store().applyDraftUpdated('gone', 'x', 1);
    setComposerDraft('owed', 'typed');
    store().applyDraftList([]);
    expect([getComposerDraft('gone'), getComposerDraft('owed')]).toEqual(['', 'typed']);
  });

  it('takes nothing, however it is stamped, while an edit is owed: the server answers that edit', async () => {
    setComposerDraft('c', 'mine');
    store().applyDraftList([{ chatId: 'c', text: 'server', updatedAt: 1 }]);
    store().applyDraftUpdated('c', 'older echo', 1);
    store().applyDraftCleared('c', 1);
    store().applyDraftUpdated('c', 'typed later elsewhere', Date.now() + 1000);
    expect(getComposerDraft('c')).toBe('mine');
  });

  it('takes what the server holds instead of a write of its own that lost, and says what it replaced', async () => {
    setComposerDraft('c', 'mine, made earlier');
    await wait();
    store().applyDraftUpdated('c', 'theirs, made later', Date.now(), undefined, Date.now());
    expect(getComposerDraft('c')).toBe('theirs, made later');
    // Nothing typed vanishes without a trace: the replaced text is said, and can be put back.
    expect(toasts.errors.at(-1)).toMatchObject({
      title: errorCopy.title('draftReplaced'),
      opts: { detail: 'mine, made earlier' },
    });
    // The notice stays until dismissed, so whatever is there by then is kept too.
    setComposerDraft('c', 'theirs, and more');
    toasts.errors.at(-1)?.opts?.action?.run();
    expect(getComposerDraft('c')).toBe('theirs, and more\nmine, made earlier');
  });
});

describe('a draft that was sent', () => {
  it('stays gone while its clear is unconfirmed, and the clear is sent when the link is back', async () => {
    await wait();
    usePresenceStore.setState({ connection: 'offline' });
    setComposerDraft('a', 'text');
    clearComposerDraft('a');
    await wait(0);
    store().applyDraftList([{ chatId: 'a', text: 'text', updatedAt: 1 }]);
    expect(getComposerDraft('a')).toBe('');
    usePresenceStore.setState({ connection: 'connected' });
    outbox.reconnected();
    await wait(0);
    expect(sent()).toEqual([clear('a')]);
  });

  it('keeps owing until the server has answered the write, whatever it is told meanwhile', async () => {
    usePresenceStore.setState({ connection: 'offline' });
    clearComposerDraft('a');
    setComposerDraft('a', 'x');
    await wait();
    expect(outbox.list().length).toBeGreaterThan(0);
    store().applyDraftUpdated('a', 'theirs', Date.now() + 1000);
    expect(outbox.list().length).toBeGreaterThan(0);
    expect(getComposerDraft('a')).toBe('x');
  });
});

describe('a composer being typed in is never overwritten', () => {
  beforeEach(() => store().setFocused('c', true));

  it('says what another device wrote when typing here goes over it unseen, and can put it back under what is typed', async () => {
    store().applyDraftUpdated('c', 'their words', Date.now());
    setComposerDraft('c', 'mine');
    await wait();
    expect(toasts.errors.at(-1)).toMatchObject({
      title: errorCopy.title('draftReplaced'),
      opts: { detail: 'their words' },
    });
    toasts.errors.at(-1)?.opts?.action?.run();
    expect(getComposerDraft('c')).toBe('mine\ntheir words');
  });

  describe('and the server says back what this surface wrote', () => {
    const me = 'this-surface';
    beforeEach(() => usePresenceStore.setState({ surfaceId: me }));
    afterEach(() => usePresenceStore.setState({ surfaceId: null }));

    it('typing on, pause after pause, is never told its own earlier words were replaced', async () => {
      for (const text of ['h', 'he', 'hel']) {
        setComposerDraft('c', text);
        await wait();
        store().applyDraftUpdated('c', text, Date.now(), me);
      }
      // The echo of one write, arriving after the next was typed.
      setComposerDraft('c', 'hell');
      store().applyDraftUpdated('c', 'hel', Date.now(), me);
      await wait();
      expect(toasts.errors).toEqual([]);
      expect(getComposerDraft('c')).toBe('hell');
    });

    it('a reconnect that lists the draft as it stands says nothing when typing goes on', async () => {
      setComposerDraft('c', 'typed');
      await wait();
      store().applyDraftList([{ chatId: 'c', text: 'typed', updatedAt: Date.now() }]);
      setComposerDraft('c', 'typed on');
      await wait();
      expect(toasts.errors).toEqual([]);
    });

    it('words from elsewhere that this write went over are said, and do not come back on blur', async () => {
      setComposerDraft('c', 'mine');
      await wait();
      store().applyDraftUpdated('c', 'theirs', Date.now(), 'another');
      store().applyDraftUpdated('c', 'mine', Date.now(), me);
      expect(toasts.errors).toMatchObject([{ opts: { detail: 'theirs' } }]);
      store().setFocused('c', false);
      expect(getComposerDraft('c')).toBe('mine');
    });
  });

  it('holds an update and applies it on blur when it is newer than the last edit', async () => {
    store().applyDraftUpdated('c', 'theirs', Date.now() + 10_000);
    expect(getComposerDraft('c')).toBe('');
    expect(store().setFocused('c', false)).toBe('theirs');
    expect(getComposerDraft('c')).toBe('theirs');
  });

  it('keeps a keystroke made after the held update', async () => {
    store().applyDraftUpdated('c', 'ancient', 1);
    setComposerDraft('c', 'typed after');
    expect(store().setFocused('c', false)).toBeUndefined();
    expect(getComposerDraft('c')).toBe('typed after');
  });

  it('holds a snapshot the same way', async () => {
    store().applyDraftList([{ chatId: 'c', text: 'snapshot', updatedAt: Date.now() + 10_000 }]);
    expect(getComposerDraft('c')).toBe('');
    expect(store().setFocused('c', false)).toBe('snapshot');
  });

  it('keeps an edit still owed when a reconnect lists an earlier one, whatever time the server took it', async () => {
    setComposerDraft('c', 'typed since');
    store().applyDraftList([{ chatId: 'c', text: 'typed', updatedAt: Date.now() + 10_000 }]);
    expect(store().setFocused('c', false)).toBeUndefined();
    expect(getComposerDraft('c')).toBe('typed since');
  });

  it('shows what is typed on blur when an edit is still owed, whatever was held: the server answers that edit', async () => {
    setComposerDraft('c', 'mine');
    store().applyDraftCleared('c', Date.now() + 10_000);
    expect(store().setFocused('c', false)).toBeUndefined();
    expect(getComposerDraft('c')).toBe('mine');
  });

  it('applies the answer to a write that lost on blur, and says what it replaced', async () => {
    setComposerDraft('c', 'mine, made earlier');
    await wait();
    store().applyDraftUpdated('c', 'theirs, made later', Date.now(), undefined, Date.now());
    // Under the cursor nothing changes until the typing stops.
    expect(getComposerDraft('c')).toBe('mine, made earlier');
    expect(toasts.errors).toEqual([]);
    expect(store().setFocused('c', false)).toBe('theirs, made later');
    expect(getComposerDraft('c')).toBe('theirs, made later');
    expect(toasts.errors.at(-1)?.opts?.detail).toBe('mine, made earlier');
  });

  it('applies a clear at once when nothing typed here is unconfirmed, and tells the composer', async () => {
    store().setFocused('c', false);
    store().applyDraftUpdated('c', 'synced', 1000);
    store().setFocused('c', true);
    store().applyDraftUpdated('c', 'held', 2000);
    store().applyDraftCleared('c', Date.now() + 10_000);
    expect(getComposerDraft('c')).toBe('');
    expect(store().external['c']?.n).toBe(1);
    expect(store().setFocused('c', false)).toBeUndefined();
  });

  it('has nothing to apply on blur when nothing was held', async () => {
    expect(store().setFocused('c', false)).toBeUndefined();
    expect(store().isFocused('c')).toBe(false);
  });

  it('forgets a held update when the draft is sent', async () => {
    store().applyDraftUpdated('c', 'held', Date.now() + 10_000);
    clearComposerDraft('c');
    expect(store().setFocused('c', false)).toBeUndefined();
  });

  it('is not undone by the echo of its own earlier send', async () => {
    setComposerDraft('c', 'a');
    await wait();
    const echoAt = Date.now();
    await wait(10);
    setComposerDraft('c', 'ab');
    store().applyDraftUpdated('c', 'a', echoAt);
    store().setFocused('c', false);
    expect(getComposerDraft('c')).toBe('ab');
    await wait(5000);
    expect(sent().at(-1)).toEqual(set('c', 'ab'));
  });

  it('keeps the next message typed straight after a send when the echo of the clear arrives', async () => {
    setComposerDraft('c', 'first');
    clearComposerDraft('c');
    const echoAt = Date.now();
    await wait(10);
    setComposerDraft('c', 'next');
    store().applyDraftCleared('c', echoAt);
    store().setFocused('c', false);
    expect(getComposerDraft('c')).toBe('next');
    await wait(5000);
    expect(sent().at(-1)).toEqual(set('c', 'next'));
  });
});

describe('a draft held for the link', () => {
  it('is not counted among what is waiting to send, which is what the person did', async () => {
    usePresenceStore.setState({ connection: 'offline' });
    setComposerDraft('c', 'typed offline');
    await wait();
    expect(outbox.list()).toHaveLength(1);
    expect(outbox.stats(false).waiting).toBe(0);
  });

  it('is never given up: typed offline, two hours on, the link returns and the server holds the typed text', async () => {
    usePresenceStore.setState({ connection: 'offline' });
    setComposerDraft('c', 'typed offline');
    await wait();
    await wait(2 * 60 * 60_000);
    // An older copy from the server does not replace what is still owed.
    store().applyDraftUpdated('c', 'older', 1);
    expect(getComposerDraft('c')).toBe('typed offline');
    usePresenceStore.setState({ connection: 'connected' });
    outbox.reconnected();
    await wait(0);
    expect(sent().at(-1)).toEqual(set('c', 'typed offline'));
    expect(getComposerDraft('c')).toBe('typed offline');
  });
});

describe('the server’s echo of this surface’s own write, on a slow link', () => {
  beforeEach(() => {
    changeFrames.takesChanges(true);
    usePresenceStore.getState().setIdentity('acct', 'me');
  });

  /** Edit 1 is sent and unanswered; edit 2 is typed after it and waits behind it. */
  const twoEdits = async () => {
    setComposerDraft('c', 'one');
    await wait();
    await wait(1000);
    setComposerDraft('c', 'one two');
    await wait();
    return wire.sent[0] as { id: string };
  };

  it('does not discard the edit still waiting, nor put the older text back', async () => {
    const first = await twoEdits();
    // The server got edit 1 later than edit 2 was typed here.
    store().applyDraftUpdated('c', 'one', Date.now() + 2000, 'me');
    expect(getComposerDraft('c')).toBe('one two');
    expect(outbox.list()).toHaveLength(2);
    changeFrames.result({ type: 'change.result', id: first.id, outcome: 'done' });
    await wait(0);
    expect(sent().at(-1)).toEqual(set('c', 'one two'));
  });

  it('keeps an edit made after a write that lost, and that edit then wins', async () => {
    setComposerDraft('c', 'one');
    await wait();
    const lostAt = (wire.sent[0] as unknown as { event: { at: number } }).event.at;
    // The link drops after write 1 is answered as stale; edit 2 is typed and waits, stored, for the link.
    changeFrames.result({
      type: 'change.result',
      id: (wire.sent[0] as { id: string }).id,
      outcome: 'stale',
    });
    await wait(0);
    usePresenceStore.setState({ connection: 'offline' });
    await wait(1000);
    setComposerDraft('c', 'one two');
    await wait();
    expect(outbox.list()).toHaveLength(1);
    // What the server held in place of write 1 arrives: older than edit 2, so edit 2 stays.
    store().applyDraftUpdated('c', 'server text', Date.now(), undefined, lostAt);
    expect(getComposerDraft('c')).toBe('one two');
    expect(toasts.errors).toEqual([]);
    // Edit 2 is then what is sent, and so what the server holds.
    usePresenceStore.setState({ connection: 'connected' });
    outbox.reconnected();
    await wait(0);
    expect(sent().at(-1)).toEqual(set('c', 'one two'));
  });

  it('does not overwrite the typing under the cursor when it is focused', async () => {
    store().setFocused('c', true);
    await twoEdits();
    store().applyDraftUpdated('c', 'one', Date.now() + 2000, 'me');
    expect(store().setFocused('c', false)).toBeUndefined();
    expect(getComposerDraft('c')).toBe('one two');
    expect(outbox.list()).toHaveLength(2);
  });

  it('does not let the echo of an earlier clear bring back what was typed after it', async () => {
    setComposerDraft('c', 'one');
    await wait();
    clearComposerDraft('c');
    await wait(0);
    setComposerDraft('c', 'next');
    await wait();
    store().applyDraftCleared('c', Date.now() + 2000, 'me');
    expect(getComposerDraft('c')).toBe('next');
    expect(outbox.list().length).toBeGreaterThan(0);
  });

  it('takes nothing from another surface while its own edits are owed: the server answers them', async () => {
    await twoEdits();
    store().applyDraftUpdated('c', 'elsewhere', Date.now() + 2000, 'other');
    expect(getComposerDraft('c')).toBe('one two');
    expect(outbox.list()).toHaveLength(2);
  });
});

describe('after the app is closed and opened again', () => {
  it('keeps what was typed offline when the server’s list arrives before the outbox has been reloaded', async () => {
    usePresenceStore.setState({ connection: 'offline' });
    setComposerDraft('c', 'typed offline');
    await wait();
    const [held] = outbox.list();
    const outboxKey = `outbox/${(held as { lane: string }).lane}/${held!.localId}`;
    const seed = {
      [COMPOSER_DRAFT_PREFIX + 'c']: memory.get(COMPOSER_DRAFT_PREFIX + 'c')!,
      [outboxKey]: memory.get(outboxKey)!,
    };

    vi.resetModules();
    const m = await import('../memory.js');
    for (const [key, value] of Object.entries(seed)) m.memory.set(key, value);
    const client = await import('../../src/index.js');
    const handlers = new Map<string, (e: never) => void>();
    client.registerDraftEvents({
      onLink: () => undefined,
      own: (type: string, fn: (e: never) => void) => void handlers.set(type, fn),
    } as never);
    const receive = (event: { type: string }) => handlers.get(event.type)!(event as never);

    // The list comes first: the outbox has not been read yet, so nothing says the text is owed.
    receive({
      type: 'composer_draft.list',
      drafts: [{ chatId: 'c', text: 'older on the server', updatedAt: Date.now() + 10_000 }],
    } as never);
    await client.outbox.resume();
    await vi.advanceTimersByTimeAsync(0);
    expect(client.getComposerDraft('c')).toBe('typed offline');
    expect(client.outbox.list()).toHaveLength(1);

    // The link returns and the typed text is what the server is told.
    client.changeFrames.takesChanges(false);
    client.usePresenceStore.setState({ connection: 'connected' });
    client.outbox.reconnected();
    await vi.advanceTimersByTimeAsync(0);
    expect(
      m.wire.sent.map((e) => {
        const {
          at: _at,
          sentAt: _sentAt,
          ...rest
        } = ((e as { event?: object }).event ?? e) as Record<string, unknown>;
        return rest;
      }),
    ).toEqual([set('c', 'typed offline')]);
    // The server held a newer edit made elsewhere: the answer to that write is what it holds instead, taken at once.
    client.useComposerDraftStore
      .getState()
      .applyDraftUpdated('c', 'elsewhere', Date.now() + 5000, undefined, Date.now());
    expect(client.getComposerDraft('c')).toBe('elsewhere');
  });

  it('still owes an edit made before the restart: an update does not replace it', async () => {
    usePresenceStore.setState({ connection: 'offline' });
    setComposerDraft('c', 'typed offline');
    await wait();
    const [held] = outbox.list();
    const outboxKey = `outbox/${(held as { lane: string }).lane}/${held!.localId}`;
    const typedAt = Date.now();
    const seed = {
      [COMPOSER_DRAFT_PREFIX + 'c']: memory.get(COMPOSER_DRAFT_PREFIX + 'c')!,
      [outboxKey]: memory.get(outboxKey)!,
    };
    vi.resetModules();
    const m = await import('../memory.js');
    for (const [key, value] of Object.entries(seed)) m.memory.set(key, value);
    const client = await import('../../src/index.js');
    await client.outbox.resume();
    // A live update does not replace it, whatever it is stamped: the server answers the edit when it is sent.
    client.useComposerDraftStore.getState().applyDraftUpdated('c', 'old', typedAt - 5000, 'other');
    client.useComposerDraftStore.getState().applyDraftUpdated('c', 'new', typedAt + 5000, 'other');
    expect(client.getComposerDraft('c')).toBe('typed offline');
  });
});

describe('two sends of one draft at once', () => {
  it('stays owed until both are stored', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const real = outbox.submit.bind(outbox);
    let calls = 0;
    vi.spyOn(outbox, 'submit').mockImplementation(async (input) => {
      calls += 1;
      if (calls === 1) await gate;
      return real(input);
    });
    setComposerDraft('c', 'one');
    await wait();
    setComposerDraft('c', 'one two');
    await wait();
    // The second has been stored and sent; the first is still being stored.
    store().applyDraftUpdated('c', 'older', 1);
    expect(getComposerDraft('c')).toBe('one two');
    release();
    vi.restoreAllMocks();
  });
});

describe('a draft being stored when the stores are reset', () => {
  it('finishes without owing anything', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const real = outbox.submit.bind(outbox);
    vi.spyOn(outbox, 'submit').mockImplementation(async (input) => {
      await gate;
      return real(input);
    });
    setComposerDraft('c', 'one');
    await wait();
    store()._reset();
    release();
    await wait(0);
    vi.restoreAllMocks();
  });
});

describe('a draft the server refuses', () => {
  it('is said once and not kept', async () => {
    changeFrames.takesChanges(true);
    setComposerDraft('c', 'hello');
    await wait();
    const frame = wire.sent[0] as { id: string };
    changeFrames.result({ type: 'change.result', id: frame.id, outcome: 'refused', message: 'no' });
    await wait(0);
    expect(toasts.errors.map((e) => e.title)).toEqual([errorCopy.title('draftNotSavedToServer')]);
    expect(outbox.list()).toEqual([]);
  });
});

describe('before the surface has configured the client', () => {
  it('holds what waits for it, runs it once configured, and runs later ones at once', async () => {
    vi.resetModules();
    const fresh = await import('../../src/platform.js');
    const ran: string[] = [];
    fresh.whenConfigured(() => ran.push('waited'));
    expect(ran).toEqual([]);
    fresh.configureClient(platformBase);
    fresh.whenConfigured(() => ran.push('after'));
    expect(ran).toEqual(['waited', 'after']);
  });
});

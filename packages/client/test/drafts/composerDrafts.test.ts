import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { errorCopy } from '@patch/wire';
import {
  clearComposerDraft,
  COMPOSER_DRAFT_PREFIX,
  COMPOSER_IMPORTED_KEY,
  COMPOSER_PENDING_KEY,
  DRAFT_SEND_DEBOUNCE_MS,
  getComposerDraft,
  hasDraftText,
  setComposerDraft,
  useComposerDraftStore,
  chatRemoved,
} from '../../src/index.js';
import { memory, platformBase, toasts, wire } from '../memory.js';

const store = () => useComposerDraftStore.getState();
const set = (chatId: string, text: string) => ({ type: 'composer_draft.set', chatId, text });
const clear = (chatId: string) => ({ type: 'composer_draft.clear', chatId });
const wait = (ms = DRAFT_SEND_DEBOUNCE_MS) => vi.advanceTimersByTime(ms);

beforeEach(() => {
  vi.useFakeTimers();
  memory.clear();
  store()._reset();
});
afterEach(() => vi.useRealTimers());

describe('what is a draft', () => {
  it('is text with something in it: empty and whitespace-only leave nothing to restore', () => {
    expect(hasDraftText('  \n')).toBe(false);
    setComposerDraft('a', 'text');
    setComposerDraft('a', '  ');
    expect(getComposerDraft('a')).toBe('');
    expect(memory.has(COMPOSER_DRAFT_PREFIX + 'a')).toBe(false);
  });

  it('is kept per chat: one chat never reads another’s text', () => {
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

  it('is dropped with the chat that was removed', () => {
    setComposerDraft('a', 'text');
    chatRemoved.emit('a');
    expect(getComposerDraft('a')).toBe('');
  });

  it('can be extended or replaced from outside, which the mounted composer is told of', () => {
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

  it('is read back at start: drafts with text, and what was still owed to the server', async () => {
    const { m, client } = await start({
      [COMPOSER_DRAFT_PREFIX + 'a']: 'kept',
      [COMPOSER_DRAFT_PREFIX + 'b']: '  ',
      [COMPOSER_PENDING_KEY]: JSON.stringify(['a', 7]),
    });
    expect(client.getComposerDraft('a')).toBe('kept');
    expect(client.getComposerDraft('b')).toBe('');
    client.useComposerDraftStore.getState().applyDraftUpdated('b', 'x', 5);
    client.useComposerDraftStore.getState().resendPendingOnReconnect();
    expect(m.wire.sent).toEqual([set('a', 'kept')]);
    client.useComposerDraftStore.getState().applyDraftUpdated('a', 'theirs', 5);
    expect(client.getComposerDraft('a')).toBe('theirs');
  });

  it('is told of when the list of what is owed cannot be read, and read as empty', async () => {
    const { m, client } = await start({ [COMPOSER_PENDING_KEY]: '{' });
    expect(m.toasts.errors).toHaveLength(1);
    await start({ [COMPOSER_PENDING_KEY]: '{"a":1}' });
    client.useComposerDraftStore.getState().resendPendingOnReconnect();
    expect(m.wire.sent).toEqual([]);
  });

  it('says so when a draft cannot be saved, and keeps it in memory', () => {
    vi.spyOn(platformBase.storage, 'set').mockImplementation(() => {
      throw new Error('full');
    });
    setComposerDraft('a', 'text');
    expect(getComposerDraft('a')).toBe('text');
    expect(toasts.errors.map((e) => e.title)).toContainEqual(errorCopy.title('draftNotSaved'));
    vi.restoreAllMocks();
  });
});

describe('telling the server', () => {
  it('sends a burst of typing once, after the pause', () => {
    for (const text of ['h', 'he', 'hel']) setComposerDraft('c', text);
    wait(DRAFT_SEND_DEBOUNCE_MS - 1);
    expect(wire.sent).toEqual([]);
    wait(1);
    expect(wire.sent).toEqual([set('c', 'hel')]);
  });

  it('sends nothing for text the server has since answered, or typed again unchanged', () => {
    setComposerDraft('c', 'hello');
    store().applyDraftUpdated('c', 'hello', Date.now() + 1);
    setComposerDraft('c', 'hello');
    wait();
    expect(wire.sent).toEqual([]);
  });

  it('sends an emptied draft at once', () => {
    setComposerDraft('c', 'hello');
    wire.sent = [];
    clearComposerDraft('c');
    expect(wire.sent).toEqual([clear('c')]);
  });

  it('keeps what it could not send while offline and sends it when the link is back', () => {
    wire.down = true;
    setComposerDraft('c', 'typed offline');
    wait();
    expect(toasts.errors).toEqual([]);
    expect(getComposerDraft('c')).toBe('typed offline');
    wire.down = false;
    store().resendPendingOnReconnect();
    expect(wire.sent).toEqual([set('c', 'typed offline')]);
    store().resendPendingOnReconnect();
    expect(wire.sent).toHaveLength(1);
  });

  it('keeps what is owed across a reload', () => {
    wire.down = true;
    setComposerDraft('c', 'typed offline');
    expect(JSON.parse(memory.get(COMPOSER_PENDING_KEY)!)).toEqual(['c']);
  });

  it('says so when the server cannot be told', () => {
    vi.spyOn(platformBase.delivery!, 'send').mockImplementation(() => {
      throw new Error('boom');
    });
    setComposerDraft('c', 'hello');
    wait();
    expect(toasts.errors.map((e) => e.title)).toEqual([errorCopy.title('draftNotSavedToServer')]);
    vi.restoreAllMocks();
  });
});

describe('what the server tells us', () => {
  it('sets, clears and seeds drafts', () => {
    store().applyDraftUpdated('a', 'from elsewhere', 10);
    expect(getComposerDraft('a')).toBe('from elsewhere');
    store().applyDraftCleared('a', 11);
    store().applyDraftCleared('a', 12);
    expect(getComposerDraft('a')).toBe('');
    store().applyDraftList([{ chatId: 'b', text: 'seeded', updatedAt: 1 }]);
    expect(getComposerDraft('b')).toBe('seeded');
  });

  it('drops a draft it no longer has, but never one still owed', () => {
    store().applyDraftUpdated('gone', 'x', 1);
    setComposerDraft('owed', 'typed');
    store().applyDraftList([]);
    expect([getComposerDraft('gone'), getComposerDraft('owed')]).toEqual(['', 'typed']);
  });

  it('does not let an older snapshot or echo replace an edit still owed', () => {
    setComposerDraft('c', 'mine');
    store().applyDraftList([{ chatId: 'c', text: 'server', updatedAt: 1 }]);
    store().applyDraftUpdated('c', 'older echo', 1);
    store().applyDraftCleared('c', 1);
    expect(getComposerDraft('c')).toBe('mine');
    store().applyDraftUpdated('c', 'typed later elsewhere', Date.now() + 1000);
    expect(getComposerDraft('c')).toBe('typed later elsewhere');
  });
});

describe('a draft that was sent', () => {
  it('stays gone when the server never confirmed it was cleared, and the clear is sent again', () => {
    setComposerDraft('a', 'text');
    wait();
    clearComposerDraft('a');
    wire.sent = [];
    store().applyDraftList([{ chatId: 'a', text: 'text', updatedAt: 1 }]);
    expect(getComposerDraft('a')).toBe('');
    store().resendPendingOnReconnect();
    expect(wire.sent).toEqual([clear('a')]);
    store().applyDraftCleared('a', Date.now() + 1000);
    wire.sent = [];
    store().resendPendingOnReconnect();
    expect(wire.sent).toEqual([]);
  });
});

describe('drafts imported from an older place', () => {
  async function startImported() {
    vi.resetModules();
    const m = await import('../memory.js');
    m.memory.set(COMPOSER_DRAFT_PREFIX + 'kept', 'old text');
    m.memory.set(COMPOSER_DRAFT_PREFIX + 'unknown', 'only here');
    m.memory.set(COMPOSER_IMPORTED_KEY, JSON.stringify(['kept', 'unknown']));
    const client = await import('../../src/index.js');
    return { m, store: client.useComposerDraftStore.getState() };
  }

  it('give way to the server’s copy, and are sent where the server has none', async () => {
    const { m, store: fresh } = await startImported();
    fresh.applyDraftList([{ chatId: 'kept', text: 'newer on server', updatedAt: 5 }]);
    expect(fresh.get('kept')).toBe('newer on server');
    expect(fresh.get('unknown')).toBe('only here');
    vi.advanceTimersByTime(DRAFT_SEND_DEBOUNCE_MS);
    expect(m.wire.sent).toEqual([set('unknown', 'only here')]);
    expect(m.memory.has(COMPOSER_IMPORTED_KEY)).toBe(true);
    expect(JSON.parse(m.memory.get(COMPOSER_IMPORTED_KEY)!)).toEqual([]);
  });

  it('are settled by what the server says of them, and an edit made first is the draft’s to send', async () => {
    const { m, store: fresh } = await startImported();
    fresh.applyDraftUpdated('kept', 'newer on server', 5);
    fresh.setDraft('unknown', 'edited here');
    fresh.applyDraftList([
      { chatId: 'kept', text: 'newer on server', updatedAt: 5 },
      { chatId: 'unknown', text: 'older on server', updatedAt: 1 },
    ]);
    expect(fresh.get('kept')).toBe('newer on server');
    expect(fresh.get('unknown')).toBe('edited here');
    vi.advanceTimersByTime(DRAFT_SEND_DEBOUNCE_MS);
    expect(m.wire.sent).toEqual([set('unknown', 'edited here')]);
    expect(JSON.parse(m.memory.get(COMPOSER_IMPORTED_KEY)!)).toEqual([]);
  });

  it('are not sent before the server has been heard', async () => {
    const { m } = await startImported();
    vi.advanceTimersByTime(DRAFT_SEND_DEBOUNCE_MS * 5);
    expect(m.wire.sent).toEqual([]);
  });
});

describe('a composer being typed in is never overwritten', () => {
  beforeEach(() => store().setFocused('c', true));

  it('holds an update and applies it on blur when it is newer than the last edit', () => {
    store().applyDraftUpdated('c', 'theirs', Date.now() + 10_000);
    expect(getComposerDraft('c')).toBe('');
    expect(store().setFocused('c', false)).toBe('theirs');
    expect(getComposerDraft('c')).toBe('theirs');
  });

  it('keeps a keystroke made after the held update', () => {
    store().applyDraftUpdated('c', 'ancient', 1);
    setComposerDraft('c', 'typed after');
    expect(store().setFocused('c', false)).toBeUndefined();
    expect(getComposerDraft('c')).toBe('typed after');
  });

  it('holds a snapshot the same way', () => {
    setComposerDraft('c', 'mine');
    store().applyDraftList([{ chatId: 'c', text: 'snapshot', updatedAt: Date.now() + 10_000 }]);
    expect(getComposerDraft('c')).toBe('mine');
    expect(store().setFocused('c', false)).toBe('snapshot');
  });

  it('applies a held clear on blur as an emptied composer', () => {
    setComposerDraft('c', 'mine');
    store().applyDraftCleared('c', Date.now() + 10_000);
    expect(getComposerDraft('c')).toBe('mine');
    expect(store().setFocused('c', false)).toBe('');
    expect(getComposerDraft('c')).toBe('');
  });

  it('applies a clear at once when nothing typed here is unconfirmed, and tells the composer', () => {
    store().setFocused('c', false);
    store().applyDraftUpdated('c', 'synced', 1000);
    store().setFocused('c', true);
    store().applyDraftUpdated('c', 'held', 2000);
    store().applyDraftCleared('c', Date.now() + 10_000);
    expect(getComposerDraft('c')).toBe('');
    expect(store().external['c']?.n).toBe(1);
    expect(store().setFocused('c', false)).toBeUndefined();
  });

  it('has nothing to apply on blur when nothing was held', () => {
    expect(store().setFocused('c', false)).toBeUndefined();
    expect(store().isFocused('c')).toBe(false);
  });

  it('forgets a held update when the draft is sent', () => {
    store().applyDraftUpdated('c', 'held', Date.now() + 10_000);
    clearComposerDraft('c');
    expect(store().setFocused('c', false)).toBeUndefined();
  });

  it('is not undone by the echo of its own earlier send', () => {
    setComposerDraft('c', 'a');
    wait();
    const echoAt = Date.now();
    wait(10);
    setComposerDraft('c', 'ab');
    store().applyDraftUpdated('c', 'a', echoAt);
    store().setFocused('c', false);
    expect(getComposerDraft('c')).toBe('ab');
    wait(5000);
    expect(wire.sent.at(-1)).toEqual(set('c', 'ab'));
  });

  it('keeps the next message typed straight after a send when the echo of the clear arrives', () => {
    setComposerDraft('c', 'first');
    clearComposerDraft('c');
    const echoAt = Date.now();
    wait(10);
    setComposerDraft('c', 'next');
    store().applyDraftCleared('c', echoAt);
    store().setFocused('c', false);
    expect(getComposerDraft('c')).toBe('next');
    wait(5000);
    expect(wire.sent.at(-1)).toEqual(set('c', 'next'));
  });
});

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
const sent = () => wire.sent.map((e) => (e as { event?: unknown }).event ?? e);

beforeEach(() => {
  vi.useFakeTimers();
  memory.clear();
  store()._reset();
  usePresenceStore.setState({ connection: 'connected', hostOnline: true });
  changeFrames.takesChanges(false);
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

describe('telling the server', () => {
  it('sends a burst of typing once, after the pause', async () => {
    for (const text of ['h', 'he', 'hel']) setComposerDraft('c', text);
    await wait(DRAFT_SEND_DEBOUNCE_MS - 1);
    expect(sent()).toEqual([]);
    await wait(1);
    expect(sent()).toEqual([set('c', 'hel')]);
  });

  it('sends nothing for text the server has since answered, or typed again unchanged', async () => {
    setComposerDraft('c', 'hello');
    store().applyDraftUpdated('c', 'hello', Date.now() + 1);
    setComposerDraft('c', 'hello');
    await wait();
    expect(sent()).toEqual([]);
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

  it('does not let an older snapshot or echo replace an edit still owed', async () => {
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

  it('stops owing once the server says where the draft stands', async () => {
    usePresenceStore.setState({ connection: 'offline' });
    clearComposerDraft('a');
    setComposerDraft('a', 'x');
    await wait();
    expect(outbox.list().length).toBeGreaterThan(0);
    store().applyDraftUpdated('a', 'theirs', Date.now() + 1000);
    expect(outbox.list()).toEqual([]);
    expect(getComposerDraft('a')).toBe('theirs');
  });
});

describe('a composer being typed in is never overwritten', () => {
  beforeEach(() => store().setFocused('c', true));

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
    setComposerDraft('c', 'mine');
    store().applyDraftList([{ chatId: 'c', text: 'snapshot', updatedAt: Date.now() + 10_000 }]);
    expect(getComposerDraft('c')).toBe('mine');
    expect(store().setFocused('c', false)).toBe('snapshot');
  });

  it('applies a held clear on blur as an emptied composer', async () => {
    setComposerDraft('c', 'mine');
    store().applyDraftCleared('c', Date.now() + 10_000);
    expect(getComposerDraft('c')).toBe('mine');
    expect(store().setFocused('c', false)).toBe('');
    expect(getComposerDraft('c')).toBe('');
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

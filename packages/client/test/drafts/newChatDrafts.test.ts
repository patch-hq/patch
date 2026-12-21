import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { errorCopy } from '@patch/wire';
import {
  DRAFT_SEND_DEBOUNCE_MS,
  isKeptDraft,
  NEW_CHAT_DRAFTS_KEY,
  NEW_CHAT_IMPORTED_KEY,
  NEW_CHAT_PENDING_KEY,
  useNewChatDraftStore,
} from '../../src/index.js';
import { attachments, dictating, memory, platformBase, toasts, wire } from '../memory.js';

const store = () => useNewChatDraftStore.getState();
const wait = (ms = DRAFT_SEND_DEBOUNCE_MS) => vi.advanceTimersByTime(ms);
const body = (id: string, text: string, extra: object = {}) => ({ id, folder: '', text, ...extra });
const set = (id: string, text: string, extra: object = {}) => ({
  type: 'new_chat_draft.set',
  draft: body(id, text, extra),
});
const remove = (id: string) => ({ type: 'new_chat_draft.remove', id });
const start = (text = 'hello') => {
  const id = store().create('/work');
  store().update(id, { text });
  return id;
};

beforeEach(() => {
  vi.useFakeTimers();
  memory.clear();
  store()._reset();
});
afterEach(() => vi.useRealTimers());

describe('the drafts of chats not yet started', () => {
  it('creates, edits and lists the newest first, and the edit moves it to the front', () => {
    const a = store().create('/a');
    const b = store().create();
    expect(store().order).toEqual([b, a]);
    store().update(a, { folder: '/x', model: 'm', hostId: 'h', text: 'hi' });
    expect(store().order).toEqual([a, b]);
    expect(store().get(a)).toMatchObject({ folder: '/x', model: 'm', hostId: 'h', text: 'hi' });
    store().update('missing', { text: 'x' });
    expect(store().get('missing')).toBeUndefined();
  });

  it('is cached on the device with its order, and read back at start', async () => {
    const a = start('one');
    const b = start('two');
    store().update(b, { model: 'm', hostId: 'h' });
    store().commitChat(a, 'chat-1');
    store().markFailed(a, 'one', { sentence: 'refused', detail: 'why' });
    const saved = memory.get(NEW_CHAT_DRAFTS_KEY)!;
    const pending = memory.get(NEW_CHAT_PENDING_KEY)!;
    vi.resetModules();
    const m = await import('../memory.js');
    m.memory.set(NEW_CHAT_DRAFTS_KEY, saved);
    m.memory.set(NEW_CHAT_PENDING_KEY, pending);
    const client = await import('../../src/index.js');
    const fresh = client.useNewChatDraftStore.getState();
    expect(fresh.order).toEqual([a, b]);
    expect(fresh.get(a)).toMatchObject({
      chatId: 'chat-1',
      failure: { sentence: 'refused', detail: 'why' },
    });
    expect(fresh.get(b)).toMatchObject({ model: 'm', hostId: 'h' });
    fresh.resendPendingOnReconnect();
    expect(m.wire.sent.map((e) => (e as { draft?: { id: string } }).draft?.id)).toEqual([a, b]);
  });

  it('reads damaged entries as nothing wrong with the rest, and says so when the cache cannot be read', async () => {
    vi.resetModules();
    const m = await import('../memory.js');
    m.memory.set(
      NEW_CHAT_DRAFTS_KEY,
      JSON.stringify({
        drafts: {
          ok: { folder: '', text: 't', failure: { sentence: 's', at: 1 } },
          bad: { folder: 1 },
          odd: { folder: '', text: 'u', failure: 5, continuedFrom: 'c0' },
        },
      }),
    );
    const client = await import('../../src/index.js');
    expect(Object.keys(client.useNewChatDraftStore.getState().drafts).sort()).toEqual([
      'odd',
      'ok',
    ]);
    vi.resetModules();
    const broken = await import('../memory.js');
    broken.memory.set(NEW_CHAT_DRAFTS_KEY, '{');
    await import('../../src/index.js');
    expect(broken.toasts.errors.map((e) => e.title)).toEqual([errorCopy.title('draftNotSaved')]);
  });

  it('says so when it cannot be cached', () => {
    vi.spyOn(platformBase.storage, 'set').mockImplementation(() => {
      throw new Error('full');
    });
    store().create();
    expect(toasts.errors.map((e) => e.title)).toContainEqual(errorCopy.title('draftNotSaved'));
    vi.restoreAllMocks();
  });

  it('records the chat it became and forgets it again, and clears a failure', () => {
    const id = start();
    store().commitChat(id, 'chat-1');
    expect(store().get(id)?.chatId).toBe('chat-1');
    store().commitChat(id, null);
    expect(store().get(id)?.chatId).toBeUndefined();
    store().commitChat('missing', 'x');
    store().markFailed('missing', 't', { sentence: 's' });
    store().clearFailure(id);
    store().markFailed(id, 'again', { sentence: 'no' });
    expect(store().get(id)?.failure?.sentence).toBe('no');
    store().clearFailure(id);
    expect(store().get(id)?.failure).toBeUndefined();
  });
});

describe('telling the server', () => {
  it('sends a draft with text once after the pause, and never a blank one', () => {
    const id = store().create();
    store().update(id, { folder: '/x' });
    wait();
    expect(wire.sent).toEqual([]);
    store().update(id, { text: 'h' });
    store().update(id, { text: 'hi', model: 'm', hostId: 'h' });
    wait();
    expect(wire.sent).toEqual([set(id, 'hi', { folder: '/x', model: 'm', hostId: 'h' })]);
  });

  it('carries the chat a draft continues', () => {
    const id = start('go on');
    wait();
    store().applyUpdated(body(id, 'go on', { continuedFrom: 'c0' }), Date.now() + 1);
    store().update(id, { text: 'go on!' });
    wait();
    expect(wire.sent.at(-1)).toEqual(set(id, 'go on!', { continuedFrom: 'c0' }));
  });

  it('removes a draft whose text was emptied, and one that is discarded, at once for a discard', () => {
    const id = start();
    wait();
    store().update(id, { text: '  ' });
    wait();
    expect(wire.sent.at(-1)).toEqual(remove(id));
    const other = start('x');
    wire.sent = [];
    store().remove(other);
    expect(wire.sent).toEqual([remove(other)]);
    store().remove(other);
    expect(wire.sent).toHaveLength(1);
  });

  it('keeps what it could not send while offline, and sends it again when the link is back', () => {
    wire.down = true;
    const id = start();
    wait();
    expect(toasts.errors).toEqual([]);
    wire.down = false;
    store().resendPendingOnReconnect();
    expect(wire.sent).toEqual([set(id, 'hello', { folder: '/work' })]);
  });

  it('marks a refused first send as unsent text to keep, and sends it', () => {
    const id = store().create();
    store().markFailed(id, 'kept', { sentence: 'no' });
    wait();
    expect(wire.sent).toEqual([set(id, 'kept')]);
    const blank = store().create();
    store().markFailed(blank, ' ', { sentence: 'no' });
    wait();
    expect(wire.sent).toHaveLength(1);
  });
});

describe('a draft that was sent', () => {
  it('stays gone when the server never confirmed its removal, and the removal is sent again', () => {
    const id = start();
    wait();
    store().remove(id);
    wire.sent = [];
    store().applyList([{ ...body(id, 'hello', { folder: '/work' }), updatedAt: 1 }]);
    expect(store().get(id)).toBeUndefined();
    store().resendPendingOnReconnect();
    expect(wire.sent).toEqual([remove(id)]);
    store().applyRemoved(id, Date.now() + 1000);
    wire.sent = [];
    store().resendPendingOnReconnect();
    expect(wire.sent).toEqual([]);
  });
});

describe('drafts imported from an older place', () => {
  it('give way to the server’s copy, and are sent where the server has none', async () => {
    const old = (id: string, text: string) => ({ id, folder: '/old', text, updatedAt: 1 });
    vi.resetModules();
    const m = await import('../memory.js');
    m.memory.set(
      NEW_CHAT_DRAFTS_KEY,
      JSON.stringify({
        drafts: { kept: old('kept', 'old text'), unknown: old('unknown', 'only here') },
        order: ['kept', 'unknown'],
      }),
    );
    m.memory.set(NEW_CHAT_IMPORTED_KEY, JSON.stringify(['kept', 'unknown']));
    const fresh = (await import('../../src/index.js')).useNewChatDraftStore.getState();
    vi.advanceTimersByTime(DRAFT_SEND_DEBOUNCE_MS * 5);
    expect(m.wire.sent).toEqual([]);
    fresh.applyList([{ ...body('kept', 'newer on server'), updatedAt: 5 }]);
    expect(fresh.get('kept')?.text).toBe('newer on server');
    expect(fresh.get('unknown')?.text).toBe('only here');
    vi.advanceTimersByTime(DRAFT_SEND_DEBOUNCE_MS);
    expect(m.wire.sent).toEqual([set('unknown', 'only here', { folder: '/old' })]);
  });
});

describe('what the server tells us', () => {
  it('lists drafts, replaces them and drops them, keeping what only this device knows', () => {
    store().applyList([{ ...body('a', 'one'), updatedAt: 1 }]);
    store().commitChat('a', 'chat-1');
    store().markFailed('a', 'one', { sentence: 'no' });
    wire.sent = [];
    wait();
    store().applyUpdated(body('a', 'two'), 9);
    store().applyUpdated(body('b', 'new'), 9);
    expect(store().order).toEqual(['b', 'a']);
    expect(store().get('a')).toMatchObject({
      text: 'two',
      chatId: 'chat-1',
      failure: { sentence: 'no' },
    });
    store().applyRemoved('a', 10);
    store().applyRemoved('a', 11);
    expect(store().get('a')).toBeUndefined();
  });

  it('drops a draft it no longer has, but keeps blank ones and writes still owed', () => {
    store().applyList([{ ...body('gone', 't'), updatedAt: 1 }]);
    const blank = store().create();
    const owed = start('mine');
    store().applyList([
      { ...body('other', 't'), updatedAt: 1 },
      { ...body(owed, 'older'), updatedAt: 1 },
    ]);
    expect(Object.keys(store().drafts).sort()).toEqual([blank, owed, 'other'].sort());
    expect(store().get(owed)?.text).toBe('mine');
  });

  it('does not let its own stale echo replace newer typing', () => {
    const id = start('first');
    wait();
    const echoAt = Date.now();
    wait(10);
    store().update(id, { text: 'first, then more' });
    store().applyUpdated(body(id, 'first'), echoAt);
    store().applyRemoved(id, echoAt);
    expect(store().get(id)?.text).toBe('first, then more');
  });

  it('holds updates for a draft being typed in and applies them on blur if newer', () => {
    const id = start('mine');
    store().setFocused(id, true);
    expect(store().isFocused(id)).toBe(true);
    store().applyUpdated(body(id, 'theirs'), Date.now() + 10_000);
    store().applyList([{ ...body(id, 'listed'), updatedAt: Date.now() + 10_000 }]);
    expect(store().get(id)?.text).toBe('mine');
    expect(store().setFocused(id, false)).toBe('listed');
    expect(store().get(id)?.text).toBe('listed');
    store().setFocused(id, true);
    store().applyRemoved(id, Date.now() + 20_000);
    expect(store().setFocused(id, false)).toBe('');
    expect(store().get(id)).toBeUndefined();
    expect(store().setFocused(id, false)).toBeUndefined();
  });
});

describe('which drafts are kept', () => {
  it('drops blank drafts but spares the one being sat on, one with a file, and one being dictated into', () => {
    const blank = store().create();
    const whitespace = store().create();
    store().update(whitespace, { text: '  ' });
    const sitting = store().create();
    const filed = store().create();
    const dictated = store().create();
    const texted = start();
    attachments.useComposerAttachmentStore
      .getState()
      .attach(filed, { kind: 'new-chat-draft', draftId: filed }, [
        { name: 'f.txt', mimeType: 'text/plain' },
      ]);
    dictating.add(dictated);
    store().pruneBlank(sitting);
    expect(Object.keys(store().drafts).sort()).toEqual([dictated, filed, sitting, texted].sort());
    expect(isKeptDraft({ id: blank, text: '' })).toBe(false);
    store().pruneBlank();
    expect(store().get(sitting)).toBeUndefined();
    store().pruneBlank();
  });
});

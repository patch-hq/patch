import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { errorCopy } from '@patch/wire';
import {
  DRAFT_SEND_DEBOUNCE_MS,
  isKeptDraft,
  NEW_CHAT_DRAFTS_KEY,
  useNewChatDraftStore,
} from '../../src/index.js';
import { changeFrames, outbox, usePresenceStore } from '../../src/index.js';
import { attachments, dictating, memory, platformBase, toasts, wire } from '../memory.js';

const store = () => useNewChatDraftStore.getState();
const wait = (ms = DRAFT_SEND_DEBOUNCE_MS) => vi.advanceTimersByTimeAsync(ms);
/** The frames sent, without the times a write carries: those are checked on their own. */
const sent = () =>
  wire.sent.map((e) => {
    const frame = ((e as { event?: object }).event ?? e) as Record<string, unknown>;
    const { at: _at, sentAt: _sentAt, ...rest } = frame;
    return rest;
  });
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
  usePresenceStore.setState({ connection: 'connected', hostOnline: true });
  changeFrames.takesChanges(false);
  changeFrames.ordersDrafts(true);
});
afterEach(() => {
  for (const e of outbox.list()) outbox.discard(e.kind === 'change' ? e.lane : e.chatId, e.localId);
});
afterEach(() => vi.useRealTimers());

describe('the drafts of chats not yet started', () => {
  it('creates, edits and lists the newest first, and the edit moves it to the front', async () => {
    const a = store().create('/a');
    const b = store().create();
    expect(store().order).toEqual([b, a]);
    store().update(a, { folder: '/x', model: 'm', hostId: 'h', text: 'hi' });
    expect(store().order).toEqual([a, b]);
    expect(store().get(a)).toMatchObject({ folder: '/x', model: 'm', hostId: 'h', text: 'hi' });
    store().update('missing', { text: 'x' });
    expect(store().get('missing')).toBeUndefined();
  });

  it('opening a draft, which writes back where it will run, neither moves it nor sends it', async () => {
    const a = store().create('/a');
    store().update(a, { text: 'one', hostId: 'h' });
    const b = start('two');
    await wait();
    wire.sent.length = 0;
    const before = store().get(a);
    store().update(a, { hostId: 'h' });
    store().update(a, { folder: '/a' });
    store().update(a, { model: undefined });
    await wait();
    expect(store().order).toEqual([b, a]);
    expect(store().get(a)).toBe(before);
    expect(sent()).toEqual([]);
  });

  it('a draft whose host or folder changed is saved where it stands in the list', async () => {
    const a = start('one');
    const b = start('two');
    await wait();
    wire.sent.length = 0;
    store().update(a, { hostId: 'other', folder: '/other' });
    await wait();
    expect(store().order).toEqual([b, a]);
    expect(sent()).toEqual([set(a, 'one', { hostId: 'other', folder: '/other' })]);
  });

  it('is cached on the device with its order, and read back at start', async () => {
    const a = start('one');
    const b = start('two');
    store().update(b, { model: 'm', hostId: 'h' });
    store().commitChat(a, 'chat-1');
    store().markFailed(a, 'one', { sentence: 'refused', detail: 'why' });
    const saved = memory.get(NEW_CHAT_DRAFTS_KEY)!;
    vi.resetModules();
    const m = await import('../memory.js');
    m.memory.set(NEW_CHAT_DRAFTS_KEY, saved);
    const client = await import('../../src/index.js');
    const fresh = client.useNewChatDraftStore.getState();
    expect(fresh.order).toEqual([a, b]);
    expect(fresh.get(a)).toMatchObject({
      chatId: 'chat-1',
      failure: { sentence: 'refused', detail: 'why' },
    });
    expect(fresh.get(b)).toMatchObject({ model: 'm', hostId: 'h' });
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

  it('says so when it cannot be cached', async () => {
    vi.spyOn(platformBase.storage, 'set').mockImplementation(() => {
      throw new Error('full');
    });
    store().create();
    expect(toasts.errors.map((e) => e.title)).toContainEqual(errorCopy.title('draftNotSaved'));
    vi.restoreAllMocks();
  });

  it('records the chat it became and forgets it again, and clears a failure', async () => {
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
  it('sends a draft with text once after the pause, and never a blank one', async () => {
    const id = store().create();
    store().update(id, { folder: '/x' });
    await wait();
    expect(sent()).toEqual([]);
    store().update(id, { text: 'h' });
    store().update(id, { text: 'hi', model: 'm', hostId: 'h' });
    await wait();
    expect(sent()).toEqual([set(id, 'hi', { folder: '/x', model: 'm', hostId: 'h' })]);
  });

  it('carries the chat a draft continues', async () => {
    const id = start('go on');
    await wait();
    store().applyUpdated(body(id, 'go on', { continuedFrom: 'c0' }), Date.now() + 1);
    store().update(id, { text: 'go on!' });
    await wait();
    expect(sent().at(-1)).toEqual(set(id, 'go on!', { continuedFrom: 'c0' }));
  });

  it('removes a draft whose text was emptied, and one that is discarded, at once for a discard', async () => {
    const id = start();
    await wait();
    store().update(id, { text: '  ' });
    await wait();
    expect(sent().at(-1)).toEqual(remove(id));
    const other = start('x');
    wire.sent = [];
    store().remove(other);
    await wait(0);
    expect(sent()).toEqual([remove(other)]);
    store().remove(other);
    await wait(0);
    expect(sent()).toHaveLength(1);
  });

  it('keeps what it could not send while offline, as a change, and sends it when the link is back', async () => {
    usePresenceStore.setState({ connection: 'offline' });
    const id = start();
    await wait();
    expect(toasts.errors).toEqual([]);
    expect(sent()).toEqual([]);
    expect(outbox.list()).toHaveLength(1);
    usePresenceStore.setState({ connection: 'connected' });
    outbox.reconnected();
    await wait(0);
    expect(sent()).toEqual([set(id, 'hello', { folder: '/work' })]);
  });

  it('marks a refused first send as unsent text to keep, and sends it', async () => {
    const id = store().create();
    store().markFailed(id, 'kept', { sentence: 'no' });
    await wait();
    expect(sent()).toEqual([set(id, 'kept')]);
    const blank = store().create();
    store().markFailed(blank, ' ', { sentence: 'no' });
    await wait();
    expect(sent()).toHaveLength(1);
  });
});

describe('a draft that was sent', () => {
  it('stays gone while its removal is unconfirmed, and the removal is sent when the link is back', async () => {
    const id = start();
    await wait();
    usePresenceStore.setState({ connection: 'offline' });
    store().remove(id);
    await wait(0);
    wire.sent = [];
    store().applyList([{ ...body(id, 'hello', { folder: '/work' }), updatedAt: 1 }]);
    expect(store().get(id)).toBeUndefined();
    usePresenceStore.setState({ connection: 'connected' });
    outbox.reconnected();
    await wait(0);
    expect(sent()).toEqual([remove(id)]);
  });
});

describe('what the server tells us', () => {
  it('lists drafts, replaces them and drops them, keeping what only this device knows', async () => {
    store().applyList([{ ...body('a', 'one'), updatedAt: 1 }]);
    store().commitChat('a', 'chat-1');
    store().markFailed('a', 'one', { sentence: 'no' });
    wire.sent = [];
    await wait();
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

  it('drops a draft it no longer has, but keeps blank ones and writes still owed', async () => {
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

  it('does not let its own stale echo replace newer typing', async () => {
    const id = start('first');
    await wait();
    const echoAt = Date.now();
    await wait(10);
    store().update(id, { text: 'first, then more' });
    store().applyUpdated(body(id, 'first'), echoAt);
    store().applyRemoved(id, echoAt);
    expect(store().get(id)?.text).toBe('first, then more');
  });

  it('keeps an edit still owed when a reconnect lists an earlier one, whatever time the server took it', async () => {
    const id = start('typed since');
    store().setFocused(id, true);
    store().applyList([{ ...body(id, 'typed'), updatedAt: Date.now() + 10_000 }]);
    expect(store().setFocused(id, false)).toBeUndefined();
    expect(store().get(id)?.text).toBe('typed since');
  });

  it('holds updates for a draft being typed in and applies them on blur if newer', async () => {
    const id = start('mine');
    await wait();
    // The server has answered the write.
    for (const e of outbox.list())
      outbox.discard(e.kind === 'change' ? e.lane : e.chatId, e.localId);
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
  it('discarding a draft frees the files attached to it', async () => {
    const id = start();
    const target = { kind: 'new-chat-draft' as const, draftId: id };
    attachments.useComposerAttachmentStore
      .getState()
      .attach(id, target, [{ name: 'f.txt', mimeType: 'text/plain' }]);
    store().discard(id);
    expect(store().get(id)).toBeUndefined();
    expect(attachments.useComposerAttachmentStore.getState().byKey[id] ?? []).toEqual([]);
  });

  it('drops blank drafts but spares the one being sat on, one with a file, and one being dictated into', async () => {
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

describe('the server’s echo of this surface’s own write, on a slow link', () => {
  beforeEach(() => {
    changeFrames.takesChanges(true);
    usePresenceStore.getState().setIdentity('acct', 'me');
  });

  it('does not discard the edit still waiting, nor put the older text back', async () => {
    const id = store().create('/work');
    store().update(id, { text: 'one' });
    await wait();
    await wait(1000);
    store().update(id, { text: 'one two' });
    await wait();
    store().applyUpdated(body(id, 'one', { folder: '/work' }), Date.now() + 2000, 'me');
    expect(store().get(id)?.text).toBe('one two');
    expect(outbox.list()).toHaveLength(2);
  });

  it('does not let the echo of an earlier removal take back what was typed after it', async () => {
    const id = store().create('/work');
    store().update(id, { text: 'one' });
    await wait();
    store().update(id, { text: ' ' });
    await wait(0);
    store().update(id, { text: 'again' });
    await wait();
    store().applyRemoved(id, Date.now() + 2000, 'me');
    expect(store().get(id)?.text).toBe('again');
  });

  it('takes nothing from another surface while its own edit is owed: the server answers it', async () => {
    const id = store().create('/work');
    store().update(id, { text: 'one' });
    await wait();
    store().applyUpdated(body(id, 'theirs', { folder: '/work' }), Date.now() + 2000, 'other');
    expect(store().get(id)?.text).toBe('one');
  });

  it('takes what the server holds instead of a write of its own that lost, and says what it replaced', async () => {
    const id = store().create('/work');
    store().update(id, { text: 'mine, made earlier' });
    await wait();
    store().applyUpdated(
      body(id, 'theirs, made later', { folder: '/work' }),
      Date.now(),
      undefined,
      Date.now(),
    );
    expect(store().get(id)?.text).toBe('theirs, made later');
    expect(toasts.errors.at(-1)?.opts?.detail).toBe('mine, made earlier');
    // A removal that won is taken the same way.
    store().applyRemoved(id, Date.now(), undefined, Date.now());
    expect(store().get(id)).toBeUndefined();
  });
});

describe('words a newer edit replaced', () => {
  const said = () => toasts.errors.at(-1)?.opts;

  it('are put back under what has been typed since', async () => {
    const id = start('mine');
    await wait();
    store().applyUpdated({ id, folder: '/work', text: 'theirs' }, Date.now(), 'b', Date.now());
    expect(said()?.detail).toBe('mine');
    store().update(id, { text: 'theirs, and more' });
    said()?.action?.run();
    expect(store().get(id)?.text).toBe('theirs, and more\nmine');
  });

  it('are put back into the folder they were for when the draft was removed elsewhere', async () => {
    const id = start('mine');
    await wait();
    store().applyRemoved(id, Date.now(), 'b', Date.now());
    expect(store().get(id)).toBeUndefined();
    said()?.action?.run();
    expect(store().get(id)).toMatchObject({ folder: '/work', text: 'mine' });
    await wait();
    expect(sent().at(-1)).toEqual(set(id, 'mine', { folder: '/work' }));
  });

  it('from elsewhere, dropped unseen, are put back under what has been typed since', async () => {
    const id = start('mine');
    await wait();
    store().setFocused(id, true);
    store().applyUpdated({ id, folder: '/work', text: 'theirs' }, Date.now(), 'b');
    store().update(id, { text: 'mine too' });
    await wait();
    expect(said()?.detail).toBe('theirs');
    store().update(id, { text: 'mine three' });
    said()?.action?.run();
    expect(store().get(id)?.text).toBe('mine three\ntheirs');
  });
});

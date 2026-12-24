import { describe, expect, it } from 'vitest';
import {
  HOLD_MS,
  NOT_SENT_IN_AN_HOUR,
  Outbox,
  Refused,
  TryLater,
  notSentDetail,
  notSentReason,
  phaseOf,
  type ChangeEntry,
} from '../src/index.js';

const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

/** An outbox whose change requests are answered by the test, in order. */
function world() {
  const clock = { now: Date.now() };
  const answers: Array<'ok' | Error> = [];
  const sent: ChangeEntry[] = [];
  const box = new Outbox({
    storage: { set: () => undefined, delete: () => undefined, entries: () => [] },
    corrupt: () => undefined,
    promote: () => Promise.resolve({}),
    unwanted: () => undefined,
    upload: () => Promise.reject(new Refused('Host refused', 'upload_failed: nope')),
    send: () => undefined,
    sendChange: (entry) => {
      sent.push(entry);
      const next = answers.shift() ?? 'ok';
      return next === 'ok' ? Promise.resolve() : Promise.reject(next);
    },
    now: () => clock.now,
  });
  return { box, answers, sent, clock };
}

const pin = { name: 'chat.pin', lane: 'c1', body: { chatId: 'c1', pinned: true } };

describe('a change the server could not take yet', () => {
  it('is held, not failed, and sent again only when the link or its host next changes', async () => {
    const w = world();
    w.answers.push(new TryLater('daemon_unavailable'));
    const id = await w.box.submit(pin);
    await settle();
    expect(w.sent).toHaveLength(1);
    const held = w.box.get('c1', id)!;
    expect(held.failure).toBeUndefined();
    expect(phaseOf(held, w.clock.now)).toBe('sending');
    // Held because it cannot go now: counted while the link is up too.
    expect(w.box.stats(true).waiting).toBe(1);
    // Nothing is sent on a timer.
    await new Promise((r) => setTimeout(r, 20));
    expect(w.sent).toHaveLength(1);
    // Another lane's host returning does not wake it.
    w.box.hostReturned((lane) => lane === 'other');
    expect(w.sent).toHaveLength(1);
    w.box.hostReturned((lane) => lane === 'c1');
    await settle();
    expect(w.sent).toHaveLength(2);
    expect(w.box.list()).toEqual([]);
    expect(w.box.stats(true).waiting).toBe(0);
  });

  it('is woken by a plain reconnect', async () => {
    const w = world();
    w.answers.push(new TryLater());
    await w.box.submit(pin);
    await settle();
    w.box.reconnected();
    await settle();
    expect(w.sent).toHaveLength(2);
    expect(w.box.list()).toEqual([]);
  });

  it('keeps its hour running while held, and is not sent once the hour is gone', async () => {
    const w = world();
    w.answers.push(new TryLater());
    const id = await w.box.submit(pin);
    await settle();
    w.clock.now += HOLD_MS + 1;
    const entry = w.box.get('c1', id)!;
    expect(phaseOf(entry, w.clock.now)).toBe('notSent');
    w.box.reconnected();
    expect(w.sent).toHaveLength(1);
    expect(notSentReason(entry, w.clock.now)).toBe(NOT_SENT_IN_AN_HOUR);
  });

  it('is dropped cleanly when discarded while held', async () => {
    const w = world();
    w.answers.push(new TryLater());
    const id = await w.box.submit(pin);
    await settle();
    w.box.discard('c1', id);
    w.box.reconnected();
    expect(w.sent).toHaveLength(1);
  });

  it('holds the changes behind it in its lane', async () => {
    const w = world();
    w.answers.push(new TryLater());
    await w.box.submit(pin);
    await w.box.submit({ name: 'chat.rename', lane: 'c1', body: { chatId: 'c1', name: 'n' } });
    await settle();
    expect(w.sent.map((e) => e.name)).toEqual(['chat.pin']);
    w.box.reconnected();
    await settle();
    expect(w.sent.map((e) => e.name)).toEqual(['chat.pin', 'chat.pin', 'chat.rename']);
  });
});

describe('a change the server refused', () => {
  it('shows the sentence it was given and keeps the raw cause as its detail', async () => {
    const w = world();
    w.answers.push(new Refused('Folder not found', 'folder_not_found: /nope'));
    const id = await w.box.submit(pin);
    await settle();
    const entry = w.box.get('c1', id)!;
    expect(notSentReason(entry)).toBe('Folder not found');
    expect(notSentDetail(entry)).toBe('folder_not_found: /nope');
  });

  it('has no detail when none was given, and an upload refusal carries its detail too', async () => {
    const w = world();
    w.answers.push(new Refused('Host refused'));
    const id = await w.box.submit(pin);
    await settle();
    expect(notSentDetail(w.box.get('c1', id)!)).toBeNull();

    const failed: string[] = [];
    w.box.subscribe((c) => {
      if (c.type === 'failed') failed.push(notSentDetail(c.entry) ?? '');
    });
    await w.box.enqueue({
      chatId: 'c2',
      text: 'hi',
      disabledTools: [],
      files: [{ key: 'k', name: 'f', mimeType: 'text/plain', kind: 'file' }],
    });
    await settle();
    expect(failed).toEqual(['upload_failed: nope']);
  });

  it('an upload that fails with an ordinary error carries no detail', async () => {
    const w = world();
    const box = new Outbox({
      storage: { set: () => undefined, delete: () => undefined, entries: () => [] },
      corrupt: () => undefined,
      promote: () => Promise.resolve({}),
      unwanted: () => undefined,
      upload: () => Promise.reject(new Error('boom')),
      send: () => undefined,
      sendChange: () => Promise.resolve(),
    });
    await box.enqueue({
      chatId: 'c3',
      text: 'hi',
      disabledTools: [],
      files: [{ key: 'k', name: 'f', mimeType: 'text/plain', kind: 'file' }],
    });
    await settle();
    expect(w.sent).toHaveLength(0);
    expect(notSentDetail(box.turns()[0]!)).toBeNull();
  });
});

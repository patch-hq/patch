import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CHANGES_IN_FLIGHT,
  HOLD_MS,
  NOT_SENT_IN_AN_HOUR,
  Outbox,
  laneOf,
  notSentReason,
  phaseOf,
  statsOf,
  type ChangeEntry,
  type QueueEntry,
  type OutboxPorts,
} from '../src/index.js';

const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

interface Call {
  entry: ChangeEntry;
  signal: AbortSignal;
  resolve(): void;
  reject(reason: string): void;
}

/** An outbox over storage that survives being "killed", whose change requests the test answers. */
function world(clock: { now: number } = { now: Date.now() }) {
  const store = new Map<string, string>();
  const calls: Call[] = [];
  const make = (overrides: Partial<OutboxPorts> = {}): Outbox =>
    new Outbox({
      storage: {
        set: (k, v) => void store.set(k, v),
        delete: (k) => void store.delete(k),
        entries: (prefix) => [...store].filter(([k]) => k.startsWith(prefix)),
      },
      corrupt: () => undefined,
      promote: () => Promise.resolve({}),
      upload: () => Promise.reject(new Error('no files here')),
      send: () => undefined,
      sendChange: (entry, signal) =>
        new Promise<void>((resolve, reject) => {
          calls.push({ entry, signal, resolve, reject: (m) => reject(new Error(m)) });
          signal.addEventListener('abort', () => reject(new Error('aborted')));
        }),
      now: () => clock.now,
      ...overrides,
    });
  return { make, store, calls, clock };
}

const pin = (chatId: string, pinned: boolean) => ({
  name: 'chat.pin',
  lane: chatId,
  body: { chatId, pinned },
});

afterEach(() => vi.useRealTimers());

describe('changes', () => {
  it('is stored before submit returns, sent, and removed when the server takes it', async () => {
    const w = world();
    const box = w.make();
    const id = await box.submit(pin('c1', true));
    expect(w.store.has(`outbox/c1/${id}`)).toBe(true);
    expect(w.calls).toHaveLength(1);
    w.calls[0]!.resolve();
    await settle();
    expect(w.store.size).toBe(0);
    expect(box.list()).toEqual([]);
  });

  it('survives the app being killed while it was held, and is sent again from storage', async () => {
    const w = world();
    await w.make().submit(pin('c1', true));
    const reborn = w.make();
    await reborn.resume();
    expect(w.calls).toHaveLength(2);
    expect(w.calls[1]!.entry.body).toEqual({ chatId: 'c1', pinned: true });
  });

  it('sends a lane in order and lanes in parallel', async () => {
    const w = world();
    const box = w.make();
    await box.submit({ name: 'chat.rename', lane: 'c1', body: { name: 'a' } });
    await box.submit({ name: 'chat.snooze', lane: 'c1', body: { until: 5 } });
    await box.submit(pin('c2', true));
    expect(w.calls.map((c) => c.entry.name)).toEqual(['chat.rename', 'chat.pin']);
    w.calls[0]!.resolve();
    await settle();
    expect(w.calls.map((c) => c.entry.name)).toEqual(['chat.rename', 'chat.pin', 'chat.snooze']);
  });

  it('a change that replaces another waiting one leaves only the last value', async () => {
    const w = world();
    const box = w.make();
    await box.submit({ name: 'chat.rename', lane: 'c1', body: { name: 'first' } });
    await box.submit({ ...pin('c1', true), replaces: true });
    await box.submit({ ...pin('c1', false), replaces: true });
    await box.submit({ ...pin('c1', true), replaces: true });
    expect(box.list().map((e) => (e as ChangeEntry).body)).toEqual([
      { name: 'first' },
      { chatId: 'c1', pinned: true },
    ]);
  });

  it('a refusal is not sent, with the server reason, until the user sends it again', async () => {
    const w = world();
    const box = w.make();
    const id = await box.submit(pin('c1', true));
    w.calls[0]!.reject('chat is gone');
    await settle();
    const entry = box.get('c1', id)!;
    expect(phaseOf(entry)).toBe('notSent');
    expect(notSentReason(entry)).toBe('chat is gone');
    box.retry('c1', id);
    expect(w.calls).toHaveLength(2);
  });

  it('never sends a change past its hour, and says why', async () => {
    const w = world();
    const box = w.make();
    const first = await box.submit(pin('c1', true));
    const second = await box.submit({ name: 'chat.rename', lane: 'c1', body: { name: 'x' } });
    w.clock.now += HOLD_MS + 1;
    expect(phaseOf(box.get('c1', second)!, w.clock.now)).toBe('notSent');
    w.calls[0]!.reject('boom');
    await settle();
    expect(w.calls).toHaveLength(1);
    expect(notSentReason(box.get('c1', second)!, w.clock.now)).toBe(NOT_SENT_IN_AN_HOUR);
    expect(box.get('c1', first)!.failure?.message).toBe('boom');
  });

  it('ends the hold of a request still unanswered when its hour is up', async () => {
    vi.useFakeTimers();
    const w = world({ now: Date.now() });
    const box = w.make({ now: () => Date.now() });
    const id = await box.submit(pin('c1', true));
    await vi.advanceTimersByTimeAsync(HOLD_MS + 1);
    expect(w.calls[0]!.signal.aborted).toBe(true);
    expect(box.get('c1', id)!.failure?.message).toBe(NOT_SENT_IN_AN_HOUR);
  });

  it('never ends the hold of a background change, however long it waits', async () => {
    vi.useFakeTimers();
    const w = world({ now: Date.now() });
    const box = w.make({ now: () => Date.now() });
    const id = await box.submit({
      name: 'draft.sync',
      lane: 'draft/c1',
      body: {},
      background: true,
    });
    await vi.advanceTimersByTimeAsync(HOLD_MS * 2);
    expect(w.calls[0]!.signal.aborted).toBe(false);
    expect(phaseOf(box.get('draft/c1', id)!, Date.now())).toBe('sending');
    w.calls[0]!.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(box.get('draft/c1', id)).toBeUndefined();
  });

  it('says when what was stored has been reloaded, to those waiting and those who ask after', async () => {
    const w = world();
    const box = w.make();
    expect(box.isResumed()).toBe(false);
    let woke = false;
    void box.resumed().then(() => (woke = true));
    await settle();
    expect(woke).toBe(false);
    await box.resume();
    await settle();
    expect(woke).toBe(true);
    expect(box.isResumed()).toBe(true);
    await expect(box.resumed()).resolves.toBeUndefined();
  });

  it('reads one lane without the rest', async () => {
    const box = world().make();
    await box.submit(pin('c1', true));
    await box.submit(pin('c2', true));
    expect(box.inLane('c1').map((e) => laneOf(e))).toEqual(['c1']);
    expect(box.inLane('none')).toEqual([]);
  });

  it('sending again starts a new hour', async () => {
    const w = world();
    const box = w.make();
    const id = await box.submit(pin('c1', true));
    w.calls[0]!.reject('no');
    await settle();
    w.clock.now += HOLD_MS * 2;
    box.retry('c1', id);
    expect(phaseOf(box.get('c1', id)!, w.clock.now)).toBe('sending');
  });

  it('a change that is not sent holds its lane until it is sent again, then the rest go in order', async () => {
    const w = world();
    const box = w.make();
    const first = await box.submit(pin('c1', true));
    await box.submit({ name: 'chat.rename', lane: 'c1', body: { name: 'x' } });
    w.calls[0]!.reject('no');
    await settle();
    expect(w.calls).toHaveLength(1);
    box.retry('c1', first);
    expect(w.calls).toHaveLength(2);
    w.calls[1]!.resolve();
    await settle();
    expect(w.calls.map((c) => c.entry.name)).toEqual(['chat.pin', 'chat.pin', 'chat.rename']);
  });

  it('a held lane does not hold another lane', async () => {
    const w = world();
    const box = w.make();
    await box.submit(pin('c1', true));
    w.calls[0]!.reject('no');
    await settle();
    await box.submit(pin('c2', true));
    expect(w.calls).toHaveLength(2);
  });

  it('discarding a change that is not sent lets the lane go on', async () => {
    const w = world();
    const box = w.make();
    const first = await box.submit(pin('c1', true));
    await box.submit({ name: 'chat.rename', lane: 'c1', body: { name: 'x' } });
    w.calls[0]!.reject('no');
    await settle();
    box.discard('c1', first);
    expect(w.calls.map((c) => c.entry.name)).toEqual(['chat.pin', 'chat.rename']);
  });

  it('uploads the first turn of a new chat once the chat exists', async () => {
    const uploads: string[] = [];
    const w = world();
    const box = w.make({
      upload: (_e, f) => {
        uploads.push(f.key);
        return Promise.resolve({ id: f.key, name: f.key, mimeType: 'image/png', kind: 'image' });
      },
    });
    await box.submit({ name: 'chat.spawn', lane: 'n1', localId: 'n1', body: { chatId: 'n1' } });
    const files = [{ key: 'a', name: 'a', mimeType: 'image/png', kind: 'image' as const }];
    const id = await box.enqueue({ chatId: 'n1', text: 'hello', files, disabledTools: [] });
    await settle();
    expect(uploads).toEqual([]);
    w.calls[0]!.resolve();
    await settle();
    expect(uploads).toEqual(['a']);
    expect(box.get('n1', id)!.failure).toBeUndefined();
  });

  it('discarding a new chat that was refused discards everything behind it', async () => {
    const w = world();
    const box = w.make();
    const removed: boolean[] = [];
    box.subscribe((c) => c.type === 'remove' && removed.push(c.delivered));
    await box.submit({ name: 'chat.spawn', lane: 'n1', localId: 'n1', body: { chatId: 'n1' } });
    await box.submit({ name: 'chat.rename', lane: 'n1', body: { name: 'x' } });
    await box.enqueue({ chatId: 'n1', text: 'hello', files: [], disabledTools: [] });
    w.calls[0]!.reject('no folder');
    await settle();
    box.discard('n1', 'n1');
    expect(box.list()).toEqual([]);
    expect(removed).toEqual([false, false, false]);
    expect(w.calls).toHaveLength(1);
  });

  it('does not count a background change among what the person did, held or not sent', async () => {
    const w = world();
    const box = w.make();
    await box.submit({ name: 'draft.sync', lane: 'draft/c1', body: {}, background: true });
    expect(box.stats(false)).toEqual({ waiting: 0, notSent: 0, nextExpiry: null });
    w.calls[0]!.reject('no');
    await settle();
    expect(box.stats(false)).toEqual({ waiting: 0, notSent: 0, nextExpiry: null });
    expect(box.list()).toHaveLength(1);
  });

  it('reports what waits, what is not sent and when the next hour ends', async () => {
    const w = world();
    const box = w.make();
    await box.submit(pin('c1', true));
    await box.submit(pin('c2', true));
    const behind = await box.submit({ name: 'chat.rename', lane: 'c1', body: { name: 'x' } });
    w.calls[1]!.reject('no');
    await settle();
    const expiry = Math.floor(box.get('c1', behind)!.at / 1000) + HOLD_MS;
    // With the link down everything unsent is held; with it up, only what was parked.
    expect(box.stats(false)).toEqual({ waiting: 2, notSent: 1, nextExpiry: expiry });
    expect(box.stats(true)).toEqual({ waiting: 0, notSent: 1, nextExpiry: expiry });
  });

  it('keeps at most a few requests open however many lanes are waiting, and finishes them all', async () => {
    const w = world();
    const box = w.make();
    const lanes = 5_000;
    for (let i = 0; i < lanes; i++) await box.submit(pin(`c${i}`, true));
    expect(w.calls).toHaveLength(CHANGES_IN_FLIGHT);
    let done = 0;
    while (done < lanes) {
      const open = w.calls.slice(done);
      for (const c of open) c.resolve();
      done += open.length;
      await settle();
    }
    expect(box.list()).toEqual([]);
    expect(w.store.size).toBe(0);
  });
});

describe('a change that leaves the outbox is never sent', () => {
  const fill = async (box: Outbox): Promise<void> => {
    for (let i = 0; i < CHANGES_IN_FLIGHT + 2; i++) await box.submit(pin(`c${i}`, true));
  };

  it('one discarded while it waits for a slot stays unsent when a slot frees', async () => {
    const w = world();
    const box = w.make();
    await fill(box);
    expect(w.calls).toHaveLength(CHANGES_IN_FLIGHT);
    const waiting = box.list().filter((e) => !w.calls.some((c) => c.entry === e));
    box.discard(laneOf(waiting[0]!), waiting[0]!.localId);
    w.calls[0]!.resolve();
    await settle();
    const sent = w.calls.map((c) => c.entry.localId);
    expect(sent).not.toContain(waiting[0]!.localId);
    expect(sent).toContain(waiting[1]!.localId);
  });

  it('everything waiting for a slot when the account is left is never sent', async () => {
    const w = world();
    const box = w.make();
    await fill(box);
    for (const e of box.list()) box.discard(laneOf(e), e.localId);
    for (const c of [...w.calls]) c.resolve();
    await settle();
    expect(w.calls).toHaveLength(CHANGES_IN_FLIGHT);
  });

  it('only the later change in the lane is sent when an earlier one waiting was discarded', async () => {
    const w = world();
    const box = w.make();
    await fill(box);
    const waitingId = box.list().find((e) => !w.calls.some((c) => c.entry === e))!;
    const lane = laneOf(waitingId);
    box.discard(lane, waitingId.localId);
    await box.submit({ name: 'chat.rename', lane, body: { chatId: lane, name: 'x' } });
    for (const c of [...w.calls]) c.resolve();
    await settle();
    const inLane = w.calls.filter((c) => laneOf(c.entry) === lane);
    expect(inLane.map((c) => c.entry.name)).toEqual(['chat.rename']);
  });
});

describe('a failed storage write belongs to its own entry', () => {
  it('does not fail the next unrelated submit, and says so in the log', async () => {
    const w = world();
    let failDelete = true;
    const logged: unknown[] = [];
    const box = w.make({
      storage: {
        set: (k: string, v: string) => void w.store.set(k, v),
        delete: (k: string) => {
          if (failDelete) {
            failDelete = false;
            throw new Error('disk gone');
          }
          w.store.delete(k);
        },
        entries: (prefix: string) => [...w.store].filter(([k]) => k.startsWith(prefix)),
      },
      writeFailed: (e: Error) => void logged.push(e),
    });
    await box.submit(pin('a', true));
    w.calls[0]!.resolve();
    await settle();
    await expect(box.submit(pin('b', true))).resolves.toBeTypeOf('string');
    expect(logged).toHaveLength(1);
  });
});

describe('what is waiting is counted by what the person did', () => {
  const at = Date.now() * 1000;
  const change = (name: string, lane: string, n: number): ChangeEntry => ({
    kind: 'change',
    name,
    lane,
    body: {},
    localId: `${name}-${n}`,
    at: at + n,
  });
  const turnIn = (chatId: string, n: number): QueueEntry => ({
    kind: 'turn',
    chatId,
    text: 't',
    files: [],
    disabledTools: [],
    localId: `t-${n}`,
    at: at + n,
    promoted: true,
  });

  it('counts a new chat and its first turn once', () => {
    const stats = statsOf([change('chat.spawn', 'n1', 1), turnIn('n1', 2)], Date.now(), () => true);
    expect(stats.waiting).toBe(1);
  });

  it('counts a turn for a chat that already exists, and other changes, on their own', () => {
    const stats = statsOf(
      [
        change('chat.spawn', 'n1', 1),
        turnIn('n1', 2),
        turnIn('c2', 3),
        change('chat.pin', 'c2', 4),
      ],
      Date.now(),
      () => true,
    );
    expect(stats.waiting).toBe(3);
  });
});

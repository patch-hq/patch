import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { LiveFire } from '../src/jobs/fire.js';
import { FireStore, Group } from '../src/jobs/fire-store.js';

const logger = { warn: vi.fn(), error: vi.fn() };
const dirOf = (): string => join(mkdtempSync(join(tmpdir(), 'fire-store-')), 'fires');

let n = 0;
function fire(over: Partial<LiveFire> = {}): LiveFire {
  const id = over.id ?? `f${++n}`;
  return {
    id,
    jobId: 'j1',
    trigger: 'cron',
    createdAt: 1000 + n,
    state: 'queued',
    payloadDigest: 'd',
    slot: false,
    delivery: {
      kind: 'chat',
      actionType: 'spawn',
      hostId: 'h1',
      chatId: `c-${id}`,
      localId: `l-${id}`,
      ...((over.delivery ?? {}) as object),
    } as LiveFire['delivery'],
    ...over,
  } as LiveFire;
}

describe('FireStore', () => {
  it('queues per scope in due order and reports counts without reading any file', () => {
    const store = new FireStore(dirOf(), logger);
    store.add(fire({ id: 'a', createdAt: 5, limit: 1 }));
    store.add(fire({ id: 'b', createdAt: 3, limit: 1 }));
    store.add(fire({ id: 'c', createdAt: 9, scope: 'j1#x', limit: 1 }));
    expect(store.queued.take('j1', 5).map(([id]) => id)).toEqual(['b', 'a']);
    expect(store.job('j1').queued).toBe(3);
    expect(store.queued.keys().sort()).toEqual(['j1', 'j1#x']);
    expect(store.scope('j1')).toEqual({ limit: 1, queued: 2, slots: 0 });
  });

  it('moves a fire only along an allowed transition', () => {
    const store = new FireStore(dirOf(), logger);
    store.add(fire({ id: 'a' }));
    const sent = store.update(store.get('a') as LiveFire, { state: 'sent', slot: true });
    expect(store.scope('j1').slots).toBe(1);
    expect(() => store.update(sent, { state: 'queued' })).toThrow(/cannot go from sent to queued/);
    const running = store.update(sent, { state: 'running' });
    expect(store.job('j1').slots).toBe(1);
    expect(store.findSent({ chatId: 'c-a' })).toBeUndefined();
    expect(store.slots.take('c-a').map(([id]) => id)).toEqual(['a']);
    store.remove(running);
    expect(store.job('j1').slots).toBe(0);
  });

  it('keeps no per-scope, per-job or per-chat state once its fires are gone', () => {
    const store = new FireStore(dirOf(), logger);
    const fires = [
      fire({ id: 'a', scope: 'j1#a', limit: 2 }),
      fire({ id: 'b', state: 'waiting_host', limit: 2 }),
      fire({ id: 'c', state: 'sent', slot: true }),
    ];
    for (const f of fires) store.add(f);
    for (const f of fires) store.remove(store.get(f.id) as LiveFire);
    const groups = store as unknown as Record<string, { keys?: () => unknown[]; size?: number }>;
    for (const key of Object.keys(groups)) {
      const g = groups[key];
      if (g instanceof Group) expect(g.keys(), key).toEqual([]);
    }
    const held = store as unknown as { limits: Map<string, unknown>; placed: Map<string, unknown> };
    expect(held.limits.size).toBe(0);
    expect(held.placed.size).toBe(0);
    expect(store.queued.keys()).toEqual([]);
    expect(store.unacked.size('h1')).toBe(0);
  });

  it('counts a host’s unanswered sends, leaving scripts out', () => {
    const store = new FireStore(dirOf(), logger);
    store.add(fire({ id: 'a', state: 'sent' }));
    store.add(
      fire({
        id: 'b',
        state: 'sent',
        delivery: { kind: 'exec', hostId: 'h1', timeoutMs: 1 } as LiveFire['delivery'],
      }),
    );
    expect(store.unacked.size('h1')).toBe(1);
    store.remove(store.get('a') as LiveFire);
    expect(store.unacked.size('h1')).toBe(0);
  });

  it('rebuilds its indexes from one read of the directory, and turns what a restart cannot keep into what it can', () => {
    const path = dirOf();
    const first = new FireStore(path, logger);
    first.add(fire({ id: 'q', limit: 1, createdAt: 2 }));
    first.add(fire({ id: 'w', state: 'waiting_host', createdAt: 1 }));
    first.add(fire({ id: 'slot', state: 'sent', slot: true, limit: 1 }));
    first.add(fire({ id: 'loose', state: 'sent' }));
    first.add(
      fire({
        id: 'script',
        state: 'sent',
        delivery: { kind: 'exec', hostId: 'h1', timeoutMs: 1 } as LiveFire['delivery'],
      }),
    );
    first.add({
      id: 'held',
      jobId: 'j2',
      trigger: 'cron',
      createdAt: 7,
      state: 'held',
      payload: 1,
    });

    const second = new FireStore(path, logger);
    expect(second.get('slot')?.state).toBe('running');
    expect(second.get('script')?.state).toBe('unanswered');
    // Out of every index, and kept on disk until whoever speaks for it has written what became of it.
    expect(second.waiting.keys()).toEqual(['h1']);
    const told: string[] = [];
    second.settleUnconfirmed((f) => told.push(f.id));
    expect(told).toEqual(['loose']);
    expect(second.get('loose')).toBeUndefined();
    expect(second.queued.take('j1', 5).map(([id]) => id)).toEqual(['q']);
    expect(second.waiting.take('h1', 5).map(([id]) => id)).toEqual(['w']);
    expect(second.held.take('j2').map(([id]) => id)).toEqual(['held']);
    expect(second.takeRestoredOn('h1')).toEqual(['slot']);
    expect(second.takeRestoredOn('h1')).toEqual([]);
    expect(
      second
        .takeRestored()
        .map((f) => f.id)
        .sort(),
    ).toEqual(['script', 'slot']);
    expect(second.scope('j1').limit).toBe(1);
  });

  it('skips a record it cannot read and anything that is not a fire file', () => {
    const path = dirOf();
    const first = new FireStore(path, logger);
    first.add(fire({ id: 'ok' }));
    writeFileSync(join(path, 'bad.json'), '', 'utf8');
    writeFileSync(join(path, '.DS_Store'), 'x', 'utf8');
    const second = new FireStore(path, logger);
    expect(second.queued.take('j1', 5).map(([id]) => id)).toEqual(['ok']);
    expect(readdirSync(path)).toContain('.DS_Store');
  });

  it('puts a fire that returns out of order back in due order', () => {
    const store = new FireStore(dirOf(), logger);
    store.add(fire({ id: 'a', createdAt: 10 }));
    store.add(fire({ id: 'b', state: 'waiting_host', createdAt: 5 }));
    store.update(store.get('b') as LiveFire, { state: 'queued' });
    expect(store.queued.take('j1', 5).map(([id]) => id)).toEqual(['b', 'a']);
  });

  it('finds a sent fire by the chat it spawns or the input it carries', () => {
    const store = new FireStore(dirOf(), logger);
    const d = (id: string, sentAs: 'spawn' | 'input'): LiveFire['delivery'] =>
      ({
        kind: 'chat',
        actionType: 'spawn',
        hostId: 'h1',
        chatId: `c-${id}`,
        localId: `l-${id}`,
        sentAs,
      }) as LiveFire['delivery'];
    store.add(fire({ id: 's', state: 'sent', delivery: d('s', 'spawn') }));
    store.add(fire({ id: 'i', state: 'sent', delivery: d('i', 'input') }));
    expect(store.findSent({ chatId: 'c-s' })).toBe('s');
    expect(store.findSent({ localId: 'l-i' })).toBe('i');
    expect(store.findSent({ chatId: 'c-i' })).toBeUndefined();
    store.remove(store.get('s') as LiveFire);
    expect(store.findSent({ chatId: 'c-s' })).toBeUndefined();
  });
});

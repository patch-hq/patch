import { describe, expect, it } from 'vitest';
import type { QueueEntry } from '@patch/outbox';
import { foldChats } from '../src/changes/fold.js';
import { newRow } from '../src/chat/rows.js';

const BASE = Date.now();
const change = (name: string, lane: string, body: unknown, at: number): QueueEntry => ({
  kind: 'change',
  name,
  lane,
  body,
  localId: `${name}-${at}`,
  at: (BASE + at) * 1000,
});

describe('foldChats', () => {
  const rows = [newRow('a', 'h1', '/f'), newRow('b', 'h1', '/f')];

  it('returns the rows untouched when nothing waits', () => {
    expect(foldChats(rows, [])).toBe(rows);
  });

  it("applies a lane's changes in the order they were made", () => {
    const out = foldChats(rows, [
      change('chat.rename', 'a', { chatId: 'a', name: 'second' }, 20),
      change('chat.rename', 'a', { chatId: 'a', name: 'first' }, 10),
      change('chat.pin', 'a', { chatId: 'a', pinned: true }, 30),
    ]);
    expect(out[0]).toMatchObject({ name: 'second', pinned: true, pinnedAt: BASE + 30 });
    expect(out[1]).toBe(rows[1]);
  });

  it('adds a row for a new chat the server does not have, and not once it does', () => {
    const spawn = change(
      'chat.spawn',
      'new1',
      { chatId: 'new1', hostId: 'h', folder: '/f', name: 'Fresh' },
      5,
    );
    expect(foldChats(rows, [spawn]).map((r) => r.chatId)).toEqual(['a', 'b', 'new1']);
    const known = [...rows, newRow('new1', 'h1', '/f')];
    expect(foldChats(known, [spawn]).map((r) => r.chatId)).toEqual(['a', 'b', 'new1']);
  });

  it('does not apply a change that is not sent: the row comes back to carry its line', () => {
    const refused = {
      ...change('chat.archive', 'a', { chatId: 'a', archived: true }, 10),
      failure: { stage: 'send' as const, message: 'no' },
    };
    const out = foldChats(rows, [
      refused,
      change('chat.pin', 'b', { chatId: 'b', pinned: true }, 11),
    ]);
    expect(out[0]).toBe(rows[0]);
    expect(out[1]).toMatchObject({ pinned: true });
  });

  it('does not apply a change whose hour has run out', () => {
    const old = { ...change('chat.delete', 'a', { chatId: 'a', deleted: true }, 10), at: 1000 };
    expect(foldChats(rows, [old])[0]).toBe(rows[0]);
  });

  it('keeps a new chat whose creation is not sent: there is no server copy to fall back to', () => {
    const spawn = {
      ...change('chat.spawn', 'new1', { chatId: 'new1', hostId: 'h', folder: '/f' }, 5),
      failure: { stage: 'send' as const, message: 'no' },
    };
    expect(foldChats(rows, [spawn]).map((r) => r.chatId)).toEqual(['a', 'b', 'new1']);
  });

  it('costs the rows plus the changes: a thousand chats with a thousand changes', () => {
    const many = Array.from({ length: 1000 }, (_, i) => newRow(`c${i}`, 'h1', '/f'));
    const held = many.map((r, i) =>
      change('chat.pin', r.chatId, { chatId: r.chatId, pinned: true }, i),
    );
    const started = performance.now();
    const out = foldChats(many, held);
    expect(out.every((r) => r.pinned)).toBe(true);
    expect(performance.now() - started).toBeLessThan(200);
  });
});

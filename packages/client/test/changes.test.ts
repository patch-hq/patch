import { describe, expect, it } from 'vitest';
import type { QueueEntry } from '@patch/outbox';
import { foldChats } from '../src/changes/fold.js';
import { newRow } from '../src/chat/rows.js';

const change = (name: string, lane: string, body: unknown, at: number): QueueEntry => ({
  kind: 'change',
  name,
  lane,
  body,
  localId: `${name}-${at}`,
  at: at * 1000,
  attempts: 0,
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
    expect(out[0]).toMatchObject({ name: 'second', pinned: true, pinnedAt: 30 });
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

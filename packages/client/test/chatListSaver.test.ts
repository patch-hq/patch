import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatRow } from '../src/index.js';
import { createChatListSaver } from '../src/index.js';

const rows = (id: string): ChatRow[] => [
  { chatId: id, status: 'active', lastUpdated: 1 } as ChatRow,
];

describe('chat list saver', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('writes once for a burst of changes, with the rows as they are when it writes', () => {
    const write = vi.fn();
    const saver = createChatListSaver(write);
    saver.schedule(() => rows('a'));
    vi.advanceTimersByTime(900);
    saver.schedule(() => rows('b'));
    vi.advanceTimersByTime(100);
    expect(write).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledWith(rows('b'));
  });

  it('flush writes at once and leaves nothing to write later', () => {
    const write = vi.fn();
    const saver = createChatListSaver(write);
    saver.schedule(() => rows('a'));
    saver.flush();
    vi.advanceTimersByTime(5_000);
    expect(write).toHaveBeenCalledTimes(1);
  });

  it('writes nothing when nothing was scheduled', () => {
    const write = vi.fn();
    createChatListSaver(write).flush();
    expect(write).not.toHaveBeenCalled();
  });

  it('writes the active rows, newest first, no more than 300', () => {
    const write = vi.fn();
    const saver = createChatListSaver(write);
    const row = (chatId: string, status: string, lastUpdated: number): ChatRow =>
      ({ chatId, status, lastUpdated }) as ChatRow;
    saver.schedule(() => [
      ...Array.from({ length: 305 }, (_, i) => row(`c${i}`, 'active', i + 10)),
      row('old', 'active', 1),
      row('arch', 'archived', 999),
      row('del', 'deleted', 999),
    ]);
    saver.flush();
    const written = write.mock.calls[0]![0] as ChatRow[];
    expect(written).toHaveLength(300);
    expect(written[0]!.chatId).toBe('c304');
    expect(written.map((r) => r.chatId)).not.toContain('old');
    expect(written.map((r) => r.status)).not.toContain('archived');
  });
});

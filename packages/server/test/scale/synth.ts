// A synthetic account of any size, written the way the server writes: batches through the record and roster.

import type { Store } from '../../src/store.js';
import { message, row } from '../helpers/rows.js';

export interface Shape {
  chats: number;
  perChat: number;
}

const BATCH = 2000;
export const chatId = (n: number): string => `chat-${n.toString(36)}`;

export async function fill(store: Store, shape: Shape): Promise<void> {
  for (let c = 0; c < shape.chats; c++) {
    await store.roster.upsert(row(chatId(c), { lastUpdated: 1000 + c }));
    for (let from = 0; from < shape.perChat; from += BATCH) {
      const count = Math.min(BATCH, shape.perChat - from);
      await store.records.append(
        Array.from({ length: count }, (_, i) =>
          message(chatId(c), from + i, `note ${from + i} about ${word(c, from + i)}`),
        ),
      );
    }
  }
}

const WORDS = ['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot', 'golf', 'hotel'];
const word = (c: number, i: number): string => WORDS[(c + i) % WORDS.length]!;

/** The p99 of `runs` calls, after a warm-up; milliseconds. */
export async function p99(runs: number, op: (i: number) => Promise<unknown>): Promise<number> {
  for (let i = 0; i < 20; i++) await op(i);
  const times: number[] = [];
  for (let i = 0; i < runs; i++) {
    const start = performance.now();
    await op(i);
    times.push(performance.now() - start);
  }
  times.sort((a, b) => a - b);
  return times[Math.min(times.length - 1, Math.ceil(runs * 0.99) - 1)]!;
}

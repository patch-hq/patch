// The server's reads stay bounded as the account grows: the same calls at 1x, 10x, 100x (and 1000x with
// SCALE=1000) of a small account, and the process does not grow while it serves them.

import { describe, expect, it } from 'vitest';
import { releaseStore, testStore } from '../helpers/store.js';
import { chatId, fill, p99 } from './synth.js';

const TIERS = process.env['SCALE'] === '1000' ? [1, 10, 100, 1000] : [1, 10, 100];
const BASE = { chats: 10, perChat: 20 };
const RUNS = 300;
/** A read that scanned the account would take seconds at the top tier; the slack is for a loaded machine. */
const SLACK_MS = 100;
const MB = 1024 * 1024;

/** One chat that grows with the account, so a history page and a search are tried on a long record too. */
const calls = (store: Awaited<ReturnType<typeof testStore>>, chats: number) => ({
  page: (i: number) => store.records.page(chatId(i % chats), { limit: 50 }),
  older: (i: number) => store.records.page(chatId(i % chats), { before: 10, limit: 10 }),
  peek: (i: number) =>
    store.records.latest(chatId(i % chats), { types: ['chat.message'], limit: 5 }),
  roster: () => store.roster.list({ section: 'active' }, { limit: 50 }),
  chat: (i: number) => store.roster.get(chatId(i % chats)),
  search: () => store.search.search('alpha', { limit: 50 }),
});

describe('scale', () => {
  it('keeps p99 bounded from 1x to the top tier, and the process flat while serving', async () => {
    const p99s: Array<Record<string, number>> = [];
    for (const tier of TIERS) {
      const store = await testStore();
      const shape = { chats: BASE.chats * tier, perChat: BASE.perChat };
      await fill(store, shape);
      const ops = calls(store, shape.chats);
      const at: Record<string, number> = {};
      for (const [name, op] of Object.entries(ops)) at[name] = await p99(RUNS, op);
      p99s.push(at);

      if (tier === TIERS.at(-1)) {
        const rss: number[] = [];
        for (let window = 0; window < 10; window++) {
          for (let i = 0; i < 500; i++) for (const op of Object.values(ops)) await op(i);
          rss.push(process.memoryUsage().rss / MB);
        }
        expect(rss.at(-1)! - rss[2]!, `rss by window ${rss.map(Math.round)}`).toBeLessThan(50);
      }
      await releaseStore(store);
    }
    for (const name of Object.keys(p99s[0]!)) {
      const series = p99s.map((p) => Math.round(p[name]! * 10) / 10);
      expect(series.at(-1)!, `${name} p99 by tier ${series}`).toBeLessThan(
        series[0]! * 4 + SLACK_MS,
      );
    }
  }, 1_800_000);
});

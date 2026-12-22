// The judge's record tools: what they return, and the allowance one check has.

import { describe, expect, it } from 'vitest';
import { JUDGE_LIMITS } from '../src/chat/judgeLimits.js';
import { goalHarness, verdict } from './support/goalHarness.js';

async function chatWith(messages: string[]) {
  const h = goalHarness(() => verdict('complete'));
  const chatId = await h.daemon.spawner.spawn({ folder: h.folder });
  for (const [n, message] of messages.entries()) {
    await h.daemon.intake.sendInput({ chatId, message, localId: `L${n}` });
  }
  return { ...h, chatId, reads: h.daemon.goals.reads };
}

describe('the record tools', () => {
  it('searches the working chat’s record, newest first, with excerpts', async () => {
    const { reads, chatId } = await chatWith([
      'the changelog is done',
      'unrelated',
      'changelog again',
    ]);
    reads.begin('j');
    const found = reads.search('j', chatId, 'CHANGELOG') as { matches: Array<{ text: string }> };
    expect(found.matches.map((m) => m.text)).toEqual([
      expect.stringContaining('changelog again'),
      expect.stringContaining('the changelog is done'),
    ]);
  });

  it('reads a page from a sequence number and says where the next starts', async () => {
    const { reads, chatId } = await chatWith(['one', 'two', 'three']);
    reads.begin('j');
    const page = reads.read('j', chatId, 0, 2) as {
      entries: Array<{ seq: number }>;
      nextFromSeq: number;
    };
    expect(page.entries).toHaveLength(2);
    expect(page.nextFromSeq).toBe(page.entries[1]!.seq + 1);
  });

  it('reports what is running or waiting from the host’s own facts', async () => {
    const { reads, chatId } = await chatWith(['go']);
    expect(reads.status(chatId)).toMatchObject({
      agents: [],
      watches: [],
      wake: null,
      waitingOnUser: [],
    });
  });
});

describe('a check’s allowance', () => {
  it('answers normally up to the call limit, then tells the judge to rule on what it has', async () => {
    const { reads, chatId } = await chatWith(['hello']);
    reads.begin('j');
    for (let i = 0; i < JUDGE_LIMITS.readCalls; i++) {
      expect(reads.search('j', chatId, 'hello')).toHaveProperty('matches');
    }
    expect(reads.search('j', chatId, 'hello')).toHaveProperty('note');
  });

  it('is counted per check: a new check starts fresh', async () => {
    const { reads, chatId } = await chatWith(['hello']);
    reads.begin('j');
    for (let i = 0; i <= JUDGE_LIMITS.readCalls; i++) reads.search('j', chatId, 'hello');
    reads.begin('j');
    expect(reads.search('j', chatId, 'hello')).toHaveProperty('matches');
  });

  it('refuses to read for a judge with no check running', async () => {
    const { reads, chatId } = await chatWith(['hello']);
    expect(() => reads.search('nobody', chatId, 'hello')).toThrow();
  });
});

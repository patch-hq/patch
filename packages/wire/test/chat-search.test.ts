// Chat search wire shapes (spec/03 § Chat search).

import { describe, expect, it } from 'vitest';
import {
  ChatSearchResponse,
  compareChatSearchHits,
  parseSearchQuery,
  makeSnippet,
  type ChatSearchHit,
} from '../src/index.js';

function hit(over: Partial<ChatSearchHit> = {}): ChatSearchHit {
  return {
    chatId: 'c1',
    hostId: 'd1',
    name: 'Fix the boiler',
    preview: 'the boiler is making a noise',
    folder: '/home/tom',
    status: 'archived',
    section: 'archived',
    pinned: false,
    snoozedUntil: null,
    lastUpdated: 1000,
    jobId: null,
    nameMatch: false,
    nameHighlights: [],
    messageMatches: 1,
    snippet: {
      text: '…the boiler pressure dropped…',
      highlights: [[5, 11]],
      role: 'assistant',
      seq: 12,
      createdAt: 999,
    },
    ...over,
  };
}

describe('chat search wire', () => {
  it('round-trips a response through its schema', () => {
    const res = {
      query: 'boiler',
      hits: [hit()],
      total: 1,
      nextOffset: null,
      counts: { active: 1, snoozed: 0, archived: 0, hidden: 0 },
      indexing: null,
      hosts: [{ hostId: 'd1', hostName: null, state: 'searched' as const, searchedChats: 40 }],
    };
    expect(ChatSearchResponse.parse(res)).toEqual(res);
    expect(() =>
      ChatSearchResponse.parse({ ...res, hits: [{ ...hit(), mirrored: true }] }),
    ).toThrow();
  });

  it('parses quoted runs as one exact-phrase term', () => {
    expect(parseSearchQuery('  Boiler   Pressure ')).toEqual(['boiler', 'pressure']);
    expect(parseSearchQuery('"Expansion  Vessel" fails')).toEqual(['expansion vessel', 'fails']);
    expect(parseSearchQuery('a "b c')).toEqual(['a', 'b c']);
    expect(parseSearchQuery('x "" x')).toEqual(['x']);
  });

  it('a snippet may carry no seq (the chat opens at its latest message)', () => {
    const r = ChatSearchResponse.parse({
      query: 'boiler',
      hits: [hit({ snippet: { ...hit().snippet!, seq: null, createdAt: null } })],
      total: 1,
      nextOffset: null,
      counts: { active: 1, snoozed: 0, archived: 0, hidden: 0 },
      indexing: { chatsDone: 3, chatsTotal: 10 },
      hosts: [{ hostId: 'd1', hostName: 'hetzner', state: 'searched', searchedChats: 1 }],
    });
    expect(r.hits[0]!.snippet!.seq).toBeNull();
  });

  it('names an unsearched host explicitly', () => {
    const r = ChatSearchResponse.parse({
      query: 'boiler',
      hits: [],
      total: 0,
      nextOffset: null,
      counts: { active: 0, snoozed: 0, archived: 0, hidden: 0 },
      indexing: null,
      hosts: [{ hostId: 'mac', hostName: 'mac', state: 'offline' }],
    });
    expect(r.hosts[0]!.state).toBe('offline');
    expect(() =>
      ChatSearchResponse.parse({
        ...r,
        hosts: [{ hostId: 'mac', hostName: null, state: 'gone' }],
      }),
    ).toThrow();
  });

  it('orders name matches first, then by most recent activity', () => {
    const oldName = hit({ chatId: 'a', nameMatch: true, lastUpdated: 1 });
    const newBody = hit({ chatId: 'b', lastUpdated: 50 });
    const oldBody = hit({ chatId: 'c', lastUpdated: 5 });
    const newName = hit({ chatId: 'd', nameMatch: true, lastUpdated: 9 });
    expect(
      [oldBody, oldName, newBody, newName].sort(compareChatSearchHits).map((h) => h.chatId),
    ).toEqual(['d', 'a', 'b', 'c']);
  });

  it('breaks a recency tie on chatId, so pages never overlap', () => {
    const x = hit({ chatId: 'x' });
    const y = hit({ chatId: 'y' });
    expect([y, x].sort(compareChatSearchHits).map((h) => h.chatId)).toEqual(['x', 'y']);
  });
});

describe('makeSnippet — case folding that changes length', () => {
  it('still windows around the match when earlier text lower-cases to a different length', () => {
    // `İ` lower-cases to TWO code units, which shifted every later index.
    const text = `${'İ'.repeat(70)} needle tail ${'x'.repeat(200)}`;
    const { text: snippet, highlights } = makeSnippet(text, parseSearchQuery('needle'));
    expect(snippet).toContain('needle');
    expect(highlights.length).toBe(1);
  });
});

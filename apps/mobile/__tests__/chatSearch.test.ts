// src/lib/chatSearch.ts — the query rule and the words a hit's row says
// (spec/03 § Chat search).

import { describe, it, expect } from 'vitest';
import type { ChatSearchHit } from '@patch/wire';
import { hitMetaLine, searchHitRoute, searchableQuery } from '../src/lib/chatSearch';

function hit(overrides: Partial<ChatSearchHit> = {}): ChatSearchHit {
  return {
    chatId: 'c',
    hostId: 'd1',
    name: null,
    preview: null,
    folder: '/home/tom/w',
    status: 'active',
    section: 'folders',
    pinned: false,
    snoozedUntil: null,
    lastUpdated: 0,
    jobId: null,
    nameMatch: false,
    nameHighlights: [],
    messageMatches: 0,
    snippet: null,
    ...overrides,
  };
}

describe('searchableQuery', () => {
  it('trims, and refuses anything under the minimum length', () => {
    expect(searchableQuery('  ab  ')).toBe('ab');
    expect(searchableQuery(' a ')).toBeNull();
    expect(searchableQuery('')).toBeNull();
  });
});

describe('hitMetaLine', () => {
  it('names the folder, the section when not active, and the match count when more than one', () => {
    expect(hitMetaLine(hit())).toBe('w');
    expect(hitMetaLine(hit({ section: 'pinned', messageMatches: 1 }))).toBe('w');
    expect(hitMetaLine(hit({ section: 'archived', messageMatches: 3 }))).toBe(
      'w · Archived · 3 matches',
    );
    expect(hitMetaLine(hit({ section: 'snoozed' }))).toBe('w · Snoozed');
    expect(hitMetaLine(hit({ folder: '/' }))).toBe('/');
  });
});

describe('searchHitRoute', () => {
  it('carries the matched seq when the host numbered it', () => {
    const snippet = { text: 't', highlights: [], role: 'user' as const, seq: 0, createdAt: null };
    expect(searchHitRoute({ chatId: 'c', snippet })).toEqual({
      pathname: '/chats/[chatId]',
      params: { chatId: 'c', seq: '0' },
    });
    expect(searchHitRoute({ chatId: 'c', snippet: { ...snippet, seq: null } })).toEqual({
      pathname: '/chats/[chatId]',
      params: { chatId: 'c' },
    });
    expect(searchHitRoute({ chatId: 'c', snippet: null }).params).toEqual({ chatId: 'c' });
  });
});

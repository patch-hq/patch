import { describe, it, expect } from 'vitest';
import {
  SEARCH_WAITS,
  hitMeta,
  searchFailedText,
  searchHitSeq,
  searchNote,
  searchableQuery,
  shortAge,
} from '../src/lib/chatSearch.js';

describe('searchNote', () => {
  it('says a search failed in plain words, never a status code', () => {
    expect(searchFailedText()).toBe('Search failed');
    expect(searchNote(searchFailedText(), false, false)).toEqual({
      text: 'Search failed',
      failed: true,
    });
  });
  it('holds a pending search calmly while the link is down', () => {
    expect(searchNote(null, true, true)).toEqual({ text: SEARCH_WAITS, failed: false });
    expect(SEARCH_WAITS).toBe('Searches when you’re back online');
  });
  it('says nothing for a search that is answered or has a link', () => {
    expect(searchNote(null, true, false)).toBeNull();
    expect(searchNote(null, false, true)).toBeNull();
  });
});

describe('searchableQuery', () => {
  it('trims and refuses anything shorter than the minimum', () => {
    expect(searchableQuery('')).toBeNull();
    expect(searchableQuery(' a ')).toBeNull();
    expect(searchableQuery('  ab  ')).toBe('ab');
  });
});

describe('shortAge', () => {
  const now = 1_000_000_000_000;
  it('reads in the narrowest unit', () => {
    expect(shortAge(now - 5_000, now)).toBe('now');
    expect(shortAge(now - 5 * 60_000, now)).toBe('5m');
    expect(shortAge(now - 9 * 3_600_000, now)).toBe('9h');
    expect(shortAge(now - 16 * 86_400_000, now)).toBe('16d');
    expect(shortAge(now - 800 * 86_400_000, now)).toBe('2y');
  });

  it('treats a future time as now', () => {
    expect(shortAge(now + 60_000, now)).toBe('now');
  });
});

describe('hitMeta', () => {
  const base = {
    folder: '/home/tom/projects/patch',
    section: 'folders' as const,
    messageMatches: 0,
  };

  it('names the project folder alone for an active chat with at most one match', () => {
    expect(hitMeta(base)).toEqual({ folder: 'patch', group: null, matches: null });
    expect(hitMeta({ ...base, section: 'pinned', messageMatches: 1 })).toEqual({
      folder: 'patch',
      group: null,
      matches: null,
    });
  });

  it('names the group when it is not Active, and the count when there is more than one', () => {
    expect(hitMeta({ ...base, section: 'archived', messageMatches: 12 })).toEqual({
      folder: 'patch',
      group: 'Archived',
      matches: '12 matches',
    });
    expect(hitMeta({ ...base, section: 'snoozed' }).group).toBe('Snoozed');
    expect(hitMeta({ ...base, folder: '' }).folder).toBe('');
    expect(hitMeta({ ...base, section: 'hidden' }).group).toBe('Hidden');
  });
});

describe('searchHitSeq', () => {
  it('carries the matched message seq when there is one', () => {
    const snippet = { text: 't', highlights: [], role: 'user' as const, createdAt: null };
    expect(searchHitSeq({ snippet: { ...snippet, seq: 12 } })).toBe(12);
    expect(searchHitSeq({ snippet: { ...snippet, seq: 0 } })).toBe(0);
    expect(searchHitSeq({ snippet: { ...snippet, seq: null } })).toBeUndefined();
    expect(searchHitSeq({ snippet: null })).toBeUndefined();
  });
});

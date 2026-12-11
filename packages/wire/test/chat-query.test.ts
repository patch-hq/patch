import { describe, it, expect } from 'vitest';
import {
  BulkRequest,
  canonicalQuery,
  ChatQuery,
  ChatQueryRequest,
  ChatStateEvent,
  ChatsChangedEvent,
  decode,
  encode,
  type ChatQuery as ChatQueryType,
} from '../src/index.js';

const FULL: ChatQueryType = {
  section: ['active', 'snoozed'],
  text: 'invoice',
  filters: {
    folders: ['/p/a'],
    hostIds: ['h1'],
    pinned: false,
    statuses: ['idle', 'failed'],
    automation: { jobIds: ['j1'] },
    messages: { min: 2, max: 40 },
    archivedAt: { from: 1, to: 9 },
    deletedAt: { from: 1 },
    lastUserActivity: { to: 9 },
    createdAt: { from: 1, to: 9 },
  },
  sort: { by: 'messages', dir: 'asc', pinnedFirst: true },
};

describe('ChatQuery', () => {
  it('round-trips through JSON unchanged', () => {
    const wire = JSON.parse(JSON.stringify(ChatQuery.parse(FULL))) as unknown;
    expect(ChatQuery.parse(wire)).toEqual(FULL);
  });

  it('takes one section or a union', () => {
    expect(ChatQuery.safeParse({ section: 'archived' }).success).toBe(true);
    expect(ChatQuery.safeParse({ section: [] }).success).toBe(false);
    expect(ChatQuery.safeParse({ section: 'everything' }).success).toBe(false);
  });

  it('refuses what it does not know, so a misspelt filter is not read as no filter', () => {
    expect(ChatQuery.safeParse({ section: 'all', filters: { folder: ['/a'] } }).success).toBe(
      false,
    );
    expect(ChatQuery.safeParse({ section: 'all', sort: { by: 'size' } }).success).toBe(false);
  });

  it('refuses a range that is the wrong way round', () => {
    expect(
      ChatQuery.safeParse({ section: 'all', filters: { createdAt: { from: 9, to: 1 } } }).success,
    ).toBe(false);
    expect(
      ChatQuery.safeParse({ section: 'all', filters: { messages: { min: 5, max: 1 } } }).success,
    ).toBe(false);
  });

  it('sorts by relevance only with text to be relevant to', () => {
    expect(ChatQuery.safeParse({ section: 'all', sort: { by: 'relevance' } }).success).toBe(false);
    expect(
      ChatQuery.safeParse({ section: 'all', text: 'x', sort: { by: 'relevance' } }).success,
    ).toBe(true);
  });

  it('has one canonical form however its keys are ordered', () => {
    const a = canonicalQuery({ section: 'all', text: 'x', sort: { by: 'name', dir: 'asc' } });
    const b = canonicalQuery({ sort: { dir: 'asc', by: 'name' }, text: 'x', section: 'all' });
    expect(a).toBe(b);
    expect(canonicalQuery({ section: 'all' })).not.toBe(canonicalQuery({ section: 'active' }));
  });
});

describe('ChatQueryRequest', () => {
  it('allows limit 0 (a count) and bounds the page', () => {
    const query = { section: 'hidden' } as const;
    expect(ChatQueryRequest.safeParse({ query, limit: 0 }).success).toBe(true);
    expect(ChatQueryRequest.safeParse({ query, limit: 200 }).success).toBe(true);
    expect(ChatQueryRequest.safeParse({ query, limit: 201 }).success).toBe(false);
    expect(ChatQueryRequest.safeParse({ query, limit: -1 }).success).toBe(false);
  });
});

describe('BulkRequest', () => {
  it('targets ids or a query with the total the user saw', () => {
    expect(BulkRequest.safeParse({ action: 'archive', target: { ids: ['a', 'b'] } }).success).toBe(
      true,
    );
    const byQuery = {
      action: 'delete',
      target: { query: { section: 'hidden' }, except: ['a'], expectedTotal: 10_000 },
    };
    expect(BulkRequest.parse(byQuery)).toEqual(byQuery);
  });

  it('refuses a query target that does not say how many it expects', () => {
    expect(
      BulkRequest.safeParse({ action: 'archive', target: { query: { section: 'hidden' } } })
        .success,
    ).toBe(false);
  });

  it('refuses an action it does not know and an empty id list', () => {
    expect(BulkRequest.safeParse({ action: 'pin', target: { ids: ['a'] } }).success).toBe(false);
    expect(BulkRequest.safeParse({ action: 'archive', target: { ids: [] } }).success).toBe(false);
  });
});

describe('events', () => {
  it('chats.changed is a wire event', () => {
    const event = { type: 'chats.changed', action: 'archive', count: 1700 } as const;
    expect(ChatsChangedEvent.parse(event)).toEqual(event);
    expect(decode(encode(event))).toEqual(event);
  });

  it('chat.state carries the server-stamped fields', () => {
    const parsed = ChatStateEvent.parse({
      type: 'chat.state',
      chatId: 'c1',
      permissionMode: 'auto',
      lastUpdated: 1,
      archivedAt: 5,
      deletedAt: 6,
      messageCount: 7,
    });
    expect(parsed).toMatchObject({ archivedAt: 5, deletedAt: 6, messageCount: 7 });
  });
});

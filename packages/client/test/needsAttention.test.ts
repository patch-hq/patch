// Needs-attention filter (spec/04 § Current status; spec/14 § Needs attention).

import { describe, it, expect } from 'vitest';
import { needsAttention } from '../src/lib/needsAttention.js';
import type { ChatRow } from '../src/chat/row.js';
import { newRow } from '../src/chat/rows.js';

function row(overrides: Partial<ChatRow> & { chatId: string }): ChatRow {
  return {
    ...newRow(overrides.chatId, 'h1', '~/proj'),
    chatStatus: { state: 'idle', since: 0 },
    readSeq: 5,
    lastSeq: 5,
    lastMessageSeq: 5,
    ...overrides,
  };
}

describe('needsAttention', () => {
  it('is true for a done (finished, unread) chat', () => {
    expect(
      needsAttention(
        row({ chatId: 'a', lastUpdated: 10, lastSeq: 10, lastMessageSeq: 10, readSeq: 5 }),
      ),
    ).toBe(true);
  });

  it('is true for a permission (awaiting-permission) chat', () => {
    expect(
      needsAttention(row({ chatId: 'a', chatStatus: { state: 'waiting_for_user', since: 0 } })),
    ).toBe(true);
  });

  it('is true for an errored chat, so a failed chat stays in the queue', () => {
    expect(needsAttention(row({ chatId: 'a', chatStatus: { state: 'failed', since: 0 } }))).toBe(
      true,
    );
  });

  it('is true for a chat waiting for sign-in', () => {
    expect(
      needsAttention(row({ chatId: 'a', chatStatus: { state: 'waiting_for_sign_in', since: 0 } })),
    ).toBe(true);
  });

  it('is true for a declared question, even once read', () => {
    expect(
      needsAttention(
        row({
          chatId: 'a',
          statusKind: 'question',
          statusDeclared: true,
          chatStatus: { state: 'waiting_for_user', since: 0 },
          lastUpdated: 5,
          lastSeq: 5,
          lastMessageSeq: 5,
          readSeq: 9,
        }),
      ),
    ).toBe(true);
  });

  it('is false for an UNdeclared question — only a declared one needs attention', () => {
    expect(
      needsAttention(
        row({
          chatId: 'a',
          statusKind: 'question',
          statusDeclared: false,
          lastUpdated: 5,
          lastSeq: 5,
          lastMessageSeq: 5,
          readSeq: 9,
        }),
      ),
    ).toBe(false);
  });

  it('is true for a report, even once read', () => {
    expect(
      needsAttention(
        row({
          chatId: 'a',
          statusKind: 'report',
          lastUpdated: 5,
          lastSeq: 5,
          lastMessageSeq: 5,
          readSeq: 9,
        }),
      ),
    ).toBe(true);
  });

  it('is false for a working (still going) chat', () => {
    expect(needsAttention(row({ chatId: 'a', chatStatus: { state: 'running', since: 0 } }))).toBe(
      false,
    );
  });

  it('is false for an already-read chat with no declared question/report', () => {
    expect(needsAttention(row({ chatId: 'a', lastUpdated: 5, lastSeq: 5, readSeq: 9 }))).toBe(
      false,
    );
  });

  it('is false for background/monitoring — not yet a result to look at', () => {
    expect(
      needsAttention(
        row({
          chatId: 'a',
          lastUpdated: 5,
          lastSeq: 5,
          lastMessageSeq: 5,
          readSeq: 9,
          backgroundTasks: 2,
        }),
      ),
    ).toBe(false);
    expect(
      needsAttention(
        row({
          chatId: 'a',
          lastUpdated: 5,
          lastSeq: 5,
          lastMessageSeq: 5,
          readSeq: 9,
          pendingWake: { message: 'check back', fireAt: 1 },
        }),
      ),
    ).toBe(false);
  });
});

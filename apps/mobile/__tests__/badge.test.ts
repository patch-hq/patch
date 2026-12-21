// lib/badge.ts — pure UI-computed helpers used by ChatRow/StatusBadge.
import { describe, it, expect } from 'vitest';
import { badgeColor, previewLine } from '../src/lib/badge';
import { lightColors } from '../src/lib/theme';
import { type ChatRow } from '@patch/client';

function row(overrides: Partial<ChatRow>): ChatRow {
  return {
    chatId: 'c1',
    name: 'One',
    folder: '~/x',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    lastUpdated: 0,
    readSeq: 0,
    lastReply: '',
    pendingPermissions: [],
    ...overrides,
  } as ChatRow;
}

describe('badgeColor', () => {
  it('working is orange and done is the leaf accent, as on web', () => {
    expect(badgeColor('working', lightColors)).toBe(lightColors.waiting);
    expect(badgeColor('done', lightColors)).toBe(lightColors.leaf);
  });
  it('permission and signin are indigo', () => {
    expect(badgeColor('permission', lightColors)).toBe(lightColors.permission);
    expect(badgeColor('signin', lightColors)).toBe(lightColors.permission);
  });
  it('errored uses the danger red', () => {
    expect(badgeColor('errored', lightColors)).toBe(lightColors.red);
  });
  it('background, monitoring and read all use muted ink-3', () => {
    expect(badgeColor('background', lightColors)).toBe(lightColors.ink3);
    expect(badgeColor('monitoring', lightColors)).toBe(lightColors.ink3);
    expect(badgeColor('read', lightColors)).toBe(lightColors.ink3);
  });
});

describe('previewLine', () => {
  it('prefers an explicit preview over activity-derived text', () => {
    expect(
      previewLine(row({ lastReply: 'hello', chatStatus: { state: 'running', since: 0 } })),
    ).toBe('hello');
  });
  it('shows a markdown preview as plain text', () => {
    expect(
      previewLine(row({ lastReply: '**Done** — see [the PR](https://x.y/1) and `pnpm test`' })),
    ).toBe('Done — see the PR and pnpm test');
  });
  it('shows "waiting on you" while awaiting permission with no preview', () => {
    expect(
      previewLine(row({ lastReply: '', chatStatus: { state: 'waiting_for_user', since: 0 } })),
    ).toBe('waiting on you');
  });
  it('shows an ellipsis while running with no preview', () => {
    expect(previewLine(row({ lastReply: '', chatStatus: { state: 'running', since: 0 } }))).toBe(
      '…',
    );
  });
  it('is empty when idle with no preview', () => {
    expect(previewLine(row({ lastReply: '', chatStatus: { state: 'idle', since: 0 } }))).toBe('');
  });
});

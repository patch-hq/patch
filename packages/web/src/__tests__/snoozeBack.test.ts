// The Back state copy and lookups (spec/04 § Snooze → Back).

import { describe, it, expect } from 'vitest';
import { outcomeLine, rowBack, snoozeDividerText, type SnoozeRecord } from '@patch/wire';
import { groupChats } from '../lib/chatGroups.js';
import { useChatStore } from '../stores/chatStore.js';
import type { ChatRow } from '../stores/types.js';

const at = (d: number, h: number, m: number): number => new Date(2026, 9, d, h, m).getTime();

const rec = (over: Partial<SnoozeRecord> = {}): SnoozeRecord => ({
  setId: 's1',
  startedAt: at(14, 19, 42),
  startSeq: 3,
  until: at(15, 8, 0),
  endedAt: at(15, 8, 0),
  outcome: { kind: 'none' },
  backCleared: false,
  ...over,
});

describe('outcomeLine', () => {
  it('says each outcome in its own words and tone', () => {
    expect(outcomeLine({ kind: 'finished', at: at(15, 3, 52) })).toEqual({
      text: 'finished 03:52',
      tone: 'ok',
    });
    expect(outcomeLine({ kind: 'waiting', at: at(14, 21, 14) })).toEqual({
      text: 'waiting on you since 21:14',
      tone: 'ask',
    });
    expect(outcomeLine({ kind: 'errored', at: at(14, 23, 5) })).toEqual({
      text: 'error at 23:05',
      tone: 'error',
    });
    expect(outcomeLine({ kind: 'running' })).toEqual({ text: 'still running', tone: 'running' });
  });
  it('says nothing when the chat did nothing', () => {
    expect(outcomeLine({ kind: 'none' })).toBeNull();
  });
});

describe('rowBack', () => {
  it('carries the line for a returned row and nothing for a cleared one', () => {
    expect(rowBack({ snoozeRecords: [rec({ outcome: { kind: 'running' } })] })?.line?.text).toBe(
      'still running',
    );
    expect(rowBack({ snoozeRecords: [rec({ backCleared: true })] })).toBeNull();
  });
});

describe('snoozeDividerText', () => {
  it('shows the span and outcome, with a weekday on a time not on the wake day', () => {
    expect(snoozeDividerText(rec({ outcome: { kind: 'finished', at: at(15, 3, 52) } }))).toBe(
      'Snoozed Wed 19:42 – 08:00 · finished 03:52',
    );
  });
  it('has no outcome suffix for none, and no weekday when same-day', () => {
    expect(snoozeDividerText(rec({ startedAt: at(15, 1, 0) }))).toBe('Snoozed 01:00 – 08:00');
  });
  it('still reads while the snooze is running', () => {
    expect(snoozeDividerText(rec({ endedAt: null }))).toBe('Snoozed Wed 19:42 – 08:00');
  });
});

describe('groupChats: snoozed chats stay in their project', () => {
  function row(id: string, folder: string, over: Partial<ChatRow> = {}): ChatRow {
    useChatStore.getState()._reset();
    useChatStore.getState().hydrate([
      {
        chatId: id,
        hostId: 'd1',
        permissionMode: 'auto',
        name: id,
        folder,
        chatStatus: { state: 'idle', since: 0 },
        status: 'active',
        pinned: false,
        pinnedAt: null,
        disabled: false,
        lastUpdated: 1,
      },
    ]);
    return { ...useChatStore.getState().chats[id]!, ...over };
  }

  it('keeps a project with snoozed chats, listing them apart from its active rows', () => {
    const future = Date.now() + 3_600_000;
    const a = row('a', '/p/work');
    const b = row('b', '/p/work', { snoozedUntil: future });
    const c = row('c', '/p/home', { snoozedUntil: future });
    const g = groupChats([a, b, c]);
    const work = g.folders.find((f) => f.folder === '/p/work')!;
    const home = g.folders.find((f) => f.folder === '/p/home')!;
    expect(work.rows.map((r) => r.chatId)).toEqual(['a']);
    expect(work.snoozed.map((r) => r.chatId)).toEqual(['b']);
    expect([home.rows.length, home.snoozed.map((r) => r.chatId)]).toEqual([0, ['c']]);
    expect(g.snoozed.map((r) => r.chatId).sort()).toEqual(['b', 'c']);
    expect(g.recentFolders.map((f) => f.folder)).not.toContain('/p/home');
  });

  it('draws a snoozed chat that needs the user in its project, not in Snoozed', () => {
    const future = Date.now() + 3_600_000;
    const g = groupChats([row('a', '/p/work', { snoozedUntil: future, snoozeShown: true })]);
    expect(g.folders[0]!.rows.map((r) => r.chatId)).toEqual(['a']);
    expect(g.folders[0]!.snoozed).toEqual([]);
    expect(g.snoozed).toEqual([]);
  });
});

describe('chat.state carries the records to every surface', () => {
  it('stores them, keeps them when a later frame omits them, and replaces them when sent', () => {
    useChatStore.getState()._reset();
    const apply = (extra: object): void =>
      useChatStore.getState().applyEvent({
        type: 'chat.state',
        chatId: 'c1',
        chatStatus: { state: 'idle', since: 0 },
        permissionMode: 'auto',
        lastUpdated: 1,
        status: 'active',
        folder: '/p',
        ...extra,
      } as never);
    apply({ snoozeRecords: [rec()] });
    expect(useChatStore.getState().chats['c1']?.snoozeRecords).toEqual([rec()]);
    apply({});
    expect(useChatStore.getState().chats['c1']?.snoozeRecords).toEqual([rec()]);
    apply({ snoozeRecords: [rec({ backCleared: true })] });
    expect(rowBack(useChatStore.getState().chats['c1']!)).toBeNull();
  });
  it('carries snoozeShown the same way', () => {
    useChatStore.getState()._reset();
    const apply = (extra: object): void =>
      useChatStore.getState().applyEvent({
        type: 'chat.state',
        chatId: 'c1',
        chatStatus: { state: 'idle', since: 0 },
        permissionMode: 'auto',
        lastUpdated: 1,
        status: 'active',
        folder: '/p',
        ...extra,
      } as never);
    apply({ snoozeShown: true });
    expect(useChatStore.getState().chats['c1']?.snoozeShown).toBe(true);
    apply({});
    expect(useChatStore.getState().chats['c1']?.snoozeShown).toBe(true);
    apply({ snoozeShown: false });
    expect(useChatStore.getState().chats['c1']?.snoozeShown).toBe(false);
  });
});
